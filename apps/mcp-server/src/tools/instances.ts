import { defineTool } from "./definition.js";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { BifrostClient } from "@bifrost/engine/bifrost/client";
import { jsonContent, jsonErrorContent } from "@bifrost/engine/pjsr/exec";

export function registerInstanceTools(server: McpServer, client: BifrostClient): void {
  defineTool(server, client, "list_instances",
    "Discover live Bifrost runtimes over native IPC without publishing a PixInsight request. Pass instanceId on any runtime tool call to select its target; this query does not change the default.", {}, async () => {
      try {
        const instances = await client.discoverInstances();
        return jsonContent({ instances, defaultEndpoint: client.getEndpoint(), defaultInstanceId: client.getInstanceId() });
      } catch (error) { return jsonErrorContent(error); }
    }, false);
}
