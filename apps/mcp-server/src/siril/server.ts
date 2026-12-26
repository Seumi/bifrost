import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { SirilSessionManager } from "@bifrost/engine/bifrost/siril-session";
import type { ServerOptions } from "../configuration.js";
import { registerPlanTools } from "../tools/plan.js";
import { registerSubframeTools } from "../tools/subframes.js";
import { registerSirilCoreTools } from "./tools-core.js";
import { registerSirilAnalysisTools } from "./tools-analysis.js";

declare const __BIFROST_VERSION__: string;
declare const __BIFROST_ICON_URI__: string;
const version = __BIFROST_VERSION__;
const iconUri = __BIFROST_ICON_URI__;

/**
 * Creates the Bifrost Siril MCP server (17 focused default tools: Siril commands/pipelines,
 * Python/NumPy scripting, 32-bit virtual snapshots, subframe sequence inspection/culling,
 * 32-bit scientific diagnostics & rendering; plus opt-in Bifrost Studio UI & Plan when `options.studio` is true).
 */
export function createSirilServer(session: SirilSessionManager, options: Pick<ServerOptions, "studio"> = {}): McpServer {
  const studioEnabled = Boolean(options.studio);
  const server = new McpServer({
    name: "bifrost-siril",
    version,
    icons: [{ src: iconUri, mimeType: "image/svg+xml", sizes: ["any"] }],
  });
  registerSirilCoreTools(server, session);
  registerSirilAnalysisTools(server, session, { studio: studioEnabled });
  registerSubframeTools(server, session);
  if (studioEnabled) {
    registerPlanTools(server, session);
  }
  return server;
}
