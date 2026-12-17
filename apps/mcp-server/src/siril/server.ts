import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { SirilSessionManager } from "@bifrost/engine/bifrost/siril-session";
import { registerPlanTools } from "../tools/plan.js";
import { registerSirilCoreTools } from "./tools-core.js";
import { registerSirilAnalysisTools } from "./tools-analysis.js";

declare const __BIFROST_VERSION__: string;
declare const __BIFROST_ICON_URI__: string;
const version = __BIFROST_VERSION__;
const iconUri = __BIFROST_ICON_URI__;

/**
 * Creates the Bifrost Siril MCP server (19 focused tools: Siril commands/pipelines,
 * Python/NumPy scripting, 32-bit virtual snapshots, subframe sequence inspection/culling,
 * 32-bit scientific diagnostics, shared Bifrost Studio darkroom UI, and Processing Plan).
 */
export function createSirilServer(session: SirilSessionManager): McpServer {
  const server = new McpServer({
    name: "bifrost-siril",
    version,
    icons: [{ src: iconUri, mimeType: "image/svg+xml", sizes: ["any"] }],
  });
  registerSirilCoreTools(server, session);
  registerSirilAnalysisTools(server, session);
  registerPlanTools(server, session);
  return server;
}
