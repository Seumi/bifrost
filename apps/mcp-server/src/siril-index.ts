#!/usr/bin/env node

import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { SirilSessionManager } from "@bifrost/engine/bifrost/siril-session";
import { resolveServerOptions } from "./configuration.js";
import { createSirilServer } from "./siril/server.js";

async function main(): Promise<void> {
  const options = resolveServerOptions();
  const session = new SirilSessionManager();
  const cfg = session.getConfig();
  const discovered = (await session.discoverInstances()).filter((i) => i.live && i.compatible);
  const gui = discovered.find((i) => i.runtime?.mode === "gui");
  if (gui) {
    console.error(`Auto-detected live Siril GUI bridge (instance ${gui.instanceId}, endpoint ${gui.endpoint})`);
  } else if (discovered.length > 0) {
    console.error(`Auto-detected live Siril CLI bridge (instance ${discovered[0]!.instanceId}, endpoint ${discovered[0]!.endpoint})`);
  } else if (cfg.autoSpawnCli && cfg.sirilCliPath) {
    console.error(`No live Siril bridge yet; headless siril-cli (${cfg.sirilCliPath}) will auto-start on first request.`);
  } else {
    console.error("No live Siril bridge detected; run Scripts -> Python Scripts -> Bifrost_Bridge.py in Siril 1.4+.");
  }

  const server = createSirilServer(session, options);
  const transport = new StdioServerTransport();
  await server.connect(transport);
  console.error("Bifrost Siril MCP server started (stdio transport)");
  console.error(`Siril Bifrost home: ${session.getHomeDir()}`);

  const shutdown = async () => {
    await session.close().catch(() => {});
    process.exit(0);
  };
  process.once("SIGINT", () => void shutdown());
  process.once("SIGTERM", () => void shutdown());
}

main().catch((error) => {
  console.error("Fatal error starting Bifrost Siril MCP server:", error);
  process.exit(1);
});
