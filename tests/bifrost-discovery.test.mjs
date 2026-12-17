import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { discoverBifrostInstances, isVersionAtLeast } from "../build/bifrost/discovery.js";
import { startMockIpcServer } from "./helpers/mock-ipc-server.mjs";

async function home(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "bf-disc-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  return root;
}

test("discovery returns no instances for an absent home", async (t) => {
  const root = await home(t);
  assert.deepEqual(await discoverBifrostInstances(path.join(root, "missing")), []);
});

test("numeric instance descriptors are sorted and liveness reflects live IPC handshake", async (t) => {
  const root = await home(t);
  // Instance 3: live IPC server
  const live3 = await startMockIpcServer(t, { homeDir: root, instanceId: 3, runtime: { pid: process.pid } });
  // Instance 1: dead descriptor pointing to an absent socket
  await fs.writeFile(path.join(root, "instances", "1.json"), JSON.stringify({
    protocol: "bifrost/2", runtime: "Bifrost", version: "0.2.0.1", buildId: "b",
    instanceId: 1, pid: 999999, sessionId: "1".repeat(32), state: "idle", activeId: "",
    endpoint: path.join(os.tmpdir(), "bf-nonexistent-dead-1.sock"), operations: [],
  }));
  await fs.writeFile(path.join(root, "instances", "notes.json"), "{}");

  const found = await discoverBifrostInstances(root, 300);
  assert.deepEqual(found.map((item) => item.instanceId), [1, 3]);
  assert.deepEqual(found.map((item) => item.live), [false, true]);
  assert.equal(found[1].endpoint, live3.endpoint);
  assert.equal(found[1].runtime.pid, process.pid);
  assert.equal(found[1].pidAlive, true);
  assert.equal(found[1].compatible, true);
});

test("invalid hello protocol is reported as down with a diagnostic", async (t) => {
  const root = await home(t);
  await startMockIpcServer(t, {
    homeDir: root,
    instanceId: 2,
    helloFrame: { type: "hello", protocol: "other/1", runtime: "Bifrost" },
  });
  const [found] = await discoverBifrostInstances(root, 300);
  assert.equal(found.live, false);
  assert.equal(found.runtime, null);
  assert.match(found.diagnostic, /protocol|identity/i);
});

test("isVersionAtLeast rejects malformed version strings and enforces minimum runtime", () => {
  assert.equal(isVersionAtLeast("0.2.0.1", "0.2.0.1"), true);
  assert.equal(isVersionAtLeast("0.2.0.5", "0.2.0.1"), true);
  assert.equal(isVersionAtLeast("0.1.0.24", "0.2.0.1"), false);
  assert.equal(isVersionAtLeast("0.2.0.", "0.2.0.1"), false);
  assert.equal(isVersionAtLeast("0.2.0-alpha", "0.2.0.1"), false);
  assert.equal(isVersionAtLeast("", "0.2.0.1"), false);
});
