#!/usr/bin/env node

import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { BifrostClient } from "@bifrost/engine/bifrost/client";
import { discoverBifrostInstances } from "@bifrost/engine/bifrost/discovery";
import { SirilSessionManager } from "@bifrost/engine/bifrost/siril-session";
import { SasproSessionManager } from "@bifrost/engine/bifrost/saspro-session";
import { resolveServerOptions } from "./configuration.js";
import { createUnifiedServer, type EngineName } from "./unified/server.js";

async function main(): Promise<void> {
  const options = resolveServerOptions();
  const piClient = new BifrostClient();
  const sirilSession = new SirilSessionManager();
  const sasproSession = new SasproSessionManager();

  const [piLive, sirilLive, sasproLive] = await Promise.all([
    discoverBifrostInstances().then((list) => list.filter((i) => i.live && i.compatible)).catch(() => []),
    sirilSession.discoverInstances().then((list) => list.filter((i) => i.live && i.compatible)).catch(() => []),
    sasproSession.discoverInstances().then((list) => list.filter((i) => i.live && i.compatible)).catch(() => []),
  ]);

  if (piLive.length > 0 && !process.env.BIFROST_INSTANCE) {
    piClient.setInstance(piLive[0]!.instanceId);
  }

  const envEngine = process.env.BIFROST_ENGINE?.trim().toLowerCase();
  let defaultEngine: EngineName = "pixinsight";
  if (envEngine === "siril") {
    defaultEngine = "siril";
  } else if (envEngine === "saspro" || envEngine === "seti" || envEngine === "setiastro") {
    defaultEngine = "saspro";
  } else if (envEngine === "pixinsight") {
    defaultEngine = "pixinsight";
  } else if (piLive.length === 0 && sasproLive.length > 0) {
    defaultEngine = "saspro";
  } else if (piLive.length === 0 && sirilLive.length > 0) {
    defaultEngine = "siril";
  }

  const server = createUnifiedServer(piClient, sirilSession, {
    ...options,
    defaultEngine,
    sasproSession,
  });
  const transport = new StdioServerTransport();
  await server.connect(transport);
  console.error(
    `Bifrost unified MCP server started (defaultEngine=${defaultEngine}, ` +
      `pixinsightLive=${piLive.length}, sirilLive=${sirilLive.length}, sasproLive=${sasproLive.length}, ` +
      `sirilCli=${sirilSession.getConfig().sirilCliPath ?? "none"}, ` +
      `sasproBin=${sasproSession.getConfig().sasproBinaryPath ?? "none"})`,
  );

  const shutdown = async () => {
    await sirilSession.close().catch(() => {});
    await sasproSession.close().catch(() => {});
    piClient.close();
    process.exit(0);
  };
  process.once("SIGINT", () => void shutdown());
  process.once("SIGTERM", () => void shutdown());
}

main().catch((error) => {
  console.error("Fatal error starting unified Bifrost MCP server:", error);
  process.exit(1);
});
