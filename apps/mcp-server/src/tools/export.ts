import { defineTool } from "./definition.js";
import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { BifrostPort } from "@bifrost/engine/bifrost/port";
import { exportContainerScript } from "@bifrost/engine/pjsr/export-container";
import { execPjsrJson, jsonErrorContent } from "@bifrost/engine/pjsr/exec";
import { recordArtifact, withArtifactWrite } from "@bifrost/engine/application/artifacts";

const exportResultSchema = z.object({
  path: z.string(),
  count: z.number().int().positive(),
  processes: z.array(z.string()),
  fromIndex: z.number().int().nonnegative(),
  toIndex: z.number().int().nonnegative(),
}).passthrough();

export function registerExportTools(server: McpServer, bifrost: BifrostPort): void {
  defineTool(server, bifrost,
    "export_container",
    "Write a loadable PixInsight ProcessContainer .xpsm from a live view's process-history slice. " +
      "Capture before save/reopen or closing a generated view, because those actions can reset history.",
    {
      viewId: z.string(),
      outputPath: z.string(),
      iconName: z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/).default("ProcessContainer"),
      fromIndex: z.number().int().nonnegative().optional(),
      toIndex: z.number().int().nonnegative().optional(),
    },
    async ({ viewId, outputPath, iconName, fromIndex, toIndex }, bifrost) => {
      try {
        const bound = bifrost.bind ? await bifrost.bind() : bifrost;
        return await withArtifactWrite(outputPath, async () => {
          const result = await execPjsrJson(
            bound,
            exportContainerScript(viewId, outputPath, iconName, fromIndex, toIndex),
            undefined,
            exportResultSchema,
          );
          const artifact = await recordArtifact(result.path, { runtime: bound.identity ?? null, view: result.source }, { kind: "process-container" });
          return {
            structuredContent: { data: { ...result, artifact } },
            content: [{
              type: "text" as const,
              text: `Wrote **${iconName}** (${result.count} process(es): ${result.processes.join(", ")}) ` +
                `from ${viewId}[${result.fromIndex}..${result.toIndex}) to ${result.path}.`,
            }],
          };
        });
      } catch (error) {
        return jsonErrorContent(error);
      }
    },
  );
}
