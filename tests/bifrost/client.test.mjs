import test from "node:test";
import assert from "node:assert/strict";
import { createProbeClient } from "../../tooling/bifrost/client.mjs";
import { startMockIpcServer } from "../helpers/mock-ipc-server.mjs";

test("probe connects over IPC, validates hello session, and correlates result", async (t) => {
  const mock = await startMockIpcServer(t);
  const client = await createProbeClient(mock.descriptorPath, { timeoutMs: 1000 });
  const pending = client.request("script.evaluate", { code: "6*7" });
  const entry = await mock.nextFrame();
  assert.equal(entry.frame.sessionId, mock.runtime.sessionId);
  mock.respond(entry, { data: { value: 42 } });
  assert.deepEqual(await pending, { value: 42 });
});

test("probe publication timeout is unknown and never automatically republishes", async (t) => {
  const mock = await startMockIpcServer(t);
  const client = await createProbeClient(mock.endpoint, { timeoutMs: 30 });
  await assert.rejects(client.request("script.evaluate", { code: "42" }), /unknown.*not automatically retry/);
  assert.equal(mock.requests.length, 1);
});

test("unavailable endpoint is rejected before any command can be published", async (t) => {
  const client = await createProbeClient("/tmp/bf-missing-probe.sock", { timeoutMs: 200 });
  await assert.rejects(client.request("runtime.describe", {}), /unavailable|closed|Timed out/i);
});
