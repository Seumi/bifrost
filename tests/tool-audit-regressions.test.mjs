import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createServer } from "../build/server.js";
import { BifrostRequestError } from "../build/bifrost/client.js";
import { jsonErrorContent } from "../build/pjsr/exec.js";
import { exportContainerScript } from "../build/pjsr/export-container.js";
import { guardViewScript } from "../build/pjsr/render.js";

test("empty process target is rejected before the runtime sees a global execution", async (t) => {
  const calls = [];
  const server = createServer({ async request(operation, args) { calls.push({ operation, args }); return { executed: true }; } });
  const client = new Client({ name: "audit-regression", version: "1" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  t.after(async () => { await client.close(); await server.close(); });
  await server.connect(a); await client.connect(b);
  const invalid = await client.callTool({ name: "run_process", arguments: { processId: "PixelMath", viewId: "" } });
  assert.equal(invalid.isError, true);
  assert.equal(calls.length, 0);
  await client.callTool({ name: "run_process", arguments: { processId: "PixelMath" } });
  assert.deepEqual(calls[0].args.target, { kind: "global" });
});

test("MCP errors retain host cause, request ID and execution certainty", () => {
  const error = new BifrostRequestError({ protocol: "bifrost/2", id: "failed-request", outcome: "failed", execution: "finished",
    error: { code: "PARAMETER_ASSIGNMENT_FAILED", message: "Assignment failed", details: { parameter: "layers", message: "Array expected" } } });
  const result = jsonErrorContent(error);
  assert.equal(result.structuredContent.error.requestId, "failed-request");
  assert.equal(result.structuredContent.error.execution, "finished");
  assert.equal(result.structuredContent.error.details.parameter, "layers");
  assert.match(result.content[0].text, /Array expected/);
});

test("container export delegates all parameter serialization to the native XPSM serializer", () => {
  const process = { processId: () => "HistogramTransformation" };
  const calls = [], writes = [];
  const body = '<instance class="ProcessContainer" id="native_id"><instance class="HistogramTransformation"><table id="H" rows="5"><tr><td value="0"/><td value="0.3"/><td value="1"/><td value="0"/><td value="1"/></tr></table></instance></instance>';
  class ProcessContainer {
    add(item) { calls.push(item); }
    toSource(...args) { assert.deepEqual(args, ["XPSM 1.0", "icon_inst", 0, 15]); return body; }
  }
  const context = { View: { viewById: () => ({ isNull: false, fullId: "V", uniqueId: "unique", historyIndex: 3,
    processing: { length: 1, at: () => process } }) }, ProcessContainer, File: { writeTextFile: (...args) => writes.push(args) } };
  const result = JSON.parse(vm.runInNewContext(exportContainerScript("V", "result.xpsm", "icon"), context));
  assert.equal(result.serializer, "host-xpsm");
  assert.equal(calls[0], process);
  assert.ok(writes[0][1].includes(body));
  assert.match(writes[0][1], /instance="native_id"/);
  assert.throws(() => vm.runInNewContext(exportContainerScript("V", "bad.xpsm", "icon", 0, 8), context), /Invalid non-empty/);
  assert.equal(writes.length, 1);
});

test("composite guards reject a reused name or moved history before evaluating the next step", () => {
  const expected = { viewId: "V", viewUniqueId: "original", historyPosition: 3 };
  for (const view of [null, { uniqueId: "replacement", historyIndex: 3 }, { uniqueId: "original", historyIndex: 4 }]) {
    const context = { View: { viewById: () => view } };
    assert.throws(() => vm.runInNewContext(guardViewScript("globalThis.executed=true", expected), context), /SOURCE_CHANGED/);
    assert.equal(context.executed, undefined);
  }
});
