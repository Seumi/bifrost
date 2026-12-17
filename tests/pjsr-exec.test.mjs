import test from "node:test";
import assert from "node:assert/strict";
import { z } from "zod";
import { execPjsrJson } from "../build/pjsr/exec.js";

function bifrostResult(output) {
  return { request: async () => ({ value: output }) };
}

test("PJSR JSON output passes a caller-supplied runtime schema", async () => {
  const schema = z.object({ width: z.number().int().positive(), height: z.number().int().positive() });
  const result = await execPjsrJson(bifrostResult('{"width":120,"height":80}'), "42", undefined, schema);
  assert.deepEqual(result, { width: 120, height: 80 });
  await assert.rejects(
    execPjsrJson(bifrostResult('{"width":"120","height":80}'), "42", undefined, schema),
    /width|invalid/i,
  );
});

test("PJSR protocol output must be a string, even when JSON.parse would coerce it", async () => {
  await assert.rejects(execPjsrJson(bifrostResult(42), "42"), /result value.*string/i);
  await assert.rejects(execPjsrJson(bifrostResult(undefined), "42"), /result value.*string/i);
});

test("PJSR declared errors and malformed JSON remain errors", async () => {
  await assert.rejects(execPjsrJson(bifrostResult('{"error":"View not found"}'), "42"), /View not found/);
  await assert.rejects(execPjsrJson(bifrostResult("not json"), "42"), /non-JSON/);
});

test("Bifrost script errors surface unchanged without disabling later calls", async () => {
  let attempts = 0;
  const bifrost = {
    async request() {
      attempts++;
      if (attempts === 1) throw new Error("unknown outcome");
      return { value: "42" };
    },
  };
  await assert.rejects(execPjsrJson(bifrost, "42"), /unknown outcome/);
  assert.equal(await execPjsrJson(bifrost, "42"), 42);
});
