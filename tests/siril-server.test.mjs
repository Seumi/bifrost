import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createSirilServer } from "../build/siril/server.js";
import { SirilSessionManager } from "../build/bifrost/siril-session.js";
import { findSirilCliPath, resolveSirilBridgeScriptPath } from "../build/bifrost/siril-config.js";
import { startMockIpcServer } from "./helpers/mock-ipc-server.mjs";

async function connectSirilMcp(session, options) {
  const server = createSirilServer(session, options);
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "siril-test", version: "0.2.0" });
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  return {
    client,
    async close() {
      await client.close();
      await server.close();
    },
  };
}

test("bifrost-siril exposes Siril-native tool surface without PixInsight PJSR/PCL tools and hides Studio by default", async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "bifrost-siril-surface-"));
  const session = new SirilSessionManager({ homeDir: tmp, autoSpawnCli: false });
  const { client, close } = await connectSirilMcp(session);
  const studioConn = await connectSirilMcp(session, { studio: true });
  try {
    const { tools } = await client.listTools();
    const names = new Set(tools.map((t) => t.name));

    for (const expected of [
      "list_open_images",
      "inspect_image",
      "open_image",
      "save_image",
      "manage_snapshots",
      "run_siril_command",
      "run_siril_pipeline",
      "run_siril_python",
      "set_working_directory",
      "get_history",
      "seek_history",
      "manage_display",
      "inspect_sequence",
      "filter_sequence",
      "list_instances",
      "measure_image",
      "query_field_objects",
      "inspect_subframes",
      "render_view",
    ]) {
      assert.ok(names.has(expected), `Missing Siril tool: ${expected}`);
    }

    // Studio & PixInsight-only tools must not leak into default Siril MCP surface
    for (const forbidden of [
      "open_studio", "bifrost_app_render", "manage_plan",
      "run_process", "get_process_parameters", "run_script", "manage_previews", "set_mask",
    ]) {
      assert.ok(!names.has(forbidden), `Unexpected tool leaked into default Siril server: ${forbidden}`);
    }

    // Opt-in Studio still advertises Siril host info even when disconnected
    const studioRes = await studioConn.client.callTool({ name: "open_studio", arguments: {} });
    const data = studioRes.structuredContent?.data;
    assert.equal(data.host.engine, "siril");
    assert.equal(data.host.displayName, "Siril");
    assert.equal(data.host.capabilities.previews, false);
    assert.equal(data.host.capabilities.nativeMeasure, true);
    assert.equal(data.connected, false);
  } finally {
    await studioConn.close();
    await close();
    await session.close();
    await fs.rm(tmp, { recursive: true, force: true });
  }
});

test("SirilSessionManager prefers Live GUI bridge over headless CLI worker", async (t) => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "bifrost-siril-route-"));
  const respond = (mode) => (frame, socket) => {
    socket.write(`${JSON.stringify({
      type: "response",
      protocol: "bifrost/2",
      id: frame.id,
      outcome: "succeeded",
      execution: "finished",
      data: { images: [], mode, workingDirectory: "/tmp" },
    })}\n`);
  };
  await startMockIpcServer(t, {
    homeDir: tmp,
    instanceId: 101,
    runtime: { engine: "siril", mode: "cli", operations: ["image.list"] },
    onFrame: respond("cli"),
  });
  await startMockIpcServer(t, {
    homeDir: tmp,
    instanceId: 1,
    runtime: { engine: "siril", mode: "gui", operations: ["image.list"] },
    onFrame: respond("gui"),
  });
  const session = new SirilSessionManager({ homeDir: tmp, autoSpawnCli: false });
  try {
    const res = await session.request("image.list", {});
    assert.equal(res.mode, "gui", "Expected Live GUI instance to take precedence over CLI worker");

    // Explicit pin switches to CLI slot 101
    session.selectInstance(101);
    const resCli = await session.request("image.list", {});
    assert.equal(resCli.mode, "cli");
  } finally {
    await session.close();
    await fs.rm(tmp, { recursive: true, force: true });
  }
});

const sirilCliPath = findSirilCliPath();

test(
  "live Siril 1.4 headless siril-cli E2E: auto-spawn, FITS load, snapshots, Siril command, 32-bit metrics, render, Studio",
  { skip: !sirilCliPath, timeout: 60_000 },
  async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "bifrost-siril-e2e-"));
    const fitsPath = path.join(tmp, "synthetic_nebula.fit");
    const session = new SirilSessionManager({
      homeDir: tmp,
      autoSpawnCli: true,
      sirilCliPath,
      bridgeScriptPath: resolveSirilBridgeScriptPath(),
      workingDirectory: tmp,
    });
    const { client, close } = await connectSirilMcp(session, { studio: true });

    try {
      // 1. Auto-spawn headless siril-cli and generate a synthetic 32-bit RGB FITS with stars + gradient
      const genRes = await client.callTool({
        name: "run_siril_python",
        arguments: {
          saveUndo: false,
          code: `
h, w = 256, 256
yy, xx = np.mgrid[0:h, 0:w].astype(np.float32)
rng = np.random.default_rng(42)
# Sky background + linear gradient
bg_r = 0.08 + 0.03 * (xx / w) + rng.normal(0.0, 0.004, (h, w)).astype(np.float32)
bg_g = 0.075 + 0.02 * (xx / w) + rng.normal(0.0, 0.004, (h, w)).astype(np.float32)
bg_b = 0.082 + 0.025 * (yy / h) + rng.normal(0.0, 0.004, (h, w)).astype(np.float32)
img = np.stack([bg_r, bg_g, bg_b], axis=0)
# Inject 30 Gaussian stars across center & corners
coords = [(32 + (i % 6) * 38, 32 + (i // 6) * 44) for i in range(30)]
for idx, (sx, sy) in enumerate(coords):
    amp = 0.45 + 0.45 * ((idx % 5) / 4.0)
    r2 = (xx - sx) ** 2 + (yy - sy) ** 2
    g = amp * np.exp(-r2 / (2.0 * 1.5 ** 2))
    img[0] += g * 1.0
    img[1] += g * 0.94
    img[2] += g * 0.88
img = np.clip(img, 0.0, 1.0).astype(np.float32)
hdr = "SIMPLE  =                    T\\nBITPIX  =                  -32\\nNAXIS   =                    3\\nNAXIS1  =                  256\\nNAXIS2  =                  256\\nNAXIS3  =                    3\\nEND\\n"
siril.save_image_file(img, header=hdr, filename=${JSON.stringify(fitsPath)})
result = {"saved": ${JSON.stringify(fitsPath)}, "shape": list(img.shape)}
`,
        },
      });
      assert.ok(!genRes.isError, `Python FITS generator failed: ${JSON.stringify(genRes)}`);

      // 2. Load the 32-bit FITS into Siril
      const openRes = await client.callTool({
        name: "open_image",
        arguments: { filePath: fitsPath, setWorkingDir: true },
      });
      assert.ok(!openRes.isError, `open_image failed: ${JSON.stringify(openRes)}`);
      assert.equal(openRes.structuredContent.data.image.geometry.width, 256);
      assert.equal(openRes.structuredContent.data.image.geometry.channels, 3);

      // 3. Create a 32-bit virtual snapshot before background extraction
      const snapRes = await client.callTool({
        name: "manage_snapshots",
        arguments: { action: "create", name: "01_before_subsky", note: "Original synthetic gradient" },
      });
      assert.ok(!snapRes.isError, `snapshot create failed: ${JSON.stringify(snapRes)}`);
      assert.equal(snapRes.structuredContent.data.snapshot.id, "01_before_subsky");

      // 4. Run a real native Siril command (subsky degree 1)
      const cmdRes = await client.callTool({
        name: "run_siril_command",
        arguments: { command: "subsky 1" },
      });
      assert.ok(!cmdRes.isError, `run_siril_command subsky failed: ${JSON.stringify(cmdRes)}`);

      // 5. Run full 32-bit scientific diagnostics on BOTH current canvas AND snapshot
      const measRes = await client.callTool({
        name: "measure_image",
        arguments: {
          viewIds: ["synthetic_nebula", "01_before_subsky"],
          metrics: [
            { kind: "histogram" },
            { kind: "noise" },
            { kind: "gradient", gridSize: 4 },
            { kind: "neutrality", mode: "linear" },
            { kind: "psf", maxStars: 100, radialProfiles: 3 },
            { kind: "wcs" },
          ],
        },
      });
      assert.ok(!measRes.isError, `measure_image failed: ${JSON.stringify(measRes)}`);
      const measurements = measRes.structuredContent.data.measurements;
      assert.equal(measurements.length, 12);
      assert.ok(measurements.every((m) => m.ok), "Expected all 12 measurements to succeed");

      const psfCur = measurements.find((m) => m.kind === "psf" && m.viewIds[0] === "synthetic_nebula").data;
      assert.ok(psfCur.fittedCount >= 10, `Expected >=10 fitted stars, got ${psfCur.fittedCount}`);
      assert.equal(psfCur.postProcessing.precision, "float32");
      assert.ok(psfCur.postProcessing.starCount >= 10);

      // Verify subsky actually reduced background gradient compared to the before snapshot!
      const gradBefore = measurements.find((m) => m.kind === "gradient" && m.viewIds[0] === "01_before_subsky").data;
      const gradAfter = measurements.find((m) => m.kind === "gradient" && m.viewIds[0] === "synthetic_nebula").data;
      assert.ok(
        gradAfter.channels[0].cornerSpread < gradBefore.channels[0].cornerSpread,
        `Expected subsky to reduce cornerSpread (${gradBefore.channels[0].cornerSpread} -> ${gradAfter.channels[0].cornerSpread})`,
      );

      // 6. Render both full frame and 1:1 crop via render_view and bifrost_app_render
      const renderRes = await client.callTool({
        name: "render_view",
        arguments: { viewId: "01_before_subsky", stf: "auto", maxEdge: 256 },
      });
      assert.ok(!renderRes.isError, `render_view failed: ${JSON.stringify(renderRes)}`);
      assert.ok(renderRes.content.some((c) => c.type === "image" && c.data.length > 100));

      const appRenderRes = await client.callTool({
        name: "bifrost_app_render",
        arguments: { viewId: "synthetic_nebula", stf: "auto_unlinked", rect: [16, 16, 144, 144], maxEdge: 256 },
      });
      assert.ok(!appRenderRes.isError, `bifrost_app_render failed: ${JSON.stringify(appRenderRes)}`);
      assert.ok(appRenderRes.structuredContent.data.dataUrl.startsWith("data:image/"));
      assert.equal(appRenderRes.structuredContent.data.width, 128);

      // 7. Open Bifrost Studio and verify both active canvas + snapshot are listed for A/B compare
      const studioRes = await client.callTool({ name: "open_studio", arguments: {} });
      const studioData = studioRes.structuredContent.data;
      assert.equal(studioData.connected, true);
      assert.equal(studioData.host.engine, "siril");
      assert.equal(studioData.images.length, 2);
      assert.equal(studioData.activeViewId, "synthetic_nebula");
      assert.equal(studioData.compareViewId, "01_before_subsky");

      // 8. Cleanly stop managed CLI worker via list_instances
      const stopRes = await client.callTool({ name: "list_instances", arguments: { action: "stop_cli" } });
      assert.equal(stopRes.structuredContent.data.stopped, true);
      assert.equal(stopRes.structuredContent.data.managedCliRunning, false);
    } finally {
      await close();
      await session.close();
      await fs.rm(tmp, { recursive: true, force: true });
    }
  },
);
