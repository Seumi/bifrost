import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createSasproServer } from "../build/saspro/server.js";
import { SasproSessionManager } from "../build/bifrost/saspro-session.js";
import { findSasproBinaryPath, resolveSasproBridgeScriptPath } from "../build/bifrost/saspro-config.js";
import { startMockIpcServer } from "./helpers/mock-ipc-server.mjs";

async function connectSasproMcp(session, options) {
  const server = createSasproServer(session, options);
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "saspro-test", version: "0.5.0" });
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  return {
    client,
    async close() {
      await client.close();
      await server.close();
    },
  };
}

test("bifrost-saspro exposes SASpro-native 18-tool surface and hides Studio by default", async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "bifrost-saspro-surface-"));
  const session = new SasproSessionManager({ homeDir: tmp, autoAttachGui: false });
  const { client, close } = await connectSasproMcp(session);
  const studioConn = await connectSasproMcp(session, { studio: true });
  try {
    const { tools } = await client.listTools();
    const names = new Set(tools.map((t) => t.name));

    for (const expected of [
      "list_open_images",
      "inspect_image",
      "open_image",
      "save_image",
      "clone_image",
      "manage_windows",
      "set_mask",
      "manage_snapshots",
      "get_saspro_tools",
      "run_saspro_tool",
      "run_saspro_pipeline",
      "run_saspro_python",
      "run_saspro_cli",
      "get_history",
      "seek_history",
      "list_instances",
      "measure_image",
      "query_field_objects",
      "inspect_subframes",
      "render_view",
    ]) {
      assert.ok(names.has(expected), `Missing SASpro tool: ${expected}`);
    }
    assert.equal(names.size, 20, `Expected 20 default SASpro tools, got ${names.size}: ${[...names].join(", ")}`);

    for (const forbidden of [
      "open_studio", "bifrost_app_render", "manage_plan",
      "run_process", "get_process_parameters", "run_script", "manage_previews",
      "run_siril_command", "inspect_sequence", "filter_sequence",
    ]) {
      assert.ok(!names.has(forbidden), `Unexpected tool leaked into default SASpro server: ${forbidden}`);
    }

    // Opt-in Studio advertises SASpro host info even when disconnected
    const studioRes = await studioConn.client.callTool({ name: "open_studio", arguments: {} });
    const data = studioRes.structuredContent?.data;
    assert.equal(data.host.engine, "saspro");
    assert.equal(data.host.displayName, "SASpro");
    assert.equal(data.host.capabilities.multiView, true);
    assert.equal(data.host.capabilities.nativeMeasure, true);
    assert.equal(data.connected, false);
  } finally {
    await studioConn.close();
    await close();
    await session.close();
    await fs.rm(tmp, { recursive: true, force: true });
  }
});

test("SasproSessionManager routes bifrost/2 IPC operations and selects pinned instances", async (t) => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "bifrost-saspro-route-"));
  const seenOps = [];
  await startMockIpcServer(t, {
    homeDir: tmp,
    instanceId: 1,
    runtime: {
      engine: "saspro",
      mode: "gui",
      operations: ["image.list", "saspro.tools.list", "saspro.tool.run", "image.clone", "mask.set", "image.manage", "history.get", "history.seek"],
    },
    onFrame: (frame, socket) => {
      seenOps.push({ op: frame.operation, args: frame.arguments });
      const dataByOp = {
        "image.list": { images: [{ id: "M31_Linear", visible: true, filePath: "/tmp/m31.xisf", geometry: { width: 1000, height: 800, channels: 3 }, sample: { bits: 32, floatingPoint: true, color: true }, astrometry: { hasSolution: true }, views: [{ id: "M31_Linear", kind: "main" }] }], mode: "gui" },
        "saspro.tools.list": { count: 2, totalTools: 45, tools: [{ id: "abe", name: "Automatic Background Extraction" }, { id: "stat_stretch", name: "Statistical Stretch" }] },
        "saspro.tool.run": { ok: true, toolId: frame.arguments.toolId, viewId: frame.arguments.viewId ?? "M31_Linear", createdViews: [] },
        "image.clone": { sourceViewId: "M31_Linear", newId: frame.arguments.newId, width: 1000, height: 800 },
        "mask.set": { viewId: "M31_Linear", hasMask: !frame.arguments.remove, maskId: frame.arguments.maskViewId ?? null },
        "image.manage": { closed: frame.arguments.closeIds ?? [], remainingCount: 1 },
        "history.get": { viewId: "M31_Linear", position: 1, canUndo: true, canRedo: false, entries: [{ index: 0, name: "Initial" }, { index: 1, name: "ABE" }] },
        "history.seek": { viewId: "M31_Linear", position: 0, stepsApplied: -1, canUndo: false, canRedo: true },
      };
      socket.write(`${JSON.stringify({
        type: "response",
        protocol: "bifrost/2",
        id: frame.id,
        outcome: "succeeded",
        execution: "finished",
        data: dataByOp[frame.operation] ?? { ok: true },
      })}\n`);
    },
  });

  const session = new SasproSessionManager({ homeDir: tmp, autoAttachGui: false });
  const { client, close } = await connectSasproMcp(session);
  try {
    const listed = await client.callTool({ name: "list_open_images", arguments: {} });
    assert.equal(listed.structuredContent.data.images[0].id, "M31_Linear");

    const catalog = await client.callTool({ name: "get_saspro_tools", arguments: { query: "stretch" } });
    assert.equal(catalog.structuredContent.data.totalTools, 45);

    const ran = await client.callTool({ name: "run_saspro_tool", arguments: { toolId: "abe", preset: { degree: 2 }, viewId: "M31_Linear" } });
    assert.equal(ran.structuredContent.data.ok, true);
    assert.equal(ran.structuredContent.data.toolId, "abe");

    const cloned = await client.callTool({ name: "clone_image", arguments: { viewId: "M31_Linear", newId: "M31_Clone" } });
    assert.equal(cloned.structuredContent.data.newId, "M31_Clone");

    const masked = await client.callTool({ name: "set_mask", arguments: { viewId: "M31_Linear", maskViewId: "M31_Clone", inverted: true } });
    assert.equal(masked.structuredContent.data.hasMask, true);

    const hist = await client.callTool({ name: "get_history", arguments: { viewId: "M31_Linear" } });
    assert.equal(hist.structuredContent.data.position, 1);

    const undone = await client.callTool({ name: "seek_history", arguments: { viewId: "M31_Linear", delta: -1 } });
    assert.equal(undone.structuredContent.data.stepsApplied, -1);

    assert.ok(seenOps.some((x) => x.op === "saspro.tool.run" && x.args.toolId === "abe"));
  } finally {
    await close();
    await session.close();
    await fs.rm(tmp, { recursive: true, force: true });
  }
});

const sasproBinaryPath = findSasproBinaryPath();

test(
  "live Seti Astro Suite Pro 2.x E2E: headless CLI + zero-click GUI attach, tools, clone, mask, snapshots, history, 32-bit metrics & comparison plate",
  { skip: !sasproBinaryPath, timeout: 90_000 },
  async (t) => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "bifrost-saspro-e2e-"));
    const session = new SasproSessionManager({
      homeDir: tmp,
      autoAttachGui: true,
      sasproBinaryPath,
      bridgeScriptPath: resolveSasproBridgeScriptPath(),
    });
    const { client, close } = await connectSasproMcp(session);
    const createdDocNames = [];
    let attachedLiveGui = false;

    try {
      // 1. Headless CLI always works even if GUI is closed
      const cliRes = await client.callTool({
        name: "run_saspro_cli",
        arguments: { args: ["process", "list"], timeoutMs: 30_000 },
      });
      assert.ok(!cliRes.isError, `Headless CLI process list failed: ${JSON.stringify(cliRes)}`);
      assert.equal(cliRes.structuredContent.data.ok, true);
      assert.match(cliRes.structuredContent.data.stdout, /stat_stretch|abe/i);

      // 2. Try zero-click Live GUI attach (if SASpro GUI isn't running, skip GUI-only steps cleanly)
      try {
        await session.attachGui();
        attachedLiveGui = true;
      } catch (err) {
        if (err && err.code === "SASPRO_GUI_NOT_RUNNING") {
          t.diagnostic("Seti Astro Suite Pro GUI is not running; verified headless CLI and skipped live GUI E2E steps.");
          return;
        }
        throw err;
      }

      // 3. Dynamically inspect live SASpro tool catalog & typed param schema
      const toolsList = await client.callTool({ name: "get_saspro_tools", arguments: {} });
      assert.ok(!toolsList.isError);
      assert.ok(toolsList.structuredContent.data.totalTools >= 35, `Expected >= 35 live SASpro tools, got ${toolsList.structuredContent.data.totalTools}`);

      const stretchSpec = await client.callTool({ name: "get_saspro_tools", arguments: { toolId: "stat_stretch" } });
      assert.ok(!stretchSpec.isError);
      assert.equal(stretchSpec.structuredContent.data.tool.id, "stat_stretch");
      assert.ok(Array.isArray(stretchSpec.structuredContent.data.tool.params) && stretchSpec.structuredContent.data.tool.params.length > 0);

      // 4. Create synthetic 32-bit float HWC nebula+stars+gradient test doc inside SASpro
      const docName = "Bifrost_SASpro_Test";
      const cloneName = "Bifrost_SASpro_Clone";
      createdDocNames.push(docName, cloneName);

      const pyRes = await client.callTool({
        name: "run_saspro_python",
        arguments: {
          code: `
h, w = 256, 256
yy, xx = np.mgrid[0:h, 0:w].astype(np.float32)
rng = np.random.default_rng(7)
r = 0.08 + 0.04 * (xx / w) + rng.normal(0.0, 0.003, (h, w)).astype(np.float32)
g = 0.075 + 0.025 * (xx / w) + rng.normal(0.0, 0.003, (h, w)).astype(np.float32)
b = 0.082 + 0.03 * (yy / h) + rng.normal(0.0, 0.003, (h, w)).astype(np.float32)
img_out = np.stack([r, g, b], axis=-1)
coords = [(32 + (i % 6) * 38, 32 + (i // 6) * 44) for i in range(30)]
for idx, (sx, sy) in enumerate(coords):
    amp = 0.45 + 0.45 * ((idx % 5) / 4.0)
    r2 = (xx - sx) ** 2 + (yy - sy) ** 2
    star = amp * np.exp(-r2 / (2.0 * 1.5 ** 2))
    img_out[:, :, 0] += star
    img_out[:, :, 1] += star * 0.94
    img_out[:, :, 2] += star * 0.88
img_out = np.clip(img_out, 0.0, 1.0).astype(np.float32)
created = open_new_document(img_out, name=${JSON.stringify(docName)})
result = {"created": created, "shape": list(img_out.shape)}
`,
        },
      });
      assert.ok(!pyRes.isError, `run_saspro_python failed: ${JSON.stringify(pyRes)}`);
      assert.equal(pyRes.structuredContent.data.result.created, docName);

      // 5. Snapshot + clone + run real SASpro tool (`background_neutral` + `abe`) + verify history undo/redo
      const snapRes = await client.callTool({
        name: "manage_snapshots",
        arguments: { action: "create", name: "00_raw_grad", viewId: docName, note: "Before ABE" },
      });
      assert.ok(!snapRes.isError);

      const cloneRes = await client.callTool({
        name: "clone_image",
        arguments: { viewId: docName, newId: cloneName, overwrite: true },
      });
      assert.ok(!cloneRes.isError);
      assert.equal(cloneRes.structuredContent.data.newId, cloneName);

      const abeRes = await client.callTool({
        name: "run_saspro_tool",
        arguments: { toolId: "abe", preset: { degree: 1, num_samples: 40 }, viewId: cloneName },
      });
      assert.ok(!abeRes.isError, `run_saspro_tool(abe) failed: ${JSON.stringify(abeRes)}`);
      assert.equal(abeRes.structuredContent.data.ok, true);

      const histAfter = await client.callTool({ name: "get_history", arguments: { viewId: cloneName } });
      assert.ok(histAfter.structuredContent.data.canUndo, "Expected ABE edit to push undo state");
      const undoRes = await client.callTool({ name: "seek_history", arguments: { viewId: cloneName, delta: -1 } });
      assert.equal(undoRes.structuredContent.data.stepsApplied, -1);
      const redoRes = await client.callTool({ name: "seek_history", arguments: { viewId: cloneName, delta: 1 } });
      assert.equal(redoRes.structuredContent.data.stepsApplied, 1);

      // 6. Test mask attach + remove
      const maskAttach = await client.callTool({
        name: "set_mask",
        arguments: { viewId: cloneName, maskViewId: docName, inverted: true },
      });
      assert.ok(!maskAttach.isError);
      assert.equal(maskAttach.structuredContent.data.hasMask, true);
      const maskRemove = await client.callTool({
        name: "set_mask",
        arguments: { viewId: cloneName, remove: true },
      });
      assert.equal(maskRemove.structuredContent.data.hasMask, false);

      // 7. Run full 32-bit scientific diagnostics on BOTH snapshot and processed clone
      const measRes = await client.callTool({
        name: "measure_image",
        arguments: {
          viewIds: ["00_raw_grad", cloneName],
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
      const ms = measRes.structuredContent.data.measurements;
      assert.equal(ms.length, 12);
      assert.ok(ms.every((m) => m.ok));
      const gradBefore = ms.find((m) => m.kind === "gradient" && m.viewIds[0] === "00_raw_grad").data;
      const gradAfter = ms.find((m) => m.kind === "gradient" && m.viewIds[0] === cloneName).data;
      assert.ok(
        gradAfter.channels[0].cornerSpread < gradBefore.channels[0].cornerSpread,
        `Expected ABE to flatten gradient (${gradBefore.channels[0].cornerSpread} -> ${gradAfter.channels[0].cornerSpread})`,
      );
      const psfData = ms.find((m) => m.kind === "psf" && m.viewIds[0] === cloneName).data;
      assert.ok(psfData.fittedCount >= 10, `Expected >=10 stars, got ${psfData.fittedCount}`);
      assert.equal(psfData.postProcessing.precision, "float32");

      // 8. Render single view + 2-view labeled side-by-side comparison plate
      const singleRender = await client.callTool({
        name: "render_view",
        arguments: { viewId: cloneName, stf: "auto", maxEdge: 256 },
      });
      assert.ok(!singleRender.isError);
      assert.ok(singleRender.content.some((c) => c.type === "image" && c.data.length > 100));

      const plateRender = await client.callTool({
        name: "render_view",
        arguments: {
          viewIds: ["00_raw_grad", cloneName],
          labels: ["Before ABE", "After ABE"],
          stf: "auto",
          maxEdge: 256,
        },
      });
      assert.ok(!plateRender.isError, `Comparison plate render failed: ${JSON.stringify(plateRender)}`);
      assert.equal(plateRender.structuredContent.data.columns, 2);
      assert.ok(plateRender.content.some((c) => c.type === "image" && c.data.length > 200));
    } finally {
      if (attachedLiveGui) {
        if (createdDocNames.length > 0) {
          await client.callTool({ name: "manage_windows", arguments: { closeIds: createdDocNames } }).catch(() => {});
        }
        await client.callTool({ name: "list_instances", arguments: { action: "detach_gui" } }).catch(() => {});
      }
      await close();
      await session.close();
      await fs.rm(tmp, { recursive: true, force: true });
    }
  },
);
