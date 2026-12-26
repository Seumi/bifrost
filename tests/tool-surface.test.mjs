import test from "node:test";
import assert from "node:assert/strict";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createServer } from "../build/server.js";
import { OPTIONAL_TOOLS, resolveServerOptions } from "../build/configuration.js";

async function connect(t, runtime, options) {
  const server = createServer(runtime, options), client = new Client({ name: "surface-test", version: "1" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  t.after(async () => { await client.close(); await server.close(); });
  await server.connect(a); await client.connect(b); return client;
}

test("optional tools are individually selectable and default to absent", async (t) => {
  for (const names of [[], ...OPTIONAL_TOOLS.map((name) => [name]), [...OPTIONAL_TOOLS]]) {
    const client = await connect(t, {}, { optionalTools: names });
    const { tools } = await client.listTools(), actual = tools.map((tool) => tool.name);
    assert.equal(actual.length, 21 + names.length);
    for (const name of OPTIONAL_TOOLS) assert.equal(actual.includes(name), names.includes(name));
    assert.equal(actual.includes("use_instance"), false);
  }
});

test("optional-tool environment accepts explicit selections and rejects unknown names", () => {
  assert.deepEqual(resolveServerOptions({}).optionalTools, []);
  assert.deepEqual(resolveServerOptions({ BIFROST_MCP_OPTIONAL_TOOLS: " render_critic_pack,export_container " }).optionalTools,
    ["render_critic_pack", "export_container"]);
  assert.deepEqual(resolveServerOptions({ SOTHIS_MCP_OPTIONAL_TOOLS: "all" }).optionalTools, [...OPTIONAL_TOOLS]);
  assert.throws(() => resolveServerOptions({ BIFROST_MCP_OPTIONAL_TOOLS: "use_instance" }), /Unknown optional/);
  assert.throws(() => createServer({}, { optionalTools: ["unknown"] }), /Unknown optional/);
});

test("all MCP tool schemas avoid tuple prefixItems/array-items so strict clients never drop parameters", async (t) => {
  const client = await connect(t, {}, { optionalTools: [...OPTIONAL_TOOLS], studio: true });
  const { tools } = await client.listTools();
  assert.equal(tools.length, 24 + OPTIONAL_TOOLS.length);
  function inspectSchema(node, path) {
    if (!node || typeof node !== "object") return;
    assert.equal("prefixItems" in node, false, `${path} must not emit JSON Schema prefixItems (breaks Gemini/Antigravity MCP)`);
    if ("items" in node) {
      assert.equal(Array.isArray(node.items), false, `${path}.items must not be a tuple array (breaks Gemini/Antigravity MCP)`);
    }
    for (const [k, v] of Object.entries(node)) {
      if (Array.isArray(v)) v.forEach((child, idx) => inspectSchema(child, `${path}.${k}[${idx}]`));
      else inspectSchema(v, `${path}.${k}`);
    }
  }
  for (const tool of tools) {
    assert.ok(tool.inputSchema && tool.inputSchema.type === "object", `${tool.name} must have object inputSchema`);
    inspectSchema(tool.inputSchema, tool.name);
  }
  // Specifically verify tools with array/rect/matrix schemas expose rich properties
  for (const name of ["render_view", "measure_image", "render_critic_pack", "manage_windows", "manage_previews", "save_image", "discover_assets", "inspect_subframes"]) {
    const tDef = tools.find((x) => x.name === name);
    assert.ok(tDef && Object.keys(tDef.inputSchema.properties).length >= 3, `${name} must expose full inputSchema properties`);
  }
});

test("get_process_parameters surfaces reflected constructor constants", async (t) => {
  const client = await connect(t, {
    async request(operation, args) {
      if (operation === "native.process.metadata") {
        const err = new Error("UNKNOWN_OPERATION: not supported on older module");
        err.code = "UNKNOWN_OPERATION";
        throw err;
      }
      assert.equal(operation, "process.describe");
      return {
        processId: args.processId,
        parameters: [{ name: "newImageColorSpace", value: 0, serializable: true }],
        constants: { SameAsTarget: 0, RGB: 1, Gray: 2, f32: 4 },
      };
    },
  });
  const res = await client.callTool({ name: "get_process_parameters", arguments: { processId: "PixelMath" } });
  assert.equal(res.isError, undefined);
  assert.deepEqual(res.structuredContent.data.constants, { SameAsTarget: 0, RGB: 1, Gray: 2, f32: 4 });
  assert.match(res.content[0].text, /Constants.*RGB=1/);
});

test("process inspection validates supplied settings and never executes a process", async (t) => {
  const calls = [], client = await connect(t, { async request(operation, args) {
    calls.push({ operation, args });
    if (operation === "native.process.metadata") {
      return { processId: args.processId, parameters: [{ id: "amount", type: "real", defaultValue: 0.5, min: 0, max: 1 }] };
    }
    return { processId: args.processId, parameters: [{ name: "amount", value: 0.5, serializable: true }],
      ...(operation === "process.validate" ? { assignmentValid: true, hostValid: true, processExecuted: false } : {}) };
  } });
  await client.callTool({ name: "get_process_parameters", arguments: { processId: "FutureProcess" } });
  const validated = await client.callTool({ name: "get_process_parameters", arguments: { processId: "FutureProcess", settings: { amount: 0.5 } } });
  assert.deepEqual(calls.map((call) => call.operation), ["process.describe", "native.process.metadata", "process.validate"]);
  assert.deepEqual(calls[2].args.parameters, { amount: 0.5 });
  assert.equal(validated.structuredContent.data.hostValid, true);
  assert.equal(validated.structuredContent.data.processExecuted, false);
});

test("history query returns a bookmark and navigation supports both explicit target kinds", async (t) => {
  const calls = [], state = { viewId: "V", viewUniqueId: "uid", position: 3, canUndo: true, canRedo: false };
  const checkpoint = { kind: "history-position", sessionId: "a".repeat(32), viewId: "V", viewUniqueId: "uid", position: 3 };
  const client = await connect(t, { async request(operation, args) {
    calls.push({ operation, args });
    if (operation === "history.checkpoint") return { checkpoint, pixelSnapshot: false, branchVerified: false };
    return { ...state, entries: [{ processId: "PixelMath", source: 'P.expression="$T+24*Ha";' }] };
  } });
  const result = await client.callTool({ name: "get_history", arguments: { viewId: "V" } });
  assert.deepEqual(result.structuredContent.data.checkpoint, checkpoint);
  assert.equal(result.structuredContent.data.pixelSnapshot, false);
  assert.match(result.structuredContent.data.entries[0].source, /24\*Ha/);
  await client.callTool({ name: "seek_history", arguments: { target: { kind: "position", viewId: "V", position: 2 } } });
  await client.callTool({ name: "seek_history", arguments: { target: { kind: "checkpoint", checkpoint } } });
  assert.deepEqual(calls.map((call) => call.operation), ["history.list", "history.checkpoint", "history.seek", "history.restore"]);
  const invalid = await client.callTool({ name: "seek_history", arguments: { target: { kind: "position", viewId: "V", position: 2, checkpoint } } });
  assert.equal(invalid.isError, true); assert.equal(calls.length, 4);
});

test("history moving during a query cannot produce a misleading bookmark", async (t) => {
  const client = await connect(t, { async request(operation) {
    if (operation === "history.checkpoint") return { checkpoint: { kind: "history-position", sessionId: "a".repeat(32), viewId: "V", viewUniqueId: "uid", position: 4 }, pixelSnapshot: false, branchVerified: false };
    return { viewId: "V", viewUniqueId: "uid", position: 3, canUndo: true, canRedo: false };
  } });
  const result = await client.callTool({ name: "get_history", arguments: { viewId: "V", includeEntries: false } });
  assert.equal(result.isError, true); assert.match(result.content[0].text, /SOURCE_CHANGED/);
});

test("per-call targets are isolated and discovery does not bind or publish", async (t) => {
  const bindings = [], requests = [];
  const client = await connect(t, {
    async bind(instanceId) {
      const target = instanceId ?? 1; bindings.push(target);
      return { async request(operation, args) { requests.push({ target, operation, args }); return { value: target }; } };
    },
    async discoverInstances() { return []; }, getEndpoint() { return "/fixture/default.sock"; }, getInstanceId() { return 1; },
  }, { optionalTools: ["list_instances"] });
  await client.callTool({ name: "list_instances", arguments: {} });
  assert.deepEqual(bindings, []);
  const results = await Promise.all([2, 3, undefined].map((instanceId) => client.callTool({ name: "run_script", arguments: { code: "42", ...(instanceId === undefined ? {} : { instanceId }) } })));
  assert.deepEqual(results.map((result) => result.structuredContent.data.value), [2, 3, 1]);
  assert.deepEqual(requests.map((request) => request.target), [2, 3, 1]);
  assert.ok(requests.every((request) => !Object.hasOwn(request.args, "instanceId")));
});
