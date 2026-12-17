import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import { existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createServer } from "../build/server.js";
import { discoverPjsrScripts, preprocessPjsrSource } from "../build/pjsr/scripts.js";

async function connect(t, runtime, options = {}) {
  const server = createServer(runtime, options);
  const client = new Client({ name: "p2-test", version: "1.0.0" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  t.after(async () => { await client.close(); await server.close(); });
  await server.connect(a);
  await client.connect(b);
  await client.listTools(); // exercise strict outputSchema validation on every subsequent callTool
  return client;
}

test("preprocessPjsrSource resolves #include, #define (with comments & aliases), #ifdef/#else/#endif, and strips #feature-*", async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "bifrost-pjsr-pp-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const incDir = path.join(dir, "inc");
  await fs.mkdir(path.join(incDir, "pjsr"), { recursive: true });
  await fs.writeFile(path.join(incDir, "pjsr", "TestConst.jsh"), [
    "#ifndef __TestConst_jsh",
    "#define __TestConst_jsh",
    "#define FontFamily_SansSerif 1 // sans serif",
    "#define FontFamily_Helvetica FontFamily_SansSerif",
    "#define GREETING \"hello\" // trailing comment",
    "#endif",
  ].join("\n"));
  await fs.writeFile(path.join(dir, "helper.jsh"), "function addBase(x) { return x + FontFamily_Helvetica; }\n");
  const entry = path.join(dir, "main.js");
  const src = [
    "#feature-id Utilities > DemoScript",
    "#feature-info <b>Demo</b> script for testing",
    "#include <pjsr/TestConst.jsh>",
    "#include <pjsr/TestConst.jsh>", // include-once deduplication
    "#include \"helper.jsh\"",
    "#ifdef __PJSR_NO_MAIN__",
    "var mode = 'headless';",
    "#else",
    "var mode = 'gui';",
    "#endif",
    "addBase(41)",
  ].join("\n");

  const res = preprocessPjsrSource(src, entry, {
    includeDirs: [incDir],
    defines: { __PJSR_NO_MAIN__: "1" },
  });
  assert.equal(res.includedFiles.length, 2);
  assert.match(res.code, /var FontFamily_SansSerif = 1;/);
  assert.match(res.code, /var FontFamily_Helvetica = FontFamily_SansSerif;/);
  assert.match(res.code, /var GREETING = "hello";/);
  assert.match(res.code, /var mode = 'headless';/);
  assert.doesNotMatch(res.code, /var mode = 'gui';/);
  assert.doesNotMatch(res.code, /#feature-id/);
  assert.doesNotMatch(res.code, /__TestConst_jsh\s*=/);

  assert.throws(() => preprocessPjsrSource("#include <pjsr/DoesNotExist.jsh>", null, { includeDirs: [incDir] }), /not found/i);

  if (existsSync("/Applications/PixInsight/include/pjsr/FontFamily.jsh")) {
    const real = preprocessPjsrSource("#include <pjsr/FontFamily.jsh>\n#include <pjsr/UndoFlag.jsh>\nFontFamily_SansSerif", null);
    assert.match(real.code, /var FontFamily_SansSerif = 1;/);
    assert.match(real.code, /var FontFamily_Helvetica = FontFamily_SansSerif;/);
    assert.match(real.code, /var UndoFlag_NoSwapFile = 0xFFFFFFFF;/);
  }
});

test("discoverPjsrScripts parses #feature-id and filters by category and query", async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "bifrost-scripts-scan-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  await fs.mkdir(path.join(dir, "SubTool"));
  await fs.writeFile(path.join(dir, "ColorMask.js"), "#feature-id Utilities > ColorMask\n#feature-info Creates a <i>color</i> mask\n");
  await fs.writeFile(path.join(dir, "SubTool", "Main.js"), "#feature-id Image Analysis > SubTool\n#feature-info Star analysis\n");
  await fs.writeFile(path.join(dir, "SubTool", "LibHelper.js"), "// helper without #feature-id\n");

  const all = discoverPjsrScripts({ dirs: [dir] });
  assert.equal(all.length, 2);
  assert.deepEqual(all.map((s) => s.name), ["ColorMask", "Main"]);
  assert.equal(all[0].category, "Utilities");
  assert.equal(all[0].info, "Creates a color mask");

  const filtered = discoverPjsrScripts({ dirs: [dir], category: "analysis" });
  assert.equal(filtered.length, 1);
  assert.equal(filtered[0].name, "Main");
});

test("get_process_parameters lists process catalog when processId is omitted, enriches metadata, and degrades cleanly", async (t) => {
  const richClient = await connect(t, {
    async request(op, args) {
      if (op === "native.process.catalog") {
        return { count: 1, categories: ["NoiseReduction"], processes: [{ id: "NoiseXTerminator", categories: ["NoiseReduction"] }] };
      }
      if (op === "process.describe") {
        return {
          processId: args.processId,
          parameters: [
            { name: "amount", value: 0.75, serializable: true },
            { name: "mode", value: 1, serializable: true },
          ],
          constants: { Linear: 0, NonLinear: 1 },
        };
      }
      if (op === "native.process.metadata") {
        return {
          processId: args.processId,
          parameters: [
            { id: "amount", type: "real", defaultValue: 0.5, min: 0, max: 1 },
            { id: "mode", type: "enumeration", defaultValue: 0, elements: [{ id: "Linear", value: 0 }, { id: "NonLinear", value: 1 }] },
          ],
        };
      }
      throw new Error(`unexpected op ${op}`);
    },
  });

  const cat = await richClient.callTool({ name: "get_process_parameters", arguments: { query: "Noise" } });
  assert.equal(cat.isError, undefined);
  assert.match(cat.content[0].text, /NoiseXTerminator/);

  const richRes = await richClient.callTool({ name: "get_process_parameters", arguments: { processId: "TestProc" } });
  assert.equal(richRes.isError, undefined);
  assert.match(richRes.content[0].text, /\[0\.\.1\]/);
  assert.match(richRes.content[0].text, /default=0\.5/);
  assert.match(richRes.content[0].text, /enum\{Linear=0, NonLinear=1\}/);
  assert.ok(richRes.structuredContent.data.nativeMetadata);

  const oldClient = await connect(t, {
    async request(op, args) {
      if (op === "native.process.metadata" || op === "native.process.catalog") {
        const err = new Error(`UNKNOWN_OPERATION: ${op}`);
        err.code = "UNKNOWN_OPERATION";
        throw err;
      }
      return { processId: args.processId, parameters: [{ name: "amount", value: 0.5, serializable: true }] };
    },
  });
  const oldRes = await oldClient.callTool({ name: "get_process_parameters", arguments: { processId: "TestProc" } });
  assert.equal(oldRes.isError, undefined);
  assert.equal(oldRes.structuredContent.data.nativeMetadata, undefined);

  const oldCat = await oldClient.callTool({ name: "get_process_parameters", arguments: {} });
  assert.equal(oldCat.isError, true);
  assert.match(oldCat.content[0].text, /0\.1\.0\.17/);
});

test("measure_image runs native C++ PCL psf/histogram/wcs mixed with PJSR metrics and handles partial native fallback", async (t) => {
  const client = await connect(t, {
    async request(op, args) {
      if (op === "script.evaluate") {
        return {
          value: JSON.stringify({
            complete: true,
            sourceStateUnchanged: true,
            measurements: [{ metricIndex: 0, kind: "noise", viewIds: ["Master"], ok: true, result: { sigma: 0.002 } }],
          }),
        };
      }
      if (op === "native.image.psf") {
        return { viewId: args.viewId, psfType: args.psfType, detectedStars: 120, fittedStars: 95, summary: { fwhmPx: 2.34, eccentricity: 0.31 } };
      }
      if (op === "native.image.histogram") {
        return { viewId: args.viewId, width: 1000, height: 800, channels: [{ channel: 0, name: "R", quantiles: { p50: 0.12 } }] };
      }
      if (op === "native.image.wcs") {
        return { viewId: args.viewId, hasSolution: true, resolutionArcsecPerPx: 1.12, center: { raDeg: 60.2, decDeg: 36.4 } };
      }
      throw new Error(`unexpected ${op}`);
    },
  });

  const mixed = await client.callTool({
    name: "measure_image",
    arguments: {
      viewIds: ["Master"],
      metrics: [
        { kind: "psf", maxStars: 300 },
        { kind: "noise" },
        { kind: "histogram", rect: [10, 20, 200, 180] },
        { kind: "wcs", pixelPoints: [{ x: 500, y: 400 }] },
      ],
    },
  });
  assert.equal(mixed.isError, undefined);
  assert.equal(mixed.structuredContent.data.complete, true);
  assert.deepEqual(
    mixed.structuredContent.data.measurements.map((m) => [m.metricIndex, m.kind, m.ok]),
    [[0, "psf", true], [1, "noise", true], [2, "histogram", true], [3, "wcs", true]],
  );

  // Partial failure when older Bifrost returns UNKNOWN_OPERATION for native psf while PJSR noise succeeds
  const partialClient = await connect(t, {
    async request(op) {
      if (op === "script.evaluate") {
        return {
          value: JSON.stringify({
            complete: true,
            sourceStateUnchanged: true,
            measurements: [{ metricIndex: 0, kind: "noise", viewIds: ["Master"], ok: true, result: { sigma: 0.002 } }],
          }),
        };
      }
      const err = new Error(`UNKNOWN_OPERATION: ${op}`);
      err.code = "UNKNOWN_OPERATION";
      throw err;
    },
  });
  const partial = await partialClient.callTool({
    name: "measure_image",
    arguments: { viewIds: ["Master"], metrics: [{ kind: "noise" }, { kind: "psf" }] },
  });
  assert.equal(partial.isError, true);
  assert.equal(partial.structuredContent.data.complete, false);
  assert.equal(partial.structuredContent.data.measurements[0].ok, true);
  assert.equal(partial.structuredContent.data.measurements[1].ok, false);
  assert.match(partial.structuredContent.data.measurements[1].error.message, /0\.1\.0\.17/);
});

test("consolidated run_script(scriptPath), run_process(iconId), save_image(deliverable), manage_windows(stf), render_view(compare), and discover_assets work end-to-end", async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "bifrost-p2-e2e-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  await fs.writeFile(path.join(dir, "defs.jsh"), "#define SCALE 3\n");
  const scriptPath = path.join(dir, "job.js");
  await fs.writeFile(scriptPath, "#feature-id Utilities > Job\n#include \"defs.jsh\"\nvar out = SCALE * 10;\n");

  let createdComparePath = null;
  const client = await connect(t, {
    async request(op, args) {
      assert.equal(op, "script.evaluate");
      if (args.code.includes("var out = SCALE * 10;")) return { value: 30 };
      if (args.code.includes("win.createPreview")) {
        return { value: JSON.stringify({ viewId: "Master", created: { id: "ROI1", fullId: "Master->ROI1", rect: [0, 0, 100, 100] }, previews: [] }) };
      }
      if (args.code.includes("stfUpdated")) {
        return { value: JSON.stringify({ closed: [], iconized: [], shown: [], stfUpdated: ["Master"], missing: [] }) };
      }
      if (args.code.includes("new ICCProfileTransformation")) {
        const outPath = path.join(dir, "final.tif");
        await fs.writeFile(outPath, Buffer.from("II*\0fake-tiff"));
        return { value: JSON.stringify({ viewId: "SHO", outputPath: outPath, width: 2000, height: 1500, bitDepth: "16", iccProfile: "sRGB IEC61966-2.1" }) };
      }
      if (args.code.includes("copyAstrometricSolution")) {
        return { value: JSON.stringify({ viewId: "SHO", sourceViewId: "Ha", copiedKeywords: true, copiedWcs: true, copiedRgbWorkingSpace: true }) };
      }
      if (args.code.includes('var action = "execute"')) {
        return { value: JSON.stringify({ iconId: "MyDBE", processId: "DynamicBackgroundExtraction", viewId: "Master", executed: true, durationMs: 25 }) };
      }
      if (args.code.includes("ProcessInstance.icons")) {
        return { value: JSON.stringify({ count: 1, icons: [{ iconId: "MyDBE", processId: "DynamicBackgroundExtraction", description: "" }] }) };
      }
      if (args.code.includes("new Graphics(canvas)")) {
        const m = args.code.match(/canvas\.save\(("[^"]+")/);
        assert.ok(m, "compare script must save to target path");
        createdComparePath = JSON.parse(m[1]);
        await fs.writeFile(createdComparePath, Buffer.from([0xff, 0xd8, 0xff, 0xd9]));
        return { value: JSON.stringify({ viewIds: ["A", "B"], path: createdComparePath, width: 1842, height: 962, tileWidth: 900, tileHeight: 900, columns: 2, rows: 1, stfMode: "asis", rect: null }) };
      }
      throw new Error("unexpected script");
    },
  }, { optionalTools: ["discover_assets"] });

  // discover_assets(scripts) works locally without calling PI
  const discScripts = await client.callTool({ name: "discover_assets", arguments: { kind: "scripts", dirs: [dir] } });
  assert.equal(discScripts.isError, undefined);
  assert.equal(discScripts.structuredContent.data.count, 1);

  // discover_assets(icons) lists PI desktop icons
  const discIcons = await client.callTool({ name: "discover_assets", arguments: { kind: "icons" } });
  assert.equal(discIcons.isError, undefined);
  assert.equal(discIcons.structuredContent.data.count, 1);

  // run_script with scriptPath auto-preprocesses #include
  const sf = await client.callTool({ name: "run_script", arguments: { scriptPath, epilogue: "out" } });
  assert.equal(sf.isError, undefined);
  assert.equal(sf.content[0].text, "30");
  assert.equal(sf.structuredContent.data.includedFiles.length, 1);

  // run_process with iconId executes desktop process icon
  const iconExec = await client.callTool({ name: "run_process", arguments: { iconId: "MyDBE", viewId: "Master" } });
  assert.equal(iconExec.isError, undefined);
  assert.match(iconExec.content[0].text, /MyDBE/);

  // manage_previews
  const pv = await client.callTool({ name: "manage_previews", arguments: { viewId: "Master", action: "create", previewId: "ROI1", rect: [0, 0, 100, 100] } });
  assert.equal(pv.isError, undefined);

  // manage_windows with stfIds updates GUI STF
  const stf = await client.callTool({ name: "manage_windows", arguments: { stfIds: ["Master"], stfMode: "auto_unlinked" } });
  assert.equal(stf.isError, undefined);
  assert.match(stf.content[0].text, /stf\(auto_unlinked\): Master/);

  // manage_metadata
  const meta = await client.callTool({ name: "manage_metadata", arguments: { action: "copy", viewId: "SHO", sourceViewId: "Ha" } });
  assert.equal(meta.isError, undefined);
  assert.equal(meta.structuredContent.data.copiedWcs, true);

  // save_image with bitDepth/iccProfile uses non-destructive deliverable export
  const exp = await client.callTool({
    name: "save_image",
    arguments: { viewId: "SHO", filePath: path.join(dir, "final.tif"), bitDepth: "16", iccProfile: "sRGB IEC61966-2.1", overwrite: true },
  });
  assert.equal(exp.isError, undefined);
  assert.match(exp.content[0].text, /16-bit, ICC=sRGB/);

  // render_view with viewIds renders comparison plate inline and auto-cleans temp file
  const cmp = await client.callTool({ name: "render_view", arguments: { viewIds: ["A", "B"], labels: ["Before", "After"] } });
  assert.equal(cmp.isError, undefined);
  assert.equal(cmp.content[1].type, "image");
  assert.equal(cmp.content[1].mimeType, "image/jpeg");
  assert.ok(createdComparePath);
  assert.equal(existsSync(createdComparePath), false, "render_view comparison temp JPEG must be unlinked after inline response");

  // Reject non-JPEG outputPath in comparison mode
  const badExt = await client.callTool({ name: "render_view", arguments: { viewIds: ["A", "B"], outputPath: path.join(dir, "bad.png") } });
  assert.equal(badExt.isError, true);
  assert.match(badExt.content[0].text, /JPEG-only/);
});
