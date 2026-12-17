import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { compileScripts } from "../../tooling/bifrost/bundle.mjs";

const compiled = await compileScripts();
const SESSION = "0123456789abcdef0123456789abcdef";

function host(options = {}) {
  const files = new Map();
  const calls = [];
  const context = vm.createContext({
    File: {
      writeTextFile(path, text) {
        calls.push(["write", path]);
        if (options.writeFailure) throw new Error("write refused");
        files.set(path, text);
      },
      move(source, target) {
        calls.push(["move", source, target]);
        if (options.moveFailure) throw new Error("move refused");
        if (!files.has(source)) throw new Error("source missing");
        if (files.has(target)) throw new Error("target already exists");
        files.set(target, files.get(source));
        files.delete(source);
      }
    },
    View: { viewById(id) { calls.push(["view", id]); return id === "missing" ? null : { isNull: false, id }; } },
    console: { log(value) { calls.push(["console", value]); } }
  });
  vm.runInContext(compiled.source, context);
  function dispatch(operation, args = {}, overrides = {}, contextId = "request-1") {
    const id = overrides.id ?? contextId;
    const target = `/receipts/${id}.json`;
    context.requestText = JSON.stringify({ protocol: "bifrost/2", id, operation, sessionId: SESSION, arguments: args, ...overrides });
    context.contextText = JSON.stringify({ id: contextId, receiptPath: target, runtime: { version: "0.1.0.1", buildId: "fixture", instanceId: 1, pid: 42, sessionId: SESSION } });
    vm.runInContext("BifrostScripts.dispatch(requestText, JSON.parse(contextText))", context);
    return JSON.parse(files.get(target));
  }
  return { context, files, calls, dispatch };
}

function defineProcess(h, source = "") {
  vm.runInContext(`class FutureProcess {
    constructor() { this.amount = 1; this.table = [[1,2]]; }
    executeOn(view) { globalThis.executedView = view.id; globalThis.executedAmount = this.amount; return true; }
    executeGlobal() { globalThis.executedGlobal = true; globalThis.executedAmount = this.amount; return true; }
  }\n${source}`, h.context);
}

test("describe lists only real operations and machine-readable argument schemas", () => {
  const h = host();
  const response = h.dispatch("runtime.describe");
  assert.equal(response.outcome, "succeeded");
  assert.equal(response.data.runtime.instanceId, 1);
  assert.deepEqual(response.data.operations.map((operation) => operation.name).sort(), compiled.operationNames);
  for (const operation of response.data.operations) assert.equal(operation.arguments.type, "object");
  assert.deepEqual(response.data.operations.find((operation) => operation.name === "process.execute").arguments.required, ["processId", "target"]);
});

for (const [name, operation, args, overrides, code] of [
  ["protocol mismatch", "script.evaluate", { code: "globalThis.sideEffect = true" }, { protocol: "other/1" }, "PROTOCOL_MISMATCH"],
  ["unknown operation", "not.registered", {}, {}, "UNKNOWN_OPERATION"],
  ["session missing", "script.evaluate", { code: "globalThis.sideEffect=true" }, { sessionId: undefined }, "SESSION_REQUIRED"],
  ["session mismatch", "script.evaluate", { code: "globalThis.sideEffect=true" }, { sessionId: "f".repeat(32) }, "SESSION_MISMATCH"],
  ["id mismatch", "script.evaluate", { code: "globalThis.sideEffect = true" }, { id: "another-id" }, "ID_MISMATCH"],
  ["invalid arguments", "script.evaluate", { code: 42 }, {}, "INVALID_ARGUMENTS"],
  ["unexpected envelope field", "script.evaluate", { code: "globalThis.sideEffect = true" }, { unsupported: true }, "INVALID_ARGUMENTS"],
  ["missing explicit target", "process.execute", { processId: "FutureProcess" }, {}, "INVALID_ARGUMENTS"],
  ["unsafe constructor expression", "process.describe", { processId: "FutureProcess(); sideEffect=true" }, {}, "INVALID_PROCESS_ID"]
]) {
  test(`${name} does not enter execution`, () => {
    const h = host();
    defineProcess(h);
    const response = h.dispatch(operation, args, overrides);
    assert.equal(response.outcome, "failed");
    assert.equal(response.execution, "not_started");
    assert.equal(response.error.code, code);
    assert.equal(h.context.sideEffect, undefined);
    assert.equal(h.context.executedGlobal, undefined);
  });
}

test("runtime discovery can bootstrap without a session token", () => {
  const response = host().dispatch("runtime.describe", {}, { sessionId: undefined });
  assert.equal(response.outcome, "succeeded");
  assert.equal(response.data.runtime.sessionId, SESSION);
});

test("a stale session does not block later correctly bound requests", () => {
  const h = host();
  const first = h.dispatch("script.evaluate", { code: "globalThis.effect=true" }, { sessionId: "f".repeat(32) });
  assert.equal(first.error.code, "SESSION_MISMATCH");
  assert.equal(h.context.effect, undefined);
  const second = h.dispatch("script.evaluate", { code: "globalThis.effect=true;42" }, {}, "request-2");
  assert.equal(second.outcome, "succeeded");
  assert.equal(h.context.effect, true);
});

test("arbitrary script returns final expression, not console output", () => {
  const h = host();
  const response = h.dispatch("script.evaluate", { code: "console.log('diagnostic'); const result=6*7; result" });
  assert.equal(response.data.value, 42);
  assert.equal(response.execution, "finished");
  assert.ok(h.calls.some(([kind]) => kind === "console"));
});

test("script with no completion value succeeds with explicit undefined representation", () => {
  const response = host().dispatch("script.evaluate", { code: "void 0" });
  assert.deepEqual(response.data, { value: null, kind: "undefined" });
});

test("script exceptions retain finished execution certainty and partial effect", () => {
  const h = host();
  const response = h.dispatch("script.evaluate", { code: "globalThis.partialEffect=true; throw new Error('stopped')" });
  assert.equal(response.error.code, "SCRIPT_EVALUATION_FAILED");
  assert.equal(response.execution, "finished");
  assert.equal(h.context.partialEffect, true);
});

test("unformattable thrown values cannot falsify non-execution", () => {
  const response = host().dispatch("script.evaluate", { code: "throw {toString(){throw new Error('format failed')}}" });
  assert.equal(response.error.code, "SCRIPT_EVALUATION_FAILED");
  assert.equal(response.execution, "finished");
});

for (const code of ["1n", "Infinity", "const circular={}; circular.self=circular; circular", "()=>42"]) {
  test(`non-JSON script value is a serialization failure after execution: ${code}`, () => {
    const response = host().dispatch("script.evaluate", { code });
    assert.equal(response.error.code, "JSON_SERIALIZATION_FAILED");
    assert.equal(response.execution, "finished");
  });
}

test("JSON data keys are not confused with process parameter assignment", () => {
  const response = host().dispatch("script.evaluate", { code: "JSON.parse('{\"__proto__\":{\"data\":true},\"constructor\":\"data\"}')" });
  assert.equal(response.outcome, "succeeded");
  assert.equal(response.data.value.constructor, "data");
  assert.equal(response.data.value.__proto__.data, true);
  assert.equal(Object.prototype.data, undefined);
});

test("process reflection accepts class prototypes and global lexical constructors", () => {
  const h = host();
  defineProcess(h);
  assert.equal(h.context.FutureProcess, undefined);
  const response = h.dispatch("process.describe", { processId: "FutureProcess" });
  assert.equal(response.outcome, "succeeded");
  assert.ok(response.data.parameters.some((parameter) => parameter.name === "amount" && parameter.value === 1));
});

test("generic process execution accepts a new process without pre-registration", () => {
  const h = host();
  defineProcess(h);
  const response = h.dispatch("process.execute", { processId: "FutureProcess", parameters: { amount: 7 }, target: { kind: "view", viewId: "image-1" } });
  assert.equal(response.outcome, "succeeded");
  assert.equal(h.context.executedView, "image-1");
  assert.equal(h.context.executedAmount, 7);
});

test("explicit qualified preview IDs resolve to the requested view", () => {
  const h = host();
  defineProcess(h);
  const viewId = "image-1->preview-1";
  const response = h.dispatch("process.execute", { processId: "FutureProcess", target: { kind: "view", viewId } });
  assert.equal(response.outcome, "succeeded");
  assert.equal(h.context.executedView, viewId);
});

test("process identifiers are not restricted by JavaScript object property names", () => {
  const h = host();
  vm.runInContext("class constructor { executeGlobal(){ return true; } }", h.context);
  const response = h.dispatch("process.execute", { processId: "constructor", target: { kind: "global" } });
  assert.equal(response.outcome, "succeeded");
});

test("global execution is explicit and does not resolve the active image", () => {
  const h = host();
  defineProcess(h);
  const response = h.dispatch("process.execute", { processId: "FutureProcess", target: { kind: "global" } });
  assert.equal(response.outcome, "succeeded");
  assert.equal(h.context.executedGlobal, true);
  assert.ok(!h.calls.some(([kind]) => kind === "view"));
});

test("missing view does not silently execute on another image", () => {
  const h = host();
  defineProcess(h);
  const response = h.dispatch("process.execute", { processId: "FutureProcess", target: { kind: "view", viewId: "missing" } });
  assert.equal(response.error.code, "VIEW_NOT_FOUND");
  assert.equal(h.context.executedView, undefined);
});

for (const returned of ["false", "undefined"]) {
  test(`process result ${returned} cannot be reported as success`, () => {
    const h = host();
    defineProcess(h, `FutureProcess.prototype.executeGlobal=function(){return ${returned}}`);
    const response = h.dispatch("process.execute", { processId: "FutureProcess", target: { kind: "global" } });
    assert.equal(response.error.code, "PROCESS_EXECUTION_FAILED");
    assert.equal(response.execution, "finished");
  });
}

test("unknown parameters and execution methods are not silently assigned", () => {
  const h = host();
  defineProcess(h);
  const response = h.dispatch("process.execute", { processId: "FutureProcess", parameters: { executeGlobal: "replacement" }, target: { kind: "global" } });
  assert.equal(response.error.code, "UNKNOWN_PROCESS_PARAMETER");
  assert.equal(h.context.executedGlobal, undefined);
});

test("unsafe parameter names fail validation before construction/execution", () => {
  const h = host();
  defineProcess(h);
  const response = h.dispatch("process.execute", { processId: "FutureProcess", parameters: JSON.parse('{"__proto__":{"polluted":true}}'), target: { kind: "global" } });
  assert.equal(response.error.code, "FORBIDDEN_KEY");
  assert.equal(response.execution, "not_started");
  assert.equal(h.context.executedGlobal, undefined);
});

for (const phase of ["write", "move"]) {
  test(`receipt ${phase} failure is not hidden as success`, () => {
    const h = host({ [phase + "Failure"]: true });
    assert.throws(() => h.dispatch("script.evaluate", { code: "globalThis.effect=true; 42" }), /refused/);
    assert.equal(h.context.effect, true);
    assert.equal(h.files.has("/receipts/request-1.json"), false);
  });
}

test("response validation rejects malformed, mismatched and contradictory terminal receipts", () => {
  const h = host();
  const valid = { protocol: "bifrost/2", id: "request-1", outcome: "succeeded", execution: "finished", data: 42 };
  const check = (value) => h.context.BifrostScripts.isResponse(typeof value === "string" ? value : JSON.stringify(value), "request-1");
  assert.equal(check(valid), true);
  assert.equal(check("partial-json"), false);
  assert.equal(check({ ...valid, id: "other" }), false);
  assert.equal(check({ ...valid, execution: "not_started" }), false);
  assert.equal(check({ ...valid, error: { code: "E", message: "invalid" } }), false);
  assert.equal(check({ protocol: "bifrost/2", id: "request-1", outcome: "unknown", execution: "started", error: { code: "UNKNOWN_OUTCOME", message: "uncertain" } }), true);
  assert.equal(check({ protocol: "bifrost/2", id: "request-1", outcome: "unknown", execution: "finished", error: { code: "UNKNOWN_OUTCOME", message: "invalid" } }), false);
});

test("all 8 native C++ operations are advertised and validate arguments before host dispatch", () => {
  const h = host();
  for (const op of [
    "native.process.catalog", "native.process.metadata",
    "native.image.psf", "native.image.histogram", "native.image.wcs",
    "native.image.render", "native.image.gradient", "native.image.neutrality",
  ]) {
    assert.ok(compiled.operationNames.includes(op), `${op} must be registered`);
  }

  const runJson = (id, operation, args) => {
    h.context.requestText = JSON.stringify({ type: "request", protocol: "bifrost/2", id, operation, sessionId: SESSION, arguments: args });
    h.context.contextText = JSON.stringify({ id, runtime: { version: "0.2.0.2", buildId: "fixture", instanceId: 1, pid: 42, sessionId: SESSION } });
    return JSON.parse(vm.runInContext("BifrostScripts.dispatchJson(requestText, JSON.parse(contextText))", h.context));
  };

  const badHist = runJson("nat-1", "native.image.histogram", { viewId: "Master", rect: [10, 20] });
  assert.equal(badHist.outcome, "failed");
  assert.equal(badHist.execution, "not_started");
  assert.equal(badHist.error.code, "INVALID_ARGUMENTS");

  const badRender = runJson("nat-2", "native.image.render", { viewId: "Master" });
  assert.equal(badRender.outcome, "failed");
  assert.equal(badRender.execution, "not_started");
  assert.equal(badRender.error.code, "INVALID_ARGUMENTS");

  const badNeut = runJson("nat-3", "native.image.neutrality", { viewId: "Master", mode: "bogus" });
  assert.equal(badNeut.outcome, "failed");
  assert.equal(badNeut.execution, "not_started");
  assert.equal(badNeut.error.code, "INVALID_ARGUMENTS");

  // Valid native op invoked via JS fallback cleanly reports NATIVE_HOST_REQUIRED
  const validGrad = runJson("nat-4", "native.image.gradient", { viewId: "Master", gridSize: 5 });
  assert.equal(validGrad.outcome, "failed");
  assert.equal(validGrad.error.code, "NATIVE_HOST_REQUIRED");
});

test("process pre-execution rejections report execution:not_started and refuse host utility globals", () => {
  const h = host();
  defineProcess(h);
  vm.runInContext("class ImageWindow { constructor() { globalThis.windowCreated = true; } }", h.context);
  const blocked = h.dispatch("process.execute", { processId: "ImageWindow", target: { kind: "global" } });
  assert.equal(blocked.error.code, "INVALID_PROCESS_INSTANCE");
  assert.equal(blocked.execution, "not_started");
  assert.equal(h.context.windowCreated, undefined);

  const missingView = h.dispatch("process.execute", { processId: "FutureProcess", target: { kind: "view", viewId: "missing" } }, {}, "request-2");
  assert.equal(missingView.error.code, "VIEW_NOT_FOUND");
  assert.equal(missingView.execution, "not_started");
});

test("dispatchJson returns response JSON in memory without any File writes", () => {
  const h = host({ writeFailure: true, moveFailure: true });
  h.context.requestText = JSON.stringify({
    type: "request", protocol: "bifrost/2", id: "mem-1", sessionId: SESSION,
    operation: "script.evaluate", arguments: { code: "6 * 7" },
  });
  h.context.contextText = JSON.stringify({
    id: "mem-1", runtime: { version: "0.2.0.1", buildId: "fixture", instanceId: 1, pid: 42, sessionId: SESSION },
  });
  const text = vm.runInContext("BifrostScripts.dispatchJson(requestText, JSON.parse(contextText))", h.context);
  const parsed = JSON.parse(text);
  assert.equal(parsed.protocol, "bifrost/2");
  assert.equal(parsed.outcome, "succeeded");
  assert.equal(parsed.data.value, 42);
  assert.equal(h.files.size, 0);
});
