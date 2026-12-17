import { defineTool } from "./definition.js";
import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { BifrostPort } from "@bifrost/engine/bifrost/port";
import { jsonContent, jsonErrorContent } from "@bifrost/engine/pjsr/exec";

const position = z.number().int().min(0).max(4294967295);
const historySchema = z.object({ viewId: z.string(), viewUniqueId: z.string(), position,
  canUndo: z.boolean(), canRedo: z.boolean() }).passthrough();
const checkpointSchema = z.object({ kind: z.literal("history-position"),
  sessionId: z.string().regex(/^[a-f0-9]{32}$/), viewId: z.string().min(1), viewUniqueId: z.string().min(1), position }).strict();
const checkpointResult = z.object({ checkpoint: checkpointSchema, pixelSnapshot: z.literal(false), branchVerified: z.literal(false) });

export function registerSessionTools(server: McpServer, bifrost: BifrostPort): void {
  defineTool(server, bifrost, "get_history",
    "Read history state and a session-bound position bookmark; optionally include paginated process sources. The bookmark is not a pixel snapshot. Container indices are not undo positions; redo steps are not enumerated.", {
      viewId: z.string().min(1), includeEntries: z.boolean().default(true),
      offset: z.number().int().nonnegative().default(0), limit: z.number().int().min(1).max(100).default(10),
      sourceLimit: z.number().int().min(0).max(65536).default(4096),
    }, async ({ viewId, includeEntries, offset, limit, sourceLimit }, target) => {
      try {
        const data = historySchema.parse(includeEntries
          ? await target.request("history.list", { viewId, offset, limit, sourceLimit })
          : await target.request("history.describe", { viewId }));
        const bookmark = checkpointResult.parse(await target.request("history.checkpoint", { viewId }));
        if (data.viewUniqueId !== bookmark.checkpoint.viewUniqueId || data.position !== bookmark.checkpoint.position)
          throw new Error("SOURCE_CHANGED: history changed while reading its bookmark");
        return jsonContent({ ...data, ...bookmark, runtime: target.identity ?? null });
      } catch (error) { return jsonErrorContent(error); }
    });

  defineTool(server, bifrost, "seek_history",
    "Navigate to an explicit history position or a get_history bookmark. Bookmark restoration validates session and view lifetime, but cannot certify an unchanged history branch or identical pixels.", {
      target: z.discriminatedUnion("kind", [
        z.object({ kind: z.literal("position"), viewId: z.string().min(1), position }).strict(),
        z.object({ kind: z.literal("checkpoint"), checkpoint: checkpointSchema }).strict(),
      ]),
    }, async ({ target: destination }, runtime) => {
      try {
        return jsonContent(destination.kind === "checkpoint"
          ? await runtime.request("history.restore", { checkpoint: destination.checkpoint })
          : historySchema.parse(await runtime.request("history.seek", { viewId: destination.viewId, position: destination.position })));
      } catch (error) { return jsonErrorContent(error); }
    });
}
