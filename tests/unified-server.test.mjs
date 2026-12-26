import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { BifrostClient } from "../build/bifrost/client.js";
import { SirilSessionManager } from "../build/bifrost/siril-session.js";
import { SasproSessionManager } from "../build/bifrost/saspro-session.js";
import { createUnifiedServer } from "../build/unified/server.js";
import { startMockIpcServer } from "./helpers/mock-ipc-server.mjs";

test("unified Bifrost server supports 3 engines (PixInsight, Siril, SASpro) with live switching", async (t) => {
  const piHome = await fs.mkdtemp(path.join(os.tmpdir(), "bf-uni-pi-"));
  const sirilHome = await fs.mkdtemp(path.join(os.tmpdir(), "bf-uni-siril-"));
  const sasproHome = await fs.mkdtemp(path.join(os.tmpdir(), "bf-uni-saspro-"));
  t.after(async () => {
    await fs.rm(piHome, { recursive: true, force: true });
    await fs.rm(sirilHome, { recursive: true, force: true });
    await fs.rm(sasproHome, { recursive: true, force: true });
  });

  await startMockIpcServer(t, {
    homeDir: piHome,
    instanceId: 1,
    runtime: { engine: "pixinsight", operations: ["image.list", "native.image.render"] },
    onFrame: (frame, socket) => {
      socket.write(`${JSON.stringify({
        type: "response",
        protocol: "bifrost/2",
        id: frame.id,
        outcome: "succeeded",
        execution: "finished",
        data: {
          images: [{
            id: "PI_NGC1499",
            visible: true,
            filePath: "/pi/ngc1499.xisf",
            geometry: { width: 4016, height: 2992, channels: 3 },
            sample: { bits: 32, floatingPoint: true, color: true },
            astrometry: { hasSolution: true },
            views: [{ id: "PI_NGC1499", kind: "main" }],
          }],
        },
      })}\n`);
    },
  });

  await startMockIpcServer(t, {
    homeDir: sirilHome,
    instanceId: 1,
    runtime: { engine: "siril", mode: "gui", operations: ["image.list", "native.image.render"] },
    onFrame: (frame, socket) => {
      socket.write(`${JSON.stringify({
        type: "response",
        protocol: "bifrost/2",
        id: frame.id,
        outcome: "succeeded",
        execution: "finished",
        data: {
          images: [{
            id: "Siril_Master_HO",
            visible: true,
            filePath: "/siril/Master_HO.fit",
            geometry: { width: 4096, height: 3072, channels: 3 },
            sample: { bits: 32, floatingPoint: true, color: true },
            astrometry: { hasSolution: false },
            views: [{ id: "Siril_Master_HO", kind: "main" }],
          }],
        },
      })}\n`);
    },
  });

  await startMockIpcServer(t, {
    homeDir: sasproHome,
    instanceId: 1,
    runtime: { engine: "saspro", mode: "gui", operations: ["image.list", "native.image.render", "saspro.tools.list"] },
    onFrame: (frame, socket) => {
      const data = frame.operation === "saspro.tools.list"
        ? { count: 1, totalTools: 45, tools: [{ id: "abe", name: "ABE" }] }
        : {
            images: [{
              id: "SASpro_M42_RGB",
              visible: true,
              filePath: "/saspro/M42.xisf",
              geometry: { width: 6245, height: 4171, channels: 3 },
              sample: { bits: 32, floatingPoint: true, color: true },
              astrometry: { hasSolution: true },
              views: [{ id: "SASpro_M42_RGB", kind: "main" }],
            }],
          };
      socket.write(`${JSON.stringify({
        type: "response",
        protocol: "bifrost/2",
        id: frame.id,
        outcome: "succeeded",
        execution: "finished",
        data,
      })}\n`);
    },
  });

  const piClient = new BifrostClient({ homeDir: piHome, instanceId: 1 });
  const sirilSession = new SirilSessionManager({ homeDir: sirilHome, autoSpawnCli: false });
  const sasproSession = new SasproSessionManager({ homeDir: sasproHome, autoAttachGui: false });

  // 0. Default unified server hides Studio UI/tools and switches across all 3 engines via list_instances
  const defaultServer = createUnifiedServer(piClient, sirilSession, {
    defaultEngine: "pixinsight",
    sasproSession,
  });
  const [defaultClientTransport, defaultServerTransport] = InMemoryTransport.createLinkedPair();
  const defaultClient = new Client({ name: "unified-default-test", version: "0.5.0" });
  await Promise.all([defaultServer.connect(defaultServerTransport), defaultClient.connect(defaultClientTransport)]);
  t.after(async () => {
    await defaultClient.close();
    await defaultServer.close();
  });
  const defaultTools = new Set((await defaultClient.listTools()).tools.map((x) => x.name));
  assert.equal(defaultTools.has("open_studio"), false);
  assert.equal(defaultTools.has("bifrost_app_render"), false);
  assert.equal(defaultTools.has("bifrost_app_switch_engine"), false);
  assert.equal(defaultTools.has("manage_plan"), false);
  assert.ok(defaultTools.has("run_process"));
  assert.ok(defaultTools.has("run_siril_command"));
  assert.ok(defaultTools.has("get_saspro_tools"));
  assert.ok(defaultTools.has("run_saspro_tool"));
  assert.ok(defaultTools.has("run_saspro_cli"));

  const switchSaspro = await defaultClient.callTool({ name: "list_instances", arguments: { setActiveEngine: "saspro" } });
  assert.equal(switchSaspro.structuredContent.data.activeEngine, "saspro");
  assert.ok(switchSaspro.structuredContent.data.saspro);

  const listAfterSwitch = await defaultClient.callTool({ name: "list_open_images", arguments: {} });
  assert.equal(listAfterSwitch.structuredContent.data.engine, "saspro");
  assert.equal(listAfterSwitch.structuredContent.data.images[0].id, "SASpro_M42_RGB");

  // Opt-in Studio mode exposes ONE Studio and live-switches across PixInsight, Siril, and SASpro
  const server = createUnifiedServer(piClient, sirilSession, {
    defaultEngine: "pixinsight",
    studio: true,
    sasproSession,
  });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "unified-test", version: "0.5.0" });
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  t.after(async () => {
    await client.close();
    await server.close();
    piClient.close();
    await sirilSession.close();
    await sasproSession.close();
  });

  // 1. Verify exactly ONE open_studio + all 3 engines' exclusive capabilities
  const { tools } = await client.listTools();
  const names = new Set(tools.map((x) => x.name));
  assert.equal(tools.filter((x) => x.name === "open_studio").length, 1);
  assert.ok(names.has("bifrost_app_switch_engine"));
  assert.ok(names.has("run_process"));
  assert.ok(names.has("run_siril_command"));
  assert.ok(names.has("run_saspro_tool"));
  assert.ok(names.has("manage_snapshots"));
  assert.ok(names.has("inspect_sequence"));

  // 2. Open Studio on PixInsight by default, reporting all 3 availableEngines
  const piStudio = await client.callTool({ name: "open_studio", arguments: {} });
  const piData = piStudio.structuredContent.data;
  assert.equal(piData.host.engine, "pixinsight");
  assert.equal(piData.activeViewId, "PI_NGC1499");
  assert.equal(piData.availableEngines.length, 3);
  assert.equal(piData.availableEngines.find((e) => e.engine === "pixinsight").connected, true);
  assert.equal(piData.availableEngines.find((e) => e.engine === "siril").connected, true);
  assert.equal(piData.availableEngines.find((e) => e.engine === "saspro").connected, true);

  // 3. Switch live inside Studio to Siril, then SASpro
  const switchedSiril = await client.callTool({ name: "bifrost_app_switch_engine", arguments: { engine: "siril" } });
  assert.equal(switchedSiril.structuredContent.data.host.engine, "siril");
  assert.equal(switchedSiril.structuredContent.data.activeViewId, "Siril_Master_HO");

  const switchedSaspro = await client.callTool({ name: "bifrost_app_switch_engine", arguments: { engine: "saspro" } });
  assert.equal(switchedSaspro.structuredContent.data.host.engine, "saspro");
  assert.equal(switchedSaspro.structuredContent.data.activeViewId, "SASpro_M42_RGB");

  // 4. Subsequent list_open_images without engine arg now targets SASpro; explicit engine still overrides cleanly
  const listDefault = await client.callTool({ name: "list_open_images", arguments: {} });
  assert.equal(listDefault.structuredContent.data.engine, "saspro");
  assert.equal(listDefault.structuredContent.data.images[0].id, "SASpro_M42_RGB");

  const listPi = await client.callTool({ name: "list_open_images", arguments: { engine: "pixinsight" } });
  assert.equal(listPi.structuredContent.data.engine, "pixinsight");
  assert.equal(listPi.structuredContent.data.images[0].id, "PI_NGC1499");

  const listSiril = await client.callTool({ name: "list_open_images", arguments: { engine: "siril" } });
  assert.equal(listSiril.structuredContent.data.engine, "siril");
  assert.equal(listSiril.structuredContent.data.images[0].id, "Siril_Master_HO");
});
