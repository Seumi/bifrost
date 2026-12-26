import { defineTool } from "./definition.js";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { BifrostClient } from "@bifrost/engine/bifrost/client";
import { jsonContent, jsonErrorContent } from "@bifrost/engine/pjsr/exec";

export function registerInstanceTools(server: McpServer, client: BifrostClient): void {
  defineTool(server, client, "list_instances",
    "Discover live Bifrost runtimes and perform a non-blocking out-of-band GUI heartbeat check (reports whether PixInsight's main thread is idle, executing an active request, or unresponsive/hung). Pass instanceId on any runtime tool call to select its target; this query does not change the default.", {}, async () => {
      try {
        const started = Date.now();
        const instances = await client.discoverInstances();
        const heartbeatMs = Date.now() - started;
        const health = instances.map((inst) => ({
          instanceId: inst.instanceId,
          live: inst.live,
          compatible: inst.compatible,
          state: inst.runtime?.state ?? (inst.live ? "unknown" : "down"),
          activeRequestId: inst.runtime?.activeId || null,
          busy: inst.runtime?.state === "executing",
        }));
        return jsonContent({
          instances,
          health,
          heartbeatMs,
          defaultEndpoint: client.getEndpoint(),
          defaultInstanceId: client.getInstanceId(),
        });
      } catch (error) { return jsonErrorContent(error); }
    }, false);
}
