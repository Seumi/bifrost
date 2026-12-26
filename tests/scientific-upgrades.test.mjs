import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createServer } from "../build/server.js";
import { createUnifiedServer } from "../build/unified/server.js";
import { inspectSubframes } from "../packages/engine/dist/application/subframe-inspector.js";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function findPythonWithNumpy() {
  for (const py of ["python3", "python"]) {
    const res = spawnSync(py, ["-c", "import numpy; print(numpy.__version__)"], { encoding: "utf8", timeout: 5000 });
    if (res.status === 0) return py;
  }
  return null;
}

const pythonBin = findPythonWithNumpy();

// ---------------------------------------------------------------------------
// Helper: write synthetic FITS (16-bit int or -32 float) & XISF (zlib+sh)
// ---------------------------------------------------------------------------

function makeFitsCard(key, val) {
  let rhs;
  if (typeof val === "boolean") rhs = val ? "T".padStart(20) : "F".padStart(20);
  else if (typeof val === "number") rhs = String(val).padStart(20);
  else rhs = `'${String(val).replace(/'/g, "''")}'`.padEnd(20);
  return `${key.padEnd(8).slice(0, 8)}= ${rhs}`.padEnd(80).slice(0, 80);
}

function encodeFits(width, height, pixels01, { bitpix = 16, keywords = {} } = {}) {
  const cards = [
    makeFitsCard("SIMPLE", true),
    makeFitsCard("BITPIX", bitpix),
    makeFitsCard("NAXIS", 2),
    makeFitsCard("NAXIS1", width),
    makeFitsCard("NAXIS2", height),
  ];
  if (bitpix === 16) {
    cards.push(makeFitsCard("BZERO", 32768));
    cards.push(makeFitsCard("BSCALE", 1));
  }
  for (const [k, v] of Object.entries(keywords)) {
    cards.push(makeFitsCard(k, v));
  }
  cards.push("END".padEnd(80));
  const rawHeader = cards.join("");
  const hdrBlocks = Math.ceil(rawHeader.length / 2880);
  const hdrBuf = Buffer.from(rawHeader.padEnd(hdrBlocks * 2880, " "), "latin1");

  const bps = Math.abs(bitpix) / 8;
  const rawDataLen = width * height * bps;
  const dataBlocks = Math.ceil(rawDataLen / 2880);
  const dataBuf = Buffer.alloc(dataBlocks * 2880);
  for (let i = 0; i < width * height; ++i) {
    const v = Math.max(0, Math.min(1, pixels01[i]));
    if (bitpix === 16) {
      const u16 = Math.round(v * 65535);
      dataBuf.writeInt16BE(u16 - 32768, i * 2);
    } else if (bitpix === -32) {
      dataBuf.writeFloatBE(v, i * 4);
    }
  }
  return Buffer.concat([hdrBuf, dataBuf]);
}

function shuffleBytes(raw, itemSize) {
  const count = Math.floor(raw.length / itemSize);
  const out = Buffer.allocUnsafe(raw.length);
  for (let b = 0; b < itemSize; ++b) {
    const dstBase = b * count;
    for (let i = 0; i < count; ++i) out[dstBase + i] = raw[i * itemSize + b];
  }
  return out;
}

function encodeXisf(width, height, pixels01, { compress = true, keywords = {} } = {}) {
  const rawBuf = Buffer.allocUnsafe(width * height * 4);
  for (let i = 0; i < width * height; ++i) rawBuf.writeFloatLE(pixels01[i], i * 4);
  const payload = compress ? zlib.deflateSync(shuffleBytes(rawBuf, 4)) : rawBuf;

  const kwXml = Object.entries(keywords)
    .map(([k, v]) => `    <FITSKeyword name="${k}" value="${typeof v === "string" ? `'${v}'` : v}" comment=""/>`)
    .join("\n");

  const buildXml = (offset) =>
    `<?xml version="1.0" encoding="UTF-8"?>\n<xisf version="1.0">\n` +
    `  <Image geometry="${width}:${height}:1" sampleFormat="Float32" byteOrder="little" colorSpace="Gray" ` +
    `${compress ? `compression="zlib+sh:${rawBuf.length}:4" ` : ""}` +
    `location="attachment:${offset}:${payload.length}">\n${kwXml}\n  </Image>\n</xisf>`;

  // Fix attachment offset cleanly
  let xml = buildXml(4096);
  let headerBytes = Buffer.from(xml, "utf8");
  const attachOffset = Math.ceil((16 + headerBytes.length + 32) / 16) * 16;
  xml = buildXml(attachOffset);
  headerBytes = Buffer.from(xml, "utf8");
  const padLen = attachOffset - (16 + headerBytes.length);

  const prefix = Buffer.alloc(16);
  prefix.write("XISF0100", 0, "ascii");
  prefix.writeUInt32LE(headerBytes.length, 8);
  prefix.writeUInt32LE(0, 12);
  return Buffer.concat([prefix, headerBytes, Buffer.alloc(Math.max(0, padLen)), payload]);
}

function synthesizeStarfield(W, H, {
  bg = 0.05,
  noise = 0.0025,
  sigmaX = 1.4,
  sigmaY = 1.4,
  thetaDeg = 0,
  numStars = 32,
  starAmp = 0.55,
  seed = 1,
} = {}) {
  const img = new Float32Array(W * H);
  // Deterministic fast LCG noise
  let s = (seed * 1664525 + 1013904223) >>> 0;
  const rand = () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296;
  };
  for (let i = 0; i < img.length; ++i) {
    const g = (rand() + rand() + rand() - 1.5) * 1.414 * noise;
    img[i] = Math.max(0, Math.min(1, bg + g));
  }
  const rad = (thetaDeg * Math.PI) / 180;
  const cs = Math.cos(rad);
  const sn = Math.sin(rad);
  const cols = Math.ceil(Math.sqrt(numStars));
  const rows = Math.ceil(numStars / cols);
  let placed = 0;
  for (let r = 0; r < rows && placed < numStars; ++r) {
    for (let c = 0; c < cols && placed < numStars; ++c) {
      const cx = Math.round(((c + 0.5) / cols) * (W - 60) + 30);
      const cy = Math.round(((r + 0.5) / rows) * (H - 60) + 30);
      const amp = starAmp * (0.55 + 0.45 * ((placed % 4) / 3));
      const radBox = Math.ceil(Math.max(sigmaX, sigmaY) * 4.5);
      for (let dy = -radBox; dy <= radBox; ++dy) {
        const y = cy + dy;
        if (y < 0 || y >= H) continue;
        for (let dx = -radBox; dx <= radBox; ++dx) {
          const x = cx + dx;
          if (x < 0 || x >= W) continue;
          const u = dx * cs + dy * sn;
          const v = -dx * sn + dy * cs;
          const g = amp * Math.exp(-0.5 * ((u * u) / (sigmaX * sigmaX) + (v * v) / (sigmaY * sigmaY)));
          img[y * W + x] = Math.min(0.94, img[y * W + x] + g);
        }
      }
      placed++;
    }
  }
  return img;
}

// ---------------------------------------------------------------------------
// 1. Python 32-bit NumPy siril_metrics.py tests (Siril & SASpro parity)
// ---------------------------------------------------------------------------

test("Python 32-bit scientific metrics: noise_spectrum retention, perceptual colorimetry, diff_audit, channel_regression & artifact_scan", { skip: !pythonBin }, () => {
  const pyScript = `
import json, sys, math
import numpy as np
sys.path.insert(0, ${JSON.stringify(path.join(repoRoot, "runtime", "siril"))})
import siril_metrics as m

rng = np.random.default_rng(7)
H, W = 192, 192
yy, xx = np.mgrid[0:H, 0:W].astype(np.float32)

# A) noise_spectrum with baseline retention (>35% micro-texture loss -> overSmoothingAlert)
base_tex = 0.25 + 0.04 * np.sin(xx * 0.55) * np.cos(yy * 0.55) + rng.normal(0.0, 0.012, (H, W)).astype(np.float32)
base_chw = np.clip(np.stack([base_tex, base_tex, base_tex], axis=0), 0.0, 1.0)
wax_tex = m._box_blur_2d(base_tex, 6)
wax_chw = np.clip(np.stack([wax_tex, wax_tex, wax_tex], axis=0), 0.0, 1.0)
ns = m.compute_noise_spectrum(wax_chw, "Wax", baseline_chw=base_chw, baseline_view_id="Base")
assert "retention" in ns, "Missing retention block"
assert ns["retention"]["overSmoothingAlert"] is True, f"Expected overSmoothingAlert, got {ns['retention']}"
assert ns["retention"]["textureDropPct"] > 35.0
assert "skewness" in ns["bands"][2] and "darkPitFractionPct" in ns["bands"][2]

# B) color_spectrum perceptual colorimetry (muddy olive + hard hue cliff + highlight washout)
col = np.zeros((3, H, W), dtype=np.float32)
# Half muddy olive mid-dark (L* ~ 30, hue ~ 70 deg, low purity)
col[0, :H//2, :] = 0.30; col[1, :H//2, :] = 0.29; col[2, :H//2, :] = 0.22
# Bottom half hard stripes alternating red (0 deg) and cyan (180 deg) + washed-out white highlight band
col[0, H//2:3*H//4, ::2] = 0.75; col[1, H//2:3*H//4, ::2] = 0.20; col[2, H//2:3*H//4, ::2] = 0.20
col[0, H//2:3*H//4, 1::2] = 0.20; col[1, H//2:3*H//4, 1::2] = 0.72; col[2, H//2:3*H//4, 1::2] = 0.75
col[:, 3*H//4:, :] = 0.92
cs = m.compute_color_spectrum(col, "ColorTest", include_background=True)
assert cs["muddyChromaIndexPct"] > 20.0, f"Expected muddyChromaIndexPct > 20, got {cs['muddyChromaIndexPct']}"
assert cs["hueDiscontinuityPct"] > 10.0, f"Expected hueDiscontinuityPct > 10, got {cs['hueDiscontinuityPct']}"
assert len(cs["chromaByLuminance"]) == 6
assert cs["highlightWashoutRatio"] is not None and cs["highlightWashoutRatio"] < 0.55

# C) diff_audit (SNR gain + dark ringing + truth correlation)
neb = np.clip(0.06 + 0.38 * np.exp(-((xx - 96.0)**2 + (yy - 96.0)**2) / (2.0 * 32.0**2)) * (1.0 + 0.15 * np.sin(xx * 0.35)), 0.0, 1.0).astype(np.float32)
noisy = np.clip(neb + rng.normal(0.0, 0.015, (H, W)).astype(np.float32), 0.0, 1.0)
clean = np.clip(neb + rng.normal(0.0, 0.003, (H, W)).astype(np.float32), 0.0, 1.0)
da_good = m.compute_diff_audit(noisy[None], clean[None], "Noisy", "Clean", truth_chw=neb[None], truth_id="HaTruth")
assert da_good["bgSnrGainDb"] > 6.0, f"Expected SNR gain > 6 dB, got {da_good['bgSnrGainDb']}"
assert da_good["nebulaSsim"] > 0.85, f"Expected high SSIM, got {da_good['nebulaSsim']}"
assert da_good["truthCorrelation"]["hallucinationRisk"] is False

# Inject dark ringing moat around bright disc
disc = np.full((H, W), 0.12, dtype=np.float32)
r_disc = np.hypot(xx - 96.0, yy - 96.0)
disc[r_disc < 20.0] = 0.78
ringed = disc.copy()
ringed[(r_disc >= 20.0) & (r_disc < 25.0)] = 0.03
da_ring = m.compute_diff_audit(disc[None], ringed[None], "Disc", "Ringed")
assert da_ring["darkRinging"]["ringingRisk"] == "high", f"Expected high ringing risk, got {da_ring['darkRinging']}"

# D) channel_regression: PCS continuum (Ha = 0.35 * R + emission + offset) & HDR scale (2.4 * Short)
r_band = np.clip(0.04 + 0.25 * np.exp(-((xx - 60.0)**2 + (yy - 96.0)**2) / (2.0 * 24.0**2)) + rng.uniform(0.0, 0.12, (H, W)), 0.0, 1.0).astype(np.float32)
ha_em = (0.28 * np.exp(-((xx - 140.0)**2 + (yy - 96.0)**2) / (2.0 * 14.0**2))).astype(np.float32)
ha_band = np.clip(0.02 + 0.35 * (r_band - 0.04) + ha_em + rng.normal(0.0, 0.001, (H, W)), 0.0, 1.0).astype(np.float32)
reg_pcs = m.compute_channel_regression(ha_band[None], r_band[None], "Ha", "R", mode="pcs_continuum")
assert abs(reg_pcs["slopeK"] - 0.35) < 0.05, f"Expected PCS k~0.35, got {reg_pcs['slopeK']}"
assert reg_pcs["r2"] > 0.90

short_exp = np.clip(0.02 + 0.20 * np.exp(-((xx - 96.0)**2 + (yy - 96.0)**2) / (2.0 * 30.0**2)) + rng.uniform(0.0, 0.05, (H, W)), 0.0, 1.0).astype(np.float32)
long_exp = np.clip(0.05 + 2.40 * (short_exp - 0.02) + rng.normal(0.0, 0.001, (H, W)), 0.0, 1.0).astype(np.float32)
reg_hdr = m.compute_channel_regression(long_exp[None], short_exp[None], "Long", "Short", mode="hdr_scale")
assert abs(reg_hdr["slopeK"] - 2.40) < 0.08, f"Expected HDR k~2.40, got {reg_hdr['slopeK']}"

# E) artifact_scan: diagonal satellite trail + bright star with 30px OIII halo
art = np.clip(0.05 + rng.normal(0.0, 0.002, (256, 256)).astype(np.float32), 0.0, 1.0)
y2, x2 = np.mgrid[0:256, 0:256].astype(np.float32)
# Inject diagonal trail from (20, 40) to (230, 210)
dx_l, dy_l = 210.0, 170.0
norm_l = math.hypot(dx_l, dy_l)
dist_line = np.abs((x2 - 20.0) * dy_l - (y2 - 40.0) * dx_l) / norm_l
art += (0.045 * np.exp(-0.5 * (dist_line / 1.1)**2)).astype(np.float32)
# Inject bright star at odd coords (191, 75) with extended 22-45px optical halo ring
rs = np.hypot(x2 - 191.0, y2 - 75.0)
art += (0.85 * np.exp(-0.5 * (rs / 2.2)**2)).astype(np.float32)
art += (0.055 * np.exp(-0.5 * ((rs - 30.0) / 8.0)**2)).astype(np.float32)
art = np.clip(art, 0.0, 1.0)
scan = m.compute_artifact_scan(art[None], "ArtifactTest", max_halo_radius_px=80)
assert scan["trailCount"] == 1, f"Expected exactly 1 satellite trail (no side-lobes), got {scan}"
assert scan["haloStarCount"] == 1, f"Expected exactly 1 optical star halo detected, got {scan}"
print(json.dumps({"ok": True, "pcsK": reg_pcs["slopeK"], "hdrK": reg_hdr["slopeK"], "trails": scan["trailCount"], "halos": scan["haloStarCount"]}))
`;
  const res = spawnSync(pythonBin, ["-c", pyScript], { encoding: "utf8", timeout: 30_000 });
  assert.equal(res.status, 0, `Python scientific metrics test failed:\nSTDOUT: ${res.stdout}\nSTDERR: ${res.stderr}`);
  const parsed = JSON.parse(res.stdout.trim());
  assert.equal(parsed.ok, true);
});

// ---------------------------------------------------------------------------
// 2. Engine-agnostic inspect_subframes (FITS 16b/32f, CFA, XISF zlib+sh, quarantine)
// ---------------------------------------------------------------------------

test("inspectSubframes accurately classifies clean, cloudy, trailed, defocused, CFA, XISF and skips calibration frames", async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "bifrost-subframes-"));
  const quarantineDir = path.join(tmp, "rejected");
  try {
    const W = 256, H = 256;

    // 4 clean Ha 16-bit FITS subframes
    for (let i = 1; i <= 4; ++i) {
      const px = synthesizeStarfield(W, H, { bg: 0.045, sigmaX: 1.45, sigmaY: 1.42, numStars: 36, seed: 10 + i });
      await fs.writeFile(
        path.join(tmp, `Light_Ha_00${i}.fits`),
        encodeFits(W, H, px, { bitpix: 16, keywords: { FILTER: "Ha", EXPTIME: 300, OBJECT: "NGC 2264", IMAGETYP: "LIGHT" } }),
      );
    }

    // 1 cloudy / hazy Ha subframe (bright sky + dim/few stars)
    const cloudy = synthesizeStarfield(W, H, { bg: 0.24, noise: 0.008, sigmaX: 1.6, sigmaY: 1.6, numStars: 8, starAmp: 0.14, seed: 50 });
    await fs.writeFile(
      path.join(tmp, "Light_Ha_005_cloud.fits"),
      encodeFits(W, H, cloudy, { bitpix: 16, keywords: { FILTER: "Ha", EXPTIME: 300, IMAGETYP: "LIGHT" } }),
    );

    // 1 strongly trailed Ha subframe (guiding excursion: sigmaX=4.2, sigmaY=1.3)
    const trailed = synthesizeStarfield(W, H, { bg: 0.046, sigmaX: 4.2, sigmaY: 1.35, thetaDeg: 32, numStars: 36, seed: 60 });
    await fs.writeFile(
      path.join(tmp, "Light_Ha_006_trailed.fits"),
      encodeFits(W, H, trailed, { bitpix: 16, keywords: { FILTER: "Ha", EXPTIME: 300, IMAGETYP: "LIGHT" } }),
    );

    // 1 defocused Ha subframe (bloated round stars: sigma=3.4)
    const defoc = synthesizeStarfield(W, H, { bg: 0.046, sigmaX: 3.4, sigmaY: 3.35, numStars: 36, seed: 70 });
    await fs.writeFile(
      path.join(tmp, "Light_Ha_007_defocus.fits"),
      encodeFits(W, H, defoc, { bitpix: 16, keywords: { FILTER: "Ha", EXPTIME: 300, IMAGETYP: "LIGHT" } }),
    );

    // 2 clean OIII 32-bit float FITS (different background baseline than Ha -> proves per-filter grouping!)
    for (let i = 1; i <= 2; ++i) {
      const px = synthesizeStarfield(W, H, { bg: 0.11, sigmaX: 1.5, sigmaY: 1.48, numStars: 30, seed: 80 + i });
      await fs.writeFile(
        path.join(tmp, `Light_OIII_00${i}.fit`),
        encodeFits(W, H, px, { bitpix: -32, keywords: { FILTER: "OIII", EXPTIME: 300, IMAGETYP: "LIGHT" } }),
      );
    }

    // 1 CFA Bayer RGGB 16-bit FITS (stars on 512x512 -> subgrid 256x256)
    const cfaPx = synthesizeStarfield(512, 512, { bg: 0.06, sigmaX: 2.8, sigmaY: 2.8, numStars: 32, seed: 91 });
    await fs.writeFile(
      path.join(tmp, "Light_OSC_001.fits"),
      encodeFits(512, 512, cfaPx, { bitpix: 16, keywords: { FILTER: "NoFilter", BAYERPAT: "RGGB", EXPTIME: 180, IMAGETYP: "LIGHT" } }),
    );

    // 1 zlib+sh compressed XISF light frame
    const xisfPx = synthesizeStarfield(W, H, { bg: 0.05, sigmaX: 1.45, sigmaY: 1.45, numStars: 32, seed: 95 });
    await fs.writeFile(
      path.join(tmp, "Light_SII_001.xisf"),
      encodeXisf(W, H, xisfPx, { compress: true, keywords: { FILTER: "SII", EXPTIME: 300, IMAGETYP: "LIGHT" } }),
    );

    // 1 DARK calibration frame -> must be skipped when excludeCalibration=true
    const darkPx = new Float32Array(W * H).fill(0.01);
    await fs.writeFile(
      path.join(tmp, "Dark_300s_001.fits"),
      encodeFits(W, H, darkPx, { bitpix: 16, keywords: { IMAGETYP: "DARK", EXPTIME: 300 } }),
    );

    // Dry-run inspection (quarantine NOT applied yet)
    const dry = await inspectSubframes({
      directory: tmp,
      moveRejectedTo: quarantineDir,
      applyQuarantine: false,
    });

    assert.equal(dry.skippedCalibrationFiles, 1, "DARK frame must be skipped");
    assert.equal(dry.analyzedFrames, 11);
    assert.equal(dry.byFilter.length, 4, "Should group Ha, NoFilter, OIII, SII separately");

    const byName = new Map(dry.frames.map((f) => [f.fileName, f]));
    assert.equal(byName.get("Light_Ha_001.fits").accepted, true);
    assert.equal(byName.get("Light_OIII_001.fit").accepted, true);
    assert.equal(byName.get("Light_OSC_001.fits").isCfa, true);
    assert.equal(byName.get("Light_OSC_001.fits").accepted, true);
    assert.equal(byName.get("Light_SII_001.xisf").format, "xisf");
    assert.equal(byName.get("Light_SII_001.xisf").accepted, true);

    assert.equal(byName.get("Light_Ha_005_cloud.fits").accepted, false);
    assert.ok(byName.get("Light_Ha_005_cloud.fits").reasons.includes("cloud_or_haze"));
    assert.equal(byName.get("Light_Ha_006_trailed.fits").accepted, false);
    assert.ok(byName.get("Light_Ha_006_trailed.fits").reasons.includes("trailing"));
    assert.equal(byName.get("Light_Ha_007_defocus.fits").accepted, false);
    assert.ok(byName.get("Light_Ha_007_defocus.fits").reasons.includes("high_fwhm"));

    assert.equal(dry.quarantine.applied, false);
    assert.equal(dry.quarantine.wouldMoveCount, 3);
    assert.equal(dry.quarantine.movedCount, 0);

    // Apply quarantine (non-destructive move of the 3 rejected frames)
    const applied = await inspectSubframes({
      directory: tmp,
      moveRejectedTo: quarantineDir,
      applyQuarantine: true,
    });
    assert.equal(applied.quarantine.applied, true);
    assert.equal(applied.quarantine.movedCount, 3);
    const quarantinedNames = (await fs.readdir(quarantineDir)).sort();
    assert.deepEqual(quarantinedNames, [
      "Light_Ha_005_cloud.fits",
      "Light_Ha_006_trailed.fits",
      "Light_Ha_007_defocus.fits",
    ]);
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// 3. MCP measure_image routing: Native C++20 PCL preference + automatic PJSR fallback
// ---------------------------------------------------------------------------

test("measure_image routes all 5 new scientific metrics to native C++20 PCL when advertised, and falls back to PJSR on older modules", async (t) => {
  const nativeCalls = [];
  const nativeOps = [
    "native.image.noise_spectrum",
    "native.image.color_spectrum",
    "native.image.diff_audit",
    "native.image.channel_regression",
    "native.image.artifact_scan",
  ];
  const makeServerClient = async (ops) => {
    const port = {
      identity: { operations: ops },
      async request(operation, args) {
        nativeCalls.push({ operation, args });
        if (operation === "script.evaluate") {
          return {
            value: JSON.stringify({
              complete: true,
              sourceStateUnchanged: true,
              measurements: [{ metricIndex: 0, kind: "diff_audit", viewIds: ["Cand"], ok: true, data: { fallback: true } }],
            }),
          };
        }
        return { precision: "float32_native", op: operation, ...args };
      },
    };
    const server = createServer(port);
    const client = new Client({ name: "sci-route-test", version: "1" });
    const [a, b] = InMemoryTransport.createLinkedPair();
    t.after(async () => { await client.close(); await server.close(); });
    await server.connect(a);
    await client.connect(b);
    return client;
  };

  // A) Native C++20 PCL module (0.2.0.12+) advertises all 5 ops
  const nativeClient = await makeServerClient(nativeOps);
  const resNative = await nativeClient.callTool({
    name: "measure_image",
    arguments: {
      viewIds: ["Cand"],
      metrics: [
        { kind: "noise_spectrum", baselineViewId: "Base" },
        { kind: "color_spectrum", referencePath: "/tmp/ref.jpg" },
        { kind: "diff_audit", baselineViewId: "Base", truthViewId: "Ha" },
        { kind: "channel_regression", referenceViewId: "R", mode: "pcs_continuum" },
        { kind: "artifact_scan", maxTrails: 4, maxHaloRadiusPx: 90 },
      ],
    },
  });
  assert.equal(resNative.isError, undefined);
  assert.deepEqual(nativeCalls.map((c) => c.operation), nativeOps);
  assert.equal(nativeCalls[0].args.baselineViewId, "Base");
  assert.equal(nativeCalls[2].args.truthViewId, "Ha");
  assert.equal(nativeCalls[3].args.referenceViewId, "R");
  assert.equal(nativeCalls[4].args.maxHaloRadiusPx, 90);

  // B) Older module (no new native ops) -> automatically routes through PJSR script.evaluate
  nativeCalls.length = 0;
  const legacyClient = await makeServerClient(["native.image.psf", "native.image.histogram", "native.image.wcs"]);
  const resLegacy = await legacyClient.callTool({
    name: "measure_image",
    arguments: {
      viewIds: ["Cand"],
      metrics: [{ kind: "diff_audit", baselineViewId: "Base" }],
    },
  });
  assert.equal(resLegacy.isError, undefined);
  assert.equal(nativeCalls.length, 1);
  assert.equal(nativeCalls[0].operation, "script.evaluate");
  assert.equal(resLegacy.structuredContent.data.measurements[0].data.fallback, true);
});

test("createUnifiedServer exposes inspect_subframes and forwards new scientific metrics to Siril/SASpro and PI native ops", async (t) => {
  const seen = [];
  const mockPort = (engine, ops) => ({
    identity: { engine, operations: ops },
    async request(op, args) {
      seen.push({ engine, op, args });
      return { ok: true, engine, op };
    },
    async discoverInstances() { return []; },
    async status() { return { instances: [] }; },
    getHomeDir() { return "/tmp"; },
    getInstanceId() { return 1; },
    getEndpoint() { return "/tmp/1.sock"; },
  });
  const pi = mockPort("pixinsight", ["native.image.diff_audit", "native.image.channel_regression", "native.image.artifact_scan"]);
  const siril = mockPort("siril", ["native.image.diff_audit", "native.image.channel_regression", "native.image.artifact_scan"]);
  const saspro = mockPort("saspro", ["native.image.diff_audit", "native.image.channel_regression", "native.image.artifact_scan"]);

  const server = createUnifiedServer(pi, siril, { sasproSession: saspro });
  const client = new Client({ name: "unified-sci-test", version: "1" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  t.after(async () => { await client.close(); await server.close(); });
  await server.connect(a);
  await client.connect(b);

  const { tools } = await client.listTools();
  assert.ok(tools.some((x) => x.name === "inspect_subframes"), "Unified server must expose inspect_subframes");

  for (const engine of ["pixinsight", "siril", "saspro"]) {
    const res = await client.callTool({
      name: "measure_image",
      arguments: {
        engine,
        viewIds: ["Cand"],
        metrics: [
          { kind: "diff_audit", baselineViewId: "Base" },
          { kind: "channel_regression", referenceViewId: "Ref", mode: "hdr_scale" },
          { kind: "artifact_scan", maxTrails: 3 },
        ],
      },
    });
    assert.equal(res.isError, undefined, `measure_image failed on ${engine}`);
  }
  assert.equal(seen.length, 9);
  assert.ok(seen.some((x) => x.engine === "pixinsight" && x.op === "native.image.diff_audit"));
  assert.ok(seen.some((x) => x.engine === "siril" && x.op === "native.image.channel_regression"));
  assert.ok(seen.some((x) => x.engine === "saspro" && x.op === "native.image.artifact_scan"));
});
