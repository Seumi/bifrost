import { defineTool } from "./definition.js";
import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { BifrostPort } from "@bifrost/engine/bifrost/port";
import { execPjsrJson, jsonContent, jsonErrorContent } from "@bifrost/engine/pjsr/exec";
import { discoverPjsrScripts } from "@bifrost/engine/pjsr/scripts";
import { processIconsScript } from "@bifrost/engine/pjsr/advanced";

const iconResultSchema = z.object({}).passthrough();

export function registerAssetTools(server: McpServer, bifrost: BifrostPort): void {
  defineTool(
    server,
    bifrost,
    "discover_assets",
    "Read-only discovery of installed PixInsight assets. kind:'scripts' scans <PI_ROOT>/src/scripts (and custom dirs) " +
      "on disk for official/third-party PJSR scripts (ImageSolver, AnnotateImage, ColorMask, NBtoRGBStars, AutoDBE, etc.) " +
      "without needing PixInsight running (pass any returned path to run_script.scriptPath). " +
      "kind:'icons' lists PixInsight desktop Process Icons or inspects one icon's JavaScript source (pass iconId to run_process.iconId to execute).",
    {
      kind: z.enum(["scripts", "icons"]).describe("'scripts' (local disk scan) or 'icons' (live PixInsight desktop Process Icons)"),
      dirs: z.array(z.string().min(1)).max(16).optional()
        .describe("For kind:'scripts': optional custom script directories"),
      query: z.string().min(1).optional()
        .describe("For kind:'scripts': case-insensitive substring filter on name/featureId/info"),
      category: z.string().min(1).optional()
        .describe("For kind:'scripts': category filter (e.g. 'Image Analysis', 'Utilities')"),
      limit: z.number().int().min(1).max(500).default(100)
        .describe("For kind:'scripts': max entries to return (default 100)"),
      processId: z.string().min(1).optional()
        .describe("For kind:'icons': optional process class filter when listing icons"),
      iconId: z.string().min(1).optional()
        .describe("For kind:'icons': inspect this icon's JavaScript source instead of listing all icons"),
      instanceId: z.number().int().positive().max(Number.MAX_SAFE_INTEGER).optional()
        .describe("For kind:'icons': optional PixInsight instance ID"),
    },
    async ({ kind, dirs, query, category, limit, processId, iconId, instanceId }, source) => {
      try {
        if (kind === "scripts") {
          const scripts = discoverPjsrScripts({
            ...(dirs !== undefined ? { dirs } : {}),
            ...(query !== undefined ? { query } : {}),
            ...(category !== undefined ? { category } : {}),
            limit,
          });
          const lines = scripts.slice(0, 80)
            .map((s) => `- **${s.name}**${s.featureId ? ` (${s.featureId})` : ""} — \`${s.path}\``)
            .join("\n");
          const suffix = scripts.length > 80 ? `\n... (+${scripts.length - 80} more in structuredContent.data.scripts)` : "";
          return {
            structuredContent: { data: { kind: "scripts", count: scripts.length, scripts } },
            content: [{ type: "text" as const, text: `Discovered ${scripts.length} PJSR script(s):\n${lines}${suffix}` }],
          };
        }

        if (instanceId !== undefined && !source.bind) {
          throw new Error("This runtime adapter does not support explicit instance routing");
        }
        const target = source.bind ? await source.bind(instanceId) : source;
        const result = await execPjsrJson(
          target,
          processIconsScript({
            action: iconId ? "inspect" : "list",
            ...(iconId !== undefined ? { iconId } : {}),
            ...(processId !== undefined ? { processId } : {}),
          }),
          undefined,
          iconResultSchema,
        );
        return jsonContent({ kind: "icons", ...result });
      } catch (error) {
        return jsonErrorContent(error);
      }
    },
    false,
  );
}
