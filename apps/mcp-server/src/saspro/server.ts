import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { SasproSessionManager } from "@bifrost/engine/bifrost/saspro-session";
import type { ServerOptions } from "../configuration.js";
import { registerPlanTools } from "../tools/plan.js";
import { registerSubframeTools } from "../tools/subframes.js";
import { registerSasproCoreTools } from "./tools-core.js";
import { registerSasproAnalysisTools } from "./tools-analysis.js";

declare const __BIFROST_VERSION__: string;
declare const __BIFROST_ICON_URI__: string;
const version = __BIFROST_VERSION__;
const iconUri = __BIFROST_ICON_URI__;

/**
 * Creates the standalone Bifrost Seti Astro Suite Pro MCP server (18 focused default tools:
 * live dynamic SASpro tool catalog & execution, pipelines, Python/NumPy scripting, headless CLI,
 * 32-bit virtual snapshots, multi-document window/mask/history management, 32-bit scientific
 * diagnostics & multi-view comparison rendering; plus opt-in Studio UI when `options.studio` is true).
 */
export function createSasproServer(session: SasproSessionManager, options: Pick<ServerOptions, "studio"> = {}): McpServer {
  const studioEnabled = Boolean(options.studio);
  const server = new McpServer({
    name: "bifrost-saspro",
    version,
    icons: [{ src: iconUri, mimeType: "image/svg+xml", sizes: ["any"] }],
  });
  registerSasproCoreTools(server, session);
  registerSasproAnalysisTools(server, session, { studio: studioEnabled });
  registerSubframeTools(server, session);
  if (studioEnabled) {
    registerPlanTools(server, session);
  }
  return server;
}
