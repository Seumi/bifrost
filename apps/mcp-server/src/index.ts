#!/usr/bin/env node

import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { BifrostClient } from "@bifrost/engine/bifrost/client";
import { discoverBifrostInstances } from "@bifrost/engine/bifrost/discovery";
import { resolveBifrostInstance } from "@bifrost/engine/bifrost/config";
import { createServer } from "./server.js";
import { resolveServerOptions } from "./configuration.js";

async function main(): Promise<void> {
  const options = resolveServerOptions();
  const bifrost = new BifrostClient();
  const explicitlyPinned = Boolean(process.env.BIFROST_INSTANCE || process.env.SOTHIS_BIFROST_INSTANCE);
  if (!explicitlyPinned) {
    const live = (await discoverBifrostInstances()).filter((instance) => instance.live);
    if (live.length > 0) {
      bifrost.setInstance(live[0].instanceId);
      if (live.length === 1) {
        console.error(`Auto-detected Bifrost instance ${live[0].instanceId}`);
      } else {
        console.error(
          `Multiple live Bifrost instances (${live.map((instance) => instance.instanceId).join(", ")}); ` +
          `defaulting to ${live[0].instanceId}. Pass instanceId on a call to target another instance.`,
        );
      }
    } else {
      console.error(`No live Bifrost runtime detected; targeting instance ${resolveBifrostInstance()}.`);
    }
  }

  const server = createServer(bifrost, options);
  const transport = new StdioServerTransport();
  await server.connect(transport);
  console.error("Bifrost PixInsight MCP server started (stdio transport)");
  console.error(`Bifrost endpoint: ${bifrost.getEndpoint()}`);
}

main().catch((error) => {
  console.error("Fatal error starting Bifrost PixInsight MCP server:", error);
  process.exit(1);
});
