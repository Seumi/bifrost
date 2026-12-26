#!/usr/bin/env node

import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { SasproSessionManager } from "@bifrost/engine/bifrost/saspro-session";
import { resolveServerOptions } from "./configuration.js";
import { createSasproServer } from "./saspro/server.js";

async function main(): Promise<void> {
  const options = resolveServerOptions();
  const session = new SasproSessionManager();
  const cfg = session.getConfig();
  const discovered = (await session.discoverInstances()).filter((i) => i.live && i.compatible);
  if (discovered.length > 0) {
    console.error(
      `Auto-detected live Seti Astro Suite Pro bridge (instance ${discovered[0]!.instanceId}, endpoint ${discovered[0]!.endpoint})`,
    );
  } else if (cfg.autoAttachGui && cfg.sasproBinaryPath) {
    console.error(
      `No live SASpro bridge yet; zero-click attach via '${cfg.sasproBinaryPath} --run-script' will run on first GUI request (headless CLI tools also ready).`,
    );
  } else {
    console.error(
      "No Seti Astro Suite Pro binary or live bridge detected; install SASpro 2.0+ or set BIFROST_SASPRO_BIN.",
    );
  }

  const server = createSasproServer(session, options);
  const transport = new StdioServerTransport();
  await server.connect(transport);
  console.error("Bifrost SASpro MCP server started (stdio transport)");
  console.error(`SASpro Bifrost home: ${session.getHomeDir()}`);

  const shutdown = async () => {
    await session.close().catch(() => {});
    process.exit(0);
  };
  process.once("SIGINT", () => void shutdown());
  process.once("SIGTERM", () => void shutdown());
}

main().catch((error) => {
  console.error("Fatal error starting Bifrost SASpro MCP server:", error);
  process.exit(1);
});
