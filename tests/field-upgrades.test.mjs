import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { preprocessPjsrSource } from "../packages/engine/dist/pjsr/scripts.js";
import { exportDeliverableScript, cropPadWcsScript, renderCompareScript, processIconsScript } from "../packages/engine/dist/pjsr/advanced.js";
import { manageWindowsScript, cloneImageScript, pipelineScript } from "../packages/engine/dist/pjsr/workspace.js";
import { renderScript } from "../packages/engine/dist/pjsr/render.js";
import { noiseSpectrumScript, colorSpectrumScript } from "../packages/engine/dist/pjsr/measure-spectrum.js";
import { queryFieldObjectsScript } from "../packages/engine/dist/pjsr/catalogs.js";
import { createServer } from "../build/server.js";

async function connect(t, runtime, options) {
  const server = createServer(runtime, options);
  const client = new Client({ name: "field-upgrades-test", version: "1" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  t.after(async () => { await client.close(); await server.close(); });
  await server.connect(a);
  await client.connect(b);
  return client;
}

test("preprocessPjsrSource preserves ES2022 private class fields (#tolerance, #catalogs) while expanding #include/#elif", async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "bifrost-preproc-"));
  try {
    await fs.writeFile(path.join(tmp, "defs.jsh"), "var INCLUDED_FLAG = 42;\n");
    const src = [
      "#feature-id Test > PrivateFields",
      '#include "defs.jsh"',
      "#define MODE_B 1",
      "#ifdef MODE_A",
      "var branch = 'A';",
      "#elif MODE_B",
      "var branch = 'B';",
      "#else",
      "var branch = 'C';",
      "#endif",
      "class CatalogDemo {",
      "  static #catalogs = [];",
      "  #tolerance = 0.05;",
      "  check(x) { return Math.abs(x) < this.#tolerance && CatalogDemo.#catalogs.length >= 0; }",
      "}",
    ].join("\n");
    const res = await preprocessPjsrSource(src, path.join(tmp, "test.js"), { includeDirs: [tmp] });
    assert.match(res.code, /var INCLUDED_FLAG = 42;/);
    assert.match(res.code, /var branch = 'B';/);
    assert.doesNotMatch(res.code, /var branch = 'A';/);
    assert.match(res.code, /static #catalogs = \[\];/);
    assert.match(res.code, /#tolerance = 0\.05;/);
    assert.doesNotMatch(res.code, /#feature-id/);
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
});

test("run_script preprocesses prelude and epilogue #include directives together with inline code", async (t) => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "bifrost-prelude-"));
  t.after(() => fs.rm(tmp, { recursive: true, force: true }));
  await fs.writeFile(path.join(tmp, "undo.jsh"), "var UndoFlag_NoSwapFile = 1;\n");

  let sentCode = "";
  const client = await connect(t, {
    async request(op, args) {
      assert.equal(op, "script.evaluate");
      sentCode = String(args.code);
      return { value: 1 };
    },
  });
  const res = await client.callTool({
    name: "run_script",
    arguments: {
      prelude: '#include "undo.jsh"',
      code: "var x = UndoFlag_NoSwapFile;",
      epilogue: "x",
      preprocess: true,
      includeDirs: [tmp],
    },
  });
  assert.equal(res.isError, undefined);
  assert.match(sentCode, /var UndoFlag_NoSwapFile = 1;/);
  assert.doesNotMatch(sentCode, /#include "undo\.jsh"/);
});

test("list_open_images returns compact summaries by default and full payload with verbose:true", async (t) => {
  const mockImages = [
    {
      id: "NGC2264_master",
      filePath: "/very/long/path/to/NGC2264_master_32f.xisf",
      visible: true,
      iconic: true,
      geometry: { width: 6248, height: 4176, channels: 3 },
      sample: { bits: 32, floatingPoint: true, color: true },
      astrometry: { hasSolution: true },
      views: [{ id: "NGC2264_master", kind: "main" }, { id: "Preview01", kind: "preview" }],
    },
  ];
  const client = await connect(t, {
    identity: { instanceId: 1, sessionId: "s1", endpoint: "/tmp/pi.sock", operations: ["a", "b", "c"] },
    async request(op) {
      assert.equal(op, "image.list");
      return { images: mockImages };
    },
  });

  const compact = await client.callTool({ name: "list_open_images", arguments: {} });
  assert.equal(compact.isError, undefined);
  const cImg = compact.structuredContent.data.images[0];
  assert.equal(cImg.id, "NGC2264_master");
  assert.equal(cImg.size, "6248x4176");
  assert.equal(cImg.hasWcs, true);
  assert.equal(cImg.iconic, true);
  assert.deepEqual(cImg.previews, ["Preview01"]);
  assert.equal("filePath" in cImg, false);
  assert.equal("operations" in compact.structuredContent.data.runtime, false);

  const verbose = await client.callTool({ name: "list_open_images", arguments: { verbose: true } });
  assert.equal(verbose.isError, undefined);
  assert.equal(verbose.structuredContent.data.images[0].filePath, mockImages[0].filePath);
  assert.deepEqual(verbose.structuredContent.data.runtime.operations, ["a", "b", "c"]);
});

test("save_image supports batch deliverables and keeps export directory completely free of .sothis.jsonl sidecars", async (t) => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "bifrost-deliverables-"));
  const ledgerHome = path.join(tmp, "bifrost-home");
  const exportDir = path.join(tmp, "export");
  await fs.mkdir(exportDir, { recursive: true });
  const prevHome = process.env.BIFROST_HOME;
  process.env.BIFROST_HOME = ledgerHome;
  t.after(async () => {
    if (prevHome === undefined) delete process.env.BIFROST_HOME;
    else process.env.BIFROST_HOME = prevHome;
    await fs.rm(tmp, { recursive: true, force: true });
  });

  const masterXisf = path.join(exportDir, "M42_master.xisf");
  const fullJpg = path.join(exportDir, "M42_full_sRGB.jpg");
  const socialJpg = path.join(exportDir, "M42_social_3200.jpg");

  const calls = [];
  const client = await connect(t, {
    async request(op, args) {
      calls.push({ op, args });
      if (op === "image.save") {
        await fs.writeFile(args.path, "mock-xisf");
        return { imageId: args.imageId, path: args.path, saved: true, formatHints: args.formatHints };
      }
      if (op === "script.evaluate") {
        const m = String(args.code).match(/var outPath = ("[^"]+");/);
        const outPath = JSON.parse(m[1]);
        await fs.writeFile(outPath, "mock-jpg");
        return { value: JSON.stringify({ viewId: "M42", outputPath: outPath, width: 3200, height: 2138, bitDepth: "8", iccProfile: "sRGB IEC61966-2.1" }) };
      }
      throw new Error(`Unexpected op ${op}`);
    },
  });

  const res = await client.callTool({
    name: "save_image",
    arguments: {
      viewId: "M42",
      overwrite: true,
      deliverables: [
        { filePath: masterXisf },
        { filePath: fullJpg, bitDepth: "8", iccProfile: "sRGB", quality: 96 },
        { filePath: socialJpg, bitDepth: "8", iccProfile: "sRGB", maxEdge: 3200, quality: 92 },
      ],
    },
  });
  assert.equal(res.isError, undefined);
  assert.equal(res.structuredContent.data.count, 3);
  const filesInExport = (await fs.readdir(exportDir)).sort();
  assert.deepEqual(filesInExport, ["M42_full_sRGB.jpg", "M42_master.xisf", "M42_social_3200.jpg"]);
  assert.equal(filesInExport.some((f) => f.includes(".sothis.jsonl")), false);
  const ledgers = await fs.readdir(path.join(ledgerHome, "ledgers"));
  assert.equal(ledgers.length, 3);
});

test("PJSR builders emit valid syntax for sRGB ICC, WCS clone/crop/pad, manage_windows, spectrum metrics, and catalogs", () => {
  const s1 = exportDeliverableScript({ viewId: "V", outputPath: "/tmp/out.jpg", bitDepth: "8", iccProfile: "sRGB", quality: 95 });
  assert.match(s1, /sRGB IEC61966-2\.1/);
  assert.match(s1, /AssignICCProfile/);
  assert.match(s1, /icc-profile/);

  const s2 = manageWindowsScript({
    closeMatching: ["tmp_*"],
    keepIds: ["main"],
    arrangeIcons: { edge: "left", spacingX: 260, spacingY: 40 },
    quitHost: { confirm: true, discardUnsavedChanges: false },
  });
  assert.match(s2, /tmp_\*/);
  assert.match(s2, /arrangedIcons/);
  assert.match(s2, /terminateInstance/);

  const s3 = cloneImageScript("src", "dst");
  assert.match(s3, /regenerateAstrometricSolution/);
  assert.match(s3, /rgbWorkingSpace/);

  const s4 = cropPadWcsScript({ viewId: "V", mode: "dynamic_crop", newId: "V_rot", angleDeg: 25, width: 1200, height: 1800 });
  assert.match(s4, /DynamicCrop/);
  assert.match(s4, /LinearTransformationMatrix/);

  const s5 = noiseSpectrumScript("V");
  assert.match(s5, /darkPitRisk/);
  assert.match(s5, /overSmoothedRisk/);

  const s6 = colorSpectrumScript("V", { referencePath: "/tmp/ref.jpg" });
  assert.match(s6, /new Bitmap\(refPath\)/);
  assert.match(s6, /topMissingHues/);

  const s7 = renderCompareScript({ viewIds: ["V", "/tmp/ref.jpg"], outputPath: "/tmp/cmp.jpg" });
  assert.match(s7, /isReference: true/);

  const s8 = queryFieldObjectsScript({ viewId: "V", catalogs: ["Messier", "Sh2", "LDN"], renderAnnotatedPath: "/tmp/ann.jpg" });
  assert.match(s8, /ExtendedSources/);
  assert.match(s8, /celestialToImage/);
  assert.match(s8, /RS\.noGUIMessages = true;/);

  // Verify every geometric PJSR helper sets noGUIMessages = true to prevent spline-WCS modal deadlocks
  const s1Resized = exportDeliverableScript({ viewId: "V", outputPath: "/tmp/out.jpg", maxEdge: 3200 });
  assert.match(s1Resized, /RS\.noGUIMessages = true;/);
  assert.match(s7, /RS\.noGUIMessages = true;/);
  const sRender = renderScript("V", "/tmp/r.jpg", "auto", undefined, 2, 95, undefined, 1600);
  assert.match(sRender, /IR\.noGUIMessages = true;/);
  assert.match(sRender, /RS\.noGUIMessages = true;/);
  const sIcon = processIconsScript({ action: "execute", iconId: "MyResampleIcon", viewId: "V" });
  assert.match(sIcon, /inst\.noGUIMessages = true/);
  const sPipe = pipelineScript([{ action: "process", processId: "Resample", viewId: "V", settings: { xSize: 0.5 } }], []);
  assert.match(sPipe, /proc\.noGUIMessages = true/);
});

test("run_process auto-injects noGUIMessages:true for PixInsight geometry processes while honoring explicit overrides", async (t) => {
  const seen = [];
  const client = await connect(t, {
    async request(op, args) {
      seen.push({ op, args });
      return { processId: args.processId, executed: true, durationMs: 5 };
    },
  });

  for (const proc of ["Resample", "IntegerResample", "Crop", "DynamicCrop", "Rotation", "FastRotation"]) {
    const res = await client.callTool({
      name: "run_process",
      arguments: { processId: proc, viewId: "M42", settings: {} },
    });
    assert.equal(res.isError, undefined);
    const last = seen.at(-1);
    assert.equal(last.op, "process.execute");
    assert.equal(last.args.parameters.noGUIMessages, true, `Expected ${proc} to default noGUIMessages=true`);
  }

  // Respect explicit false override
  await client.callTool({
    name: "run_process",
    arguments: { processId: "Resample", viewId: "M42", settings: { xSize: 0.5, noGUIMessages: false } },
  });
  assert.equal(seen.at(-1).args.parameters.noGUIMessages, false);

  // Do not inject noGUIMessages on non-geometric processes
  await client.callTool({
    name: "run_process",
    arguments: { processId: "HistogramTransformation", viewId: "M42", settings: {} },
  });
  assert.equal("noGUIMessages" in seen.at(-1).args.parameters, false);
});

test("Python siril_metrics: noise_spectrum catches 20px dark pits, color_spectrum diffs disk ref, compare plate mixes ref, and CSV catalog queries NGC 2264", async (t) => {
  let pythonBin = null;
  for (const py of process.platform === "win32" ? ["python", "python3"] : ["python3", "python"]) {
    const probe = spawnSync(py, ["-c", "import numpy"], { encoding: "utf8", timeout: 5000 });
    if (probe.status === 0) {
      pythonBin = py;
      break;
    }
  }
  if (!pythonBin) {
    t.skip("Python with numpy not available on this runner");
    return;
  }
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "bifrost-py-metrics-"));
  try {
    const pyScript = `
import json, math, os, sys
sys.path.insert(0, ${JSON.stringify(path.resolve("runtime/siril"))})
import numpy as np
import siril_metrics as m

rng = np.random.default_rng(7)
H, W = 256, 256
# 1. Clean faint background vs 20px dark-pit mottled nebula
base = np.full((3, H, W), 0.25, dtype=np.float32) + rng.normal(0, 0.008, (3, H, W)).astype(np.float32)
yy, xx = np.mgrid[0:H, 0:W]
pits = -0.09 * (np.sin(2*math.pi*xx/28.0) * np.sin(2*math.pi*yy/28.0))
mottled = np.clip(base + pits[None, :, :], 0.0, 1.0).astype(np.float32)

ns_clean = m.compute_noise_spectrum(np.clip(base, 0, 1), "clean")
ns_mottled = m.compute_noise_spectrum(mottled, "mottled")

# 2. Color spectrum + disk reference diff (when Pillow is available)
has_pil = m._PILImage is not None
ref_rgb = np.zeros((128, 128, 3), dtype=np.uint8)
ref_rgb[:, :64] = [230, 165, 25]
ref_rgb[:, 64:] = [25, 195, 220]
ref_path = os.path.join(${JSON.stringify(tmp)}, "ref_gold_cyan.jpg")
m.write_encoded_image(ref_rgb, ref_path, quality=95)

# Candidate view: mostly Purple/Magenta (R=0.7, G=0.15, B=0.75)
cand = np.zeros((3, 128, 128), dtype=np.float32)
cand[0, :, :] = 0.72
cand[1, :, :] = 0.14
cand[2, :, :] = 0.76
cs = m.compute_color_spectrum(cand, "purple_cand", reference_path=(ref_path if has_pil else None), include_background=True)

# 3. Compare plate mixing linear 32-bit view + reference (kept asis)
plate_path = os.path.join(${JSON.stringify(tmp)}, "plate_ref.jpg")
ref_chw = m.load_reference_chw(ref_path) if has_pil else np.ascontiguousarray(np.transpose(ref_rgb.astype(np.float32) / 255.0, (2, 0, 1)))
plate = m.render_compare_plate(
    [("purple_cand", "My View", cand * 0.05), ("ref", "Reference", ref_chw)],
    plate_path,
    stf="auto",
    max_tile_edge=256,
    stf_overrides=[None, "asis"],
)

# 4. Offline CSV catalog query centered on NGC 2264 (RA=100.25, Dec=9.88, scale 5 arcsec/px, 1000x800)
cw, ch = 1000, 800
scale_deg = 5.0 / 3600.0
cosd = math.cos(math.radians(9.88))
def pix2rd(x, y):
    return (100.25 - (x - cw/2.0) * scale_deg / cosd, 9.88 - (y - ch/2.0) * scale_deg)
def rd2pix(ra, dec):
    return (cw/2.0 - (ra - 100.25) * cosd / scale_deg, ch/2.0 - (dec - 9.88) / scale_deg)

cat_list = m.query_field_objects_csv(None, "", 0, 0, list_catalogs=True)
ann_path = os.path.join(${JSON.stringify(tmp)}, "ngc2264_ann.jpg")
cat_res = None
if cat_list["catalogCount"] > 0:
    cat_res = m.query_field_objects_csv(
        cand, "ngc2264_test", cw, ch,
        pix2radec_fn=pix2rd, radec2pix_fn=rd2pix,
        render_annotated_path=ann_path, stf="asis", max_edge=600,
    )

print(json.dumps({
    "has_pil": has_pil,
    "clean_s3": ns_clean["bands"][2]["lumaDeltaE"],
    "mottled_s3": ns_mottled["bands"][2]["lumaDeltaE"],
    "mottled_risk": ns_mottled["darkPitRisk"],
    "mottled_verdict": ns_mottled["verdict"],
    "mottled_dip": ns_mottled["bands"][2]["darkDipP90"],
    "l1_diff": cs["diff"]["l1DistancePct"] if has_pil else None,
    "missing": cs["diff"]["topMissingHues"] if has_pil else [],
    "excess": cs["diff"]["topExcessHues"] if has_pil else [],
    "plate_exists": os.path.isfile(plate_path) and os.path.getsize(plate_path) > 500,
    "cat_count": cat_list["catalogCount"],
    "cat_found": cat_res["returnedCount"] if cat_res else 0,
    "cat_ids": [o["id"] for o in cat_res["objects"][:10]] if cat_res else [],
    "ann_exists": os.path.isfile(ann_path) and os.path.getsize(ann_path) > 500 if cat_res else False,
}))
`;
    const run = spawnSync(pythonBin, ["-c", pyScript], { encoding: "utf8", timeout: 30_000 });
    assert.equal(run.status, 0, `Python metrics check failed: ${run.stderr}`);
    const out = JSON.parse(run.stdout.trim());
    assert.ok(out.mottled_s3 > out.clean_s3 * 4, `Expected mottled 16-48px scale (${out.mottled_s3}) >> clean (${out.clean_s3})`);
    assert.equal(out.mottled_risk, true, `Expected darkPitRisk=true, got ${out.mottled_risk} (${out.mottled_verdict})`);
    assert.equal(out.mottled_verdict, "mottled-dark-pits");
    if (out.has_pil) {
      assert.ok(out.l1_diff > 100, `Expected large hue spectral L1 diff, got ${out.l1_diff}`);
      assert.ok(out.missing.length >= 1, "Expected missing warm/cyan hues");
      assert.ok(out.excess.length >= 1, "Expected excess violet/magenta hues");
    }
    assert.equal(out.plate_exists, true);
    if (out.cat_count > 0) {
      assert.ok(out.cat_found >= 1, `Expected at least 1 NGC 2264 catalog object, got ${out.cat_found}`);
      assert.equal(out.ann_exists, true);
    }
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
});
