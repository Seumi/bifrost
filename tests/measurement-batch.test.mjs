import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { registerMeasurementTools } from "../build/tools/measurement.js";

class Rect { constructor(x0, y0, x1, y1) { Object.assign(this, { x0, y0, x1, y1 }); } }
function fixture({ failNoise = false } = {}) {
  const calls = [], algorithms = { noise: 0, samples: 0 }, views = new Map();
  for (const id of ["A", "B"]) {
    const image = {
      width: 24, height: 24, numberOfChannels: 3, isColor: true, selectedChannel: 1,
      selectedRect: new Rect(2, 2, 5, 5), stack: [],
      pushSelections() { this.stack.push([this.selectedChannel, this.selectedRect]); },
      popSelections() { [this.selectedChannel, this.selectedRect] = this.stack.pop(); },
      resetSelections() { this.selectedChannel = 0; this.selectedRect = new Rect(0, 0, 24, 24); },
      sample(x, y, c) { return 0.1 + 0.002 * x + 0.003 * y + 0.001 * c + (id === "B" ? 0.1 : 0); },
      mean() { return 0.2; }, median() { return 0.2; }, stdDev() { return 0.01; }, minimum() { return 0.1; }, maximum() { return 0.3; }, MAD() { return 0.03; },
      noiseMRS() { ++algorithms.noise; if (failNoise) throw new Error("MRS unavailable"); return [0.02, 200]; },
      getSamples(out) {
        ++algorithms.samples; out.length = 0; const r = this.selectedRect;
        for (let y = r.y0; y < r.y1; ++y) for (let x = r.x0; x < r.x1; ++x) out.push(this.sample(x, y, this.selectedChannel));
      },
    };
    views.set(id, { fullId: id, uniqueId: "uid-" + id, historyIndex: 2, isNull: false, image });
  }
  const tools = new Map();
  const runtime = { identity: { instanceId: 1, sessionId: "a".repeat(32), spool: "/fixture" }, async request(operation, args) {
    calls.push({ operation, args }); assert.equal(operation, "script.evaluate");
    return { value: vm.runInNewContext(args.code, { Rect, View: { viewById: (id) => views.get(id) ?? null } }) };
  } };
  registerMeasurementTools({ tool(name, description, schema, handler) { tools.set(name, { schema, handler }); } }, runtime);
  return { calls, views, algorithms, tools, measure: tools.get("measure_image").handler };
}

test("default measurement executes statistics only in a single runtime request", async () => {
  const h = fixture();
  assert.deepEqual([...h.tools.keys()], ["measure_image"]);
  const result = await h.measure({ viewIds: ["A"] });
  assert.equal(result.isError, undefined);
  assert.equal(result.structuredContent.data.complete, true);
  assert.deepEqual(result.structuredContent.data.measurements.map((item) => item.kind), ["statistics"]);
  assert.equal(h.calls.length, 1); assert.equal(h.algorithms.noise, 0); assert.equal(h.algorithms.samples, 0);
});

test("all seven algorithms remain available through the consolidated tool", async () => {
  const h = fixture(), kinds = ["statistics", "noise", "gradient", "neutrality", "stars", "structure_color", "regions"];
  const metrics = kinds.map((kind) => kind === "neutrality" ? { kind, mode: "poststretch" }
    : kind === "regions" ? { kind, regions: [{ name: "outer", rect: [0, 0, 24, 24] }] } : { kind });
  const result = await h.measure({ viewIds: ["A"], metrics });
  assert.equal(result.isError, undefined, JSON.stringify(result.structuredContent));
  assert.deepEqual(result.structuredContent.data.measurements.map((item) => item.kind), kinds);
  assert.ok(result.structuredContent.data.measurements.every((item) => item.ok));
  assert.equal(h.calls.length, 1);
  const image = h.views.get("A").image;
  assert.equal(image.selectedChannel, 1); assert.deepEqual(image.selectedRect, new Rect(2, 2, 5, 5)); assert.equal(image.stack.length, 0);
});

test("multi-view region comparisons run once for the shared grid", async () => {
  const h = fixture();
  const result = await h.measure({ viewIds: ["A", "B"], metrics: [
    { kind: "statistics" }, { kind: "regions", regions: [{ name: "disk", rect: [0, 0, 24, 24] }], targetSamples: 10000 },
  ] });
  const data = result.structuredContent.data;
  assert.equal(data.measurements.length, 3);
  assert.deepEqual(data.sources.map((source) => source.viewUniqueId), ["uid-A", "uid-B"]);
  const compared = data.measurements[2].data;
  assert.equal(compared.regions[0].views.length, 2);
  assert.equal(compared.regions[0].views[0].sampleCount, 576);
  assert.ok(compared.regions[0].views[1].deltaFromFirst.relativeStdDev < 0);
  assert.equal(h.calls.length, 1);
});

test("a failed metric preserves successful results and signals a partial failure", async () => {
  const h = fixture({ failNoise: true });
  const result = await h.measure({ viewIds: ["A"], metrics: [{ kind: "noise" }, { kind: "statistics" }] });
  assert.equal(result.isError, true);
  assert.equal(result.structuredContent.data.complete, false);
  const [noise, statistics] = result.structuredContent.data.measurements;
  assert.equal(noise.ok, false); assert.match(noise.error.message, /MRS unavailable/);
  assert.equal(statistics.ok, true);
  assert.equal(h.views.get("A").image.stack.length, 0);
});

test("invalid metric options fail before any runtime call", async () => {
  for (const metric of [{ kind: "neutrality" }, { kind: "noise", maxStars: 10 }, { kind: "unknown" }]) {
    const h = fixture(); const result = await h.measure({ viewIds: ["A"], metrics: [metric] });
    assert.equal(result.isError, true); assert.equal(h.calls.length, 0);
  }
});
