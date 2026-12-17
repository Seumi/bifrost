import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { imageStatisticsScript } from "../build/pjsr/image-statistics.js";
import { noiseScript } from "../build/pjsr/measure-noise.js";
import { gradientScript } from "../build/pjsr/measure-gradient.js";
import { neutralityScript } from "../build/pjsr/measure-neutrality.js";
import { starMetricsScript } from "../build/pjsr/measure-stars.js";
import { structureColorScript } from "../build/pjsr/measure-structure-color.js";
import { regionsScript } from "../build/pjsr/measure-regions.js";

class Rect { constructor(x0, y0, x1, y1) { Object.assign(this, { x0, y0, x1, y1 }); } }
function host(fail = false) {
  const image = {
    width: 24, height: 24, numberOfChannels: 3, isColor: true, selectedChannel: 1,
    selectedRect: new Rect(3, 4, 8, 10), rangeClippingEnabled: true, stack: [],
    pushSelections() { this.stack.push([this.selectedChannel, this.selectedRect, this.rangeClippingEnabled]); },
    popSelections() { [this.selectedChannel, this.selectedRect, this.rangeClippingEnabled] = this.stack.pop(); },
    resetSelections() { this.selectedChannel = 0; this.selectedRect = new Rect(0, 0, 24, 24); this.rangeClippingEnabled = false; },
    sample(x, y, c) { return 0.1 + x * 0.002 + y * 0.003 + c * 0.001; },
    median() { if (fail) throw new Error("host measurement failed"); return this.selectedRect.x0 === 0 ? 0.1 : 0.9; },
    mean() { return this.median(); }, stdDev() { return 0.01; }, minimum() { return 0.1; }, maximum() { return 0.3; },
    MAD() { return 0.03; }, noiseMRS() { if (fail) throw new Error("host measurement failed"); return [0.02, 200]; },
    getSamples(out) {
      if (fail) throw new Error("host measurement failed");
      out.length = 0;
      const r = this.selectedRect;
      for (let y = r.y0; y < r.y1; ++y) for (let x = r.x0; x < r.x1; ++x) out.push(this.sample(x, y, this.selectedChannel));
    },
  };
  const original = [image.selectedChannel, image.selectedRect, image.rangeClippingEnabled];
  const context = { Rect, View: { viewById: () => ({ isNull: false, image }) } };
  return { image, run: (code) => JSON.parse(vm.runInNewContext(code, context)), check() {
    assert.deepEqual([image.selectedChannel, image.selectedRect, image.rangeClippingEnabled], original);
    assert.equal(image.stack.length, 0);
  } };
}
const scripts = [imageStatisticsScript("V"), noiseScript("V"), gradientScript("V", 2, 0.1),
  neutralityScript("V", "linear", "R", 10000), starMetricsScript("V", 10), structureColorScript("V", null, 2, 10000)];
for (const [index, code] of scripts.entries()) {
  test(`measurement ${index} restores selections on success and host failure`, () => {
    const h = host(); h.run(code); h.check();
    const broken = host(true); assert.throws(() => broken.run(code), /host measurement failed/); broken.check();
  });
}
test("statistics ignore a stale ROI and repeated reads return the same values", () => {
  const h = host(), code = imageStatisticsScript("V");
  assert.equal(h.run(code).statistics[0].mean, 0.1);
  assert.equal(h.run(code).statistics[0].mean, 0.1); h.check();
});
test("fixed regions report sample count, mask coverage and contrast dilution across views", () => {
  const view = (id, added) => ({ fullId: id, uniqueId: id + "-uid", historyIndex: 2,
    image: { width: 20, height: 20, numberOfChannels: 1, isColor: false, sample: (x, y) => 0.1 + (x % 2) * 0.1 + added } });
  const views = { base: view("base", 0), lifted: view("lifted", 0.1), mask: view("mask", 0) };
  views.mask.image.sample = () => 0;
  const run = (rect) => JSON.parse(vm.runInNewContext(regionsScript(["base", "lifted"], [{ name: "outer", rect }], 10000, "mask"), {
    View: { viewById: (id) => views[id] },
  }));
  const result = run([0, 0, 20, 20]), region = result.regions[0];
  assert.equal(region.views[0].sampleCount, 400);
  assert.equal(region.mask.positiveFraction, 0);
  assert.ok(region.views[1].deltaFromFirst.relativeStdDev < 0);
  assert.equal(result.alignmentVerified, false);
  assert.throws(() => run([10, 0, 5, 20]), /Invalid region/);
});
