import test from "node:test";
import assert from "node:assert/strict";
import {
  checkProcessCall,
  deadParamsFor,
  factsForProcess,
  formatWarnings,
} from "../build/facts/guard.js";
import { FACTS } from "../build/facts/facts.js";

const call = (processId, settings = {}, viewId = "img") => ({ processId, viewId, settings });

test("every critical fact provides an alternative and verification record", () => {
  for (const fact of FACTS) {
    if (fact.severity === "critical") assert.ok(fact.fix, `${fact.id} has no alternative`);
    assert.ok(fact.verified.piVersion && fact.verified.date, `${fact.id} has no verification record`);
    assert.ok(fact.processes.length > 0, `${fact.id} applies to no process`);
  }
});

test("fact ids are unique", () => {
  const ids = FACTS.map((fact) => fact.id);
  assert.equal(new Set(ids).size, ids.length);
});

test("critical defects are surfaced as advisory facts", () => {
  const { critical } = checkProcessCall(call("SpectrophotometricColorCalibration", { narrowbandMode: true }));
  assert.equal(critical.length, 1);
  assert.equal(critical[0].fact.id, "spcc-narrowband-deadlock");
  const text = formatWarnings(critical);
  assert.match(text, /advisory/i);
  assert.match(text, /filters\.xspd/);
});

test("broadband SPCC has no matching notice", () => {
  const { critical, warnings } = checkProcessCall(call("SpectrophotometricColorCalibration", { narrowbandMode: false }));
  assert.equal(critical.length + warnings.length, 0);
});

test("dead aliases are reported whatever their value", () => {
  for (const value of [0.1, 0.9, true, null]) {
    const { critical } = checkProcessCall(call("NoiseXTerminator", { denoise: value }));
    assert.equal(critical.length, 1);
    assert.deepEqual(critical[0].params, ["denoise"]);
  }
});

test("live parameters are not marked as dead aliases", () => {
  const result = checkProcessCall(call("NoiseXTerminator", {
    denoise_intensity_low_freq: 0.5,
    denoise_intensity_high_freq: 0.3,
  }));
  assert.equal(result.critical.length + result.warnings.length, 0);
});

test("matching is case insensitive and covers short process names", () => {
  assert.equal(checkProcessCall(call("blurxterminator", { auto_nonstellar_psf: 3 })).critical.length, 1);
  assert.equal(checkProcessCall(call("BXT", { nonstellar_psf_diameter: 3 })).critical.length, 1);
});

test("PixelMath SameAsTarget notice only matches global execution", () => {
  const settings = { createNewImage: true, newImageColorSpace: 0 };
  assert.equal(checkProcessCall({ processId: "PixelMath", settings }).critical.length, 1);
  assert.equal(checkProcessCall(call("PixelMath", settings, "someView")).critical.length, 0);
});

test("MGC database notice distinguishes configured calls", () => {
  assert.equal(checkProcessCall(call("MultiscaleGradientCorrection", { useMARSDatabase: true })).critical.length, 1);
  const configured = call("MultiscaleGradientCorrection", {
    useMARSDatabase: true,
    marsDatabaseFiles: [[true, "C:/db.xmars"]],
  });
  assert.equal(checkProcessCall(configured).critical.length, 0);
});

test("HDRMT type notice distinguishes boolean from number", () => {
  assert.equal(checkProcessCall(call("HDRMultiscaleTransform", { invertedIterations: 3 })).critical.length, 1);
  assert.equal(checkProcessCall(call("HDRMultiscaleTransform", { invertedIterations: true })).critical.length, 0);
});

test("SCNR legal channel warning remains lower severity", () => {
  const { critical, warnings } = checkProcessCall(call("SCNR", { colorToRemove: 0 }));
  assert.equal(critical.length, 0);
  assert.equal(warnings.length, 1);
  assert.equal(warnings[0].fact.id, "scnr-colortoremove-is-red");
});

test("unknown processes remain unrestricted", () => {
  const { critical, warnings } = checkProcessCall(call("Crop", { anything: 1 }));
  assert.equal(critical.length + warnings.length, 0);
});

test("dead parameter lookup and notes stay available for introspection", () => {
  const dead = deadParamsFor("StarXTerminator");
  assert.ok(dead.has("starmask"));
  assert.ok(dead.has("linear"));
  assert.equal(dead.get("starmask").id, "sxt-nonexistent-params");
  assert.ok(factsForProcess("BlurXTerminator", "note").length > 0);
});

