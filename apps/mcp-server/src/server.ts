import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { BifrostClient } from "@bifrost/engine/bifrost/client";
import { registerImageManagementTools } from "./tools/image-management.js";
import { registerProcessingTools } from "./tools/processing.js";
import { registerSessionTools } from "./tools/session.js";
import { registerExportTools } from "./tools/export.js";
import { registerMeasurementTools } from "./tools/measurement.js";
import { registerCatalogTools } from "./tools/catalogs.js";
import { registerSubframeTools } from "./tools/subframes.js";
import { registerRenderTools } from "./tools/render.js";
import { registerStudioTools } from "./tools/studio.js";
import { registerPlanTools } from "./tools/plan.js";
import { registerInstanceTools } from "./tools/instances.js";
import { registerWorkspaceTools } from "./tools/workspace.js";
import { registerAssetTools } from "./tools/assets.js";
import { optionalTools, type ServerOptions } from "./configuration.js";

// Injected from root package.json and bifrost-icon.svg by tooling/build/build-server.mjs.
// A bundle may share this module in a chunk, where import.meta.url is not the package root.
declare const __BIFROST_VERSION__: string;
declare const __BIFROST_ICON_URI__: string;
const version = __BIFROST_VERSION__;
const iconUri = __BIFROST_ICON_URI__;

/** Register the default tool surface (21 core tools) plus explicitly selected optional extensions (up to 4) and opt-in Studio UI (`options.studio`). */
export function createServer(bifrost: BifrostClient, options: ServerOptions = {}): McpServer {
  const enabled = optionalTools(options);
  const studioEnabled = Boolean(options.studio);
  const server = new McpServer({
    name: "bifrost-pixinsight",
    version,
    icons: [{ src: iconUri, mimeType: "image/svg+xml", sizes: ["any"] }],
  });
  registerImageManagementTools(server, bifrost);
  registerProcessingTools(server, bifrost);
  registerSessionTools(server, bifrost);
  registerWorkspaceTools(server, bifrost);
  if (enabled.has("export_container")) registerExportTools(server, bifrost);
  registerMeasurementTools(server, bifrost);
  registerCatalogTools(server, bifrost);
  registerSubframeTools(server, bifrost);
  registerRenderTools(server, bifrost, { criticPack: enabled.has("render_critic_pack"), studio: studioEnabled });
  if (studioEnabled) {
    registerStudioTools(server, bifrost);
    registerPlanTools(server, bifrost);
  }
  if (enabled.has("list_instances")) registerInstanceTools(server, bifrost);
  if (enabled.has("discover_assets")) registerAssetTools(server, bifrost);
  return server;
}
