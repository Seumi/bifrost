import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { generateCriticPack } from "../build/application/critic-pack.js";
import { generateCriticPack as previousExport } from "../build/tools/render.js";

async function fixture(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "sothis-pack-test-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  return dir;
}

function fakeBifrost({ width = 2000, height = 1200, isColor = true, stars = [{ x: 1000, y: 600 }] } = {}) {
  const calls = [];
  return {
    calls,
    async request(operation, { code }) {
      assert.equal(operation, "script.evaluate");
      const guarded = /return \(0,eval\)\((".*")\);\}\)\(\)$/.exec(code);
      if (guarded) code = JSON.parse(guarded[1]);
      let output;
      if (code.includes("bmp.save(")) {
        const match = /bmp\.save\(("(?:\\.|[^"\\])*"),\s*(\d+)\)/.exec(code);
        assert.ok(match, "render output path must be JSON-encoded in the PJSR source");
        const file = JSON.parse(match[1]);
        await fs.writeFile(file, "fake jpeg");
        const name = path.basename(file);
        calls.push({ kind: "render", name, code });
        output = { viewId: "VIEW", path: file, width: 640, height: 400,
          warnings: name === "full.jpg" ? ["check stretch"] : [] };
      } else if (code.includes("isColor: img.isColor")) {
        calls.push({ kind: "dimensions" });
        output = { width, height, isColor, source: { viewId: "VIEW", viewUniqueId: "uid-VIEW", historyPosition: 3 } };
      } else if (code.includes("brightestStars: brightest")) {
        calls.push({ kind: "stars" });
        output = { brightestStars: stars, starCount: stars.length };
      } else if (code.includes("gridSize")) {
        calls.push({ kind: "gradient" });
        output = { cornerSpread: 0.01 };
      } else if (code.includes("signalChannel")) {
        calls.push({ kind: "neutrality" });
        output = { bgChroma: 0.02 };
      } else {
        calls.push({ kind: "noise" });
        output = { sigma: 0.004 };
      }
      return { value: JSON.stringify(output) };
    },
  };
}

test("critic pack is an application use case with a compatible previous export", async (t) => {
  const dir = await fixture(t);
  const bridge = fakeBifrost();
  assert.equal(previousExport, generateCriticPack);
  const result = await generateCriticPack(bridge, "VIEW", dir, "linear");
  const renders = bridge.calls.filter((call) => call.kind === "render");
  assert.deepEqual(renders.map((r) => r.name), [
    "full.jpg", "corner-tl.jpg", "corner-tr.jpg", "corner-bl.jpg", "corner-br.jpg", "core.jpg", "stars.jpg",
  ]);
  assert.match(renders[0].code, /var dsf = 2;/); // 2000px full field -> ~1500px reduction
  assert.match(renders.at(-1).code, /var r = \[700,400,1300,800\]/); // brightest star, 1:1
  assert.deepEqual(result.files, [...renders.map((r) => r.name), "metrics.json"]);
  assert.deepEqual(result.warnings, ["check stretch"]);
  const manifest = JSON.parse(await fs.readFile(path.join(dir, "metrics.json"), "utf8"));
  assert.deepEqual(manifest.warnings, ["check stretch"]);
  assert.equal(manifest.stars.starCount, 1);
  assert.deepEqual(bridge.calls.filter((call) => call.kind !== "render").map((c) => c.kind),
    ["dimensions", "noise", "gradient", "neutrality", "stars"]);
});

test("invalid image dimensions fail before rendering or writing a manifest", async (t) => {
  const dir = await fixture(t);
  const bridge = fakeBifrost({ width: 0 });
  await assert.rejects(generateCriticPack(bridge, "VIEW", dir, "final"), /width|greater than 0/i);
  assert.deepEqual(bridge.calls.map((c) => c.kind), ["dimensions"]);
  assert.deepEqual(await fs.readdir(dir), []);
});

test("invalid brightest-star coordinates cannot produce a misleading pack manifest", async (t) => {
  const dir = await fixture(t);
  const bridge = fakeBifrost({ stars: [{ x: "1000", y: 600 }] });
  await assert.rejects(generateCriticPack(bridge, "VIEW", dir, "final"), /x|number/i);
  await assert.rejects(fs.stat(path.join(dir, "metrics.json")), { code: "ENOENT" });
});

test("mono pack skips neutrality and uses the explicit shared stars crop", async (t) => {
  const dir = await fixture(t);
  const bridge = fakeBifrost({ isColor: false, stars: [] });
  const result = await generateCriticPack(bridge, "VIEW", dir, "poststretch", undefined, [50, 60, 250, 260]);
  assert.ok(result.files.includes("stars.jpg"));
  assert.ok(bridge.calls.every((c) => c.kind !== "neutrality"));
  assert.match(bridge.calls.find((c) => c.name === "stars.jpg").code, /var r = \[50,60,250,260\]/);
  const manifest = JSON.parse(await fs.readFile(path.join(dir, "metrics.json"), "utf8"));
  assert.equal(manifest.neutrality, undefined);
});
