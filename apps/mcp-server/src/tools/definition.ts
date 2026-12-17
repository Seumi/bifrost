import { z } from "zod";
import type { McpServer, ToolCallback } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import type { BifrostPort } from "@bifrost/engine/bifrost/port";
import { jsonErrorContent } from "@bifrost/engine/pjsr/exec";

const readOnly = new Set([
  "list_open_images",
  "inspect_image",
  "inspect_sequence",
  "get_process_parameters",
  "get_history",
  "list_instances",
  "discover_assets",
  "measure_image",
  "get_request_status",
  "open_studio",
  "bifrost_app_render",
]);

export interface DefineToolOptions {
  title?: string;
  _meta?: Record<string, unknown>;
}

/** All tools use a consistent machine-readable envelope; payload data preserves host and composite response fields. */
export function defineTool<S extends z.ZodRawShape>(
  server: McpServer, source: BifrostPort, name: string, description: string, schema: S,
  handler: (args: z.output<z.ZodObject<S>>, target: BifrostPort) => Promise<CallToolResult>,
  route = true,
  options?: DefineToolOptions,
): void {
  const inputSchema = { ...schema, ...(route ? { instanceId: z.number().int().positive().max(Number.MAX_SAFE_INTEGER).optional()
    .describe("PixInsight instance for this call only; omit to use the configured default") } : {}) };
  const invoke = async (args: unknown, extra?: {
    _meta?: { progressToken?: string | number };
    sendNotification?: (notification: { method: string; params: Record<string, unknown> }) => Promise<void>;
  }): Promise<CallToolResult> => {
    const progressToken = extra?._meta?.progressToken;
    const startedAt = Date.now();
    let progressTick = 0;
    let progressTimer: ReturnType<typeof setInterval> | undefined;
    if (progressToken !== undefined && typeof extra?.sendNotification === "function") {
      progressTimer = setInterval(() => {
        progressTick += 1;
        const elapsedSec = Math.round((Date.now() - startedAt) / 1000);
        void extra.sendNotification!({
          method: "notifications/progress",
          params: {
            progressToken,
            progress: progressTick,
            message: `Bifrost executing ${name} in PixInsight (${elapsedSec}s elapsed)...`,
          },
        }).catch(() => {});
      }, 10_000);
      progressTimer.unref?.();
    }
    try {
      const raw = z.object(inputSchema).strict().parse(args) as Record<string, unknown>;
      const instanceId = route ? raw.instanceId : undefined;
      const values = route ? Object.fromEntries(Object.entries(raw).filter(([k]) => k !== "instanceId")) : raw;
      const parsed = z.object(schema).strict().parse(values);
      if (route && instanceId !== undefined && !source.bind) throw new Error("This runtime adapter does not support explicit instance routing");
      const target = route && source.bind ? await source.bind(instanceId as number | undefined) : source;
      const result = await handler(parsed, target);
      if (result.structuredContent || result.isError) return result;
      return { ...result, structuredContent: { data: { messages: result.content.filter((item) => item.type === "text").map((item) => item.text) } } };
    } catch (error) { return jsonErrorContent(error); }
    finally { if (progressTimer) clearInterval(progressTimer); }
  };
  const callback = invoke as ToolCallback<typeof inputSchema>;
  if (typeof server.registerTool !== "function") { server.tool(name, description, inputSchema, callback); return; }
  server.registerTool(name, {
    ...(options?.title ? { title: options.title } : {}),
    description, inputSchema, outputSchema: { data: z.unknown().optional(), error: z.unknown().optional() },
    annotations: { readOnlyHint: readOnly.has(name), destructiveHint: !readOnly.has(name),
      idempotentHint: readOnly.has(name), openWorldHint: name === "run_process" || name === "run_script" || name === "run_pipeline" || name === "open_image" },
    ...(options?._meta ? { _meta: options._meta } : {}),
  }, callback);
}
