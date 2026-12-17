import test from "node:test";
import assert from "node:assert/strict";
import {
  BifrostClient,
  BifrostRequestError,
  BifrostTransportError,
} from "../build/bifrost/client.js";
import { startMockIpcServer } from "./helpers/mock-ipc-server.mjs";

const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

async function fixture(t, options = {}) {
  const mock = await startMockIpcServer(t, options.server);
  const client = new BifrostClient({
    homeDir: mock.homeDir,
    endpoint: mock.endpoint,
    defaultTimeoutMs: 500,
    connectTimeoutMs: 500,
    ...(options.client ?? {}),
  });
  t.after(() => client.close());
  return { mock, client };
}

test("client sends a session-bound request over IPC and consumes its correlated response", async (t) => {
  const fx = await fixture(t);
  const pending = fx.client.request("script.evaluate", { code: "6*7" });
  const entry = await fx.mock.nextFrame();
  assert.equal(entry.frame.type, "request");
  assert.equal(entry.frame.protocol, "bifrost/2");
  assert.equal(entry.frame.sessionId, fx.mock.runtime.sessionId);
  assert.equal(entry.frame.operation, "script.evaluate");
  assert.deepEqual(entry.frame.arguments, { code: "6*7" });
  fx.mock.respond(entry, { data: { value: 42 } });
  assert.deepEqual(await pending, { value: 42 });
});

test("not-started and unknown responses retain execution certainty", async (t) => {
  const fx = await fixture(t);
  const first = fx.client.request("missing", {});
  const e1 = await fx.mock.nextFrame();
  fx.mock.respond(e1, {
    outcome: "failed", execution: "not_started", data: undefined,
    error: { code: "UNKNOWN_OPERATION", message: "No such operation" },
  });
  await assert.rejects(first, (error) => {
    assert.ok(error instanceof BifrostRequestError);
    assert.equal(error.execution, "not_started");
    assert.match(error.message, /did not start/i);
    return true;
  });

  const second = fx.client.request("script.evaluate", { code: "42" });
  const e2 = await fx.mock.nextFrame();
  fx.mock.respond(e2, {
    outcome: "unknown", execution: "started", data: undefined,
    error: { code: "UNKNOWN_OUTCOME", message: "executor failed" },
  });
  await assert.rejects(second, (error) => {
    assert.equal(error.outcome, "unknown");
    assert.match(error.message, /do not retry automatically/i);
    return true;
  });
});

test("unavailable endpoint refuses publication cleanly", async (t) => {
  const client = new BifrostClient({
    endpoint: "/tmp/bf-definitely-absent-endpoint.sock",
    connectTimeoutMs: 200,
  });
  t.after(() => client.close());
  await assert.rejects(client.request("runtime.describe", {}), (error) => {
    assert.ok(error instanceof BifrostTransportError);
    assert.equal(error.code, "RUNTIME_UNAVAILABLE");
    assert.equal(error.published, false);
    return true;
  });
});

test("older runtime version is rejected before sending any request", async (t) => {
  const fx = await fixture(t, { server: { runtime: { version: "0.1.0.24" } } });
  await assert.rejects(fx.client.request("process.execute", {}), { code: "RUNTIME_UPGRADE_REQUIRED" });
  assert.equal(fx.mock.requests.length, 0);
});

test("failed instance validation leaves the original route untouched", async (t) => {
  const first = await fixture(t);
  await startMockIpcServer(t, {
    homeDir: first.mock.homeDir,
    instanceId: 2,
    runtime: { instanceId: 2, state: "stopping" },
  });
  await assert.rejects(first.client.selectInstance(2), { code: "RUNTIME_STOPPING" });
  assert.equal(first.client.getEndpoint(), first.mock.endpoint);
  assert.equal(first.client.getInstanceId(), 1);
});

test("bound composites retain target and reject a restarted session", async (t) => {
  const first = await fixture(t);
  const second = await fixture(t);
  const bound = await first.client.bind();
  first.client.setEndpoint(second.mock.endpoint);

  const pending = bound.request("script.evaluate", { code: "42" });
  const e1 = await first.mock.nextFrame();
  assert.equal(second.mock.requests.length, 0);
  first.mock.respond(e1, { data: { value: 42 } });
  assert.deepEqual(await pending, { value: 42 });

  // Simulate restart with a new sessionId on the same endpoint.
  await first.mock.close();
  await startMockIpcServer(t, {
    homeDir: first.mock.homeDir,
    endpoint: first.mock.endpoint,
    runtime: { sessionId: "b".repeat(32) },
  });
  await assert.rejects(bound.request("script.evaluate", { code: "43" }), { code: "SESSION_CHANGED" });
});

test("explicit instance bindings route independently without changing the default", async (t) => {
  const first = await fixture(t);
  const second = await startMockIpcServer(t, {
    homeDir: first.mock.homeDir,
    instanceId: 2,
    runtime: { instanceId: 2, sessionId: "c".repeat(32) },
  });
  const explicit = await first.client.bind(2);
  const usual = await first.client.bind();

  const a = explicit.request("script.evaluate", { code: "2" });
  const b = usual.request("script.evaluate", { code: "1" });
  const ea = await second.nextFrame();
  const eb = await first.mock.nextFrame();
  assert.equal(ea.frame.sessionId, "c".repeat(32));
  assert.equal(eb.frame.sessionId, first.mock.runtime.sessionId);
  second.respond(ea, { data: { value: 2 } });
  first.mock.respond(eb, { data: { value: 1 } });
  assert.deepEqual(await Promise.all([a, b]), [{ value: 2 }, { value: 1 }]);
  assert.equal(first.client.getEndpoint(), first.mock.endpoint);
  assert.equal(first.client.getInstanceId(), 1);
});

test("timeout after publication is unknown and never republishes", async (t) => {
  const fx = await fixture(t, { client: { defaultTimeoutMs: 40 } });
  const pending = fx.client.request("script.evaluate", { code: "effect=true" });
  await fx.mock.nextFrame();
  await assert.rejects(pending, (error) => {
    assert.equal(error.code, "REQUEST_TIMEOUT");
    assert.equal(error.published, true);
    assert.match(error.message, /do not retry automatically/i);
    return true;
  });
  assert.equal(fx.mock.requests.length, 1);
});

test("malformed response envelope fails with MALFORMED_RESULT", async (t) => {
  const fx = await fixture(t);
  const pending = fx.client.request("script.evaluate", { code: "42" });
  const entry = await fx.mock.nextFrame();
  // Send a corrupt envelope for the matching request id (succeeded without data, with error).
  entry.socket.write(`${JSON.stringify({
    type: "response", protocol: "bifrost/2", id: entry.frame.id, outcome: "succeeded", execution: "finished",
    error: { code: "BAD", message: "contradictory" },
  })}\n`);
  await assert.rejects(pending, (error) => {
    assert.equal(error.code, "MALFORMED_RESULT");
    assert.equal(error.published, true);
    return true;
  });
});

test("one client preserves invocation order for one instance", async (t) => {
  const fx = await fixture(t);
  const first = fx.client.request("first", {});
  const second = fx.client.request("second", {});
  const e1 = await fx.mock.nextFrame();
  assert.equal(e1.frame.operation, "first");
  await sleep(25);
  assert.equal(fx.mock.requests.length, 1);
  fx.mock.respond(e1, { data: { sequence: 1 } });
  assert.deepEqual(await first, { sequence: 1 });
  const e2 = await fx.mock.nextFrame();
  assert.equal(e2.frame.operation, "second");
  fx.mock.respond(e2, { data: { sequence: 2 } });
  assert.deepEqual(await second, { sequence: 2 });
});

test("an expired queued call is never sent later", async (t) => {
  const fx = await fixture(t);
  const first = fx.client.request("first", {}, { timeoutMs: 400 });
  const e1 = await fx.mock.nextFrame();
  await assert.rejects(fx.client.request("expired", {}, { timeoutMs: 25 }), /not published/i);
  fx.mock.respond(e1, { data: { ok: true } });
  await first;
  await sleep(30);
  assert.equal(fx.mock.requests.length, 1);
});

test("retargeting after invocation cannot move an in-flight request", async (t) => {
  const first = await fixture(t);
  const second = await fixture(t);
  const pending = first.client.request("script.evaluate", { code: "42" });
  first.client.setEndpoint(second.mock.endpoint);
  const e1 = await first.mock.nextFrame();
  assert.equal(second.mock.requests.length, 0);
  first.mock.respond(e1, { data: { value: 42 } });
  assert.deepEqual(await pending, { value: 42 });
});

test("in-flight request fails immediately with RUNTIME_STOPPED on kernel socket EOF", async (t) => {
  const fx = await fixture(t, { client: { defaultTimeoutMs: 5000 } });
  const pending = fx.client.request("script.evaluate", { code: "42" });
  await fx.mock.nextFrame();
  const t0 = Date.now();
  await fx.mock.close();
  await assert.rejects(pending, (error) => {
    assert.ok(error instanceof BifrostTransportError);
    assert.equal(error.code, "RUNTIME_STOPPED");
    assert.equal(error.published, true);
    return true;
  });
  assert.ok(Date.now() - t0 < 500, "EOF disconnect should fail fast");
});
