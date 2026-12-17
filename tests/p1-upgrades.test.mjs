import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { BifrostClient } from "../build/bifrost/client.js";
import { resolveBifrostConfig } from "../build/bifrost/config.js";
import { createServer } from "../build/server.js";

test("BIFROST_* env vars take precedence over legacy SOTHIS_BIFROST_* env vars", () => {
  const cfg = resolveBifrostConfig({
    BIFROST_HOME: "/new/bifrost",
    SOTHIS_BIFROST_HOME: "/old/sothis",
    BIFROST_INSTANCE: "3",
    SOTHIS_BIFROST_INSTANCE: "9",
    BIFROST_TIMEOUT_MS: "45000",
    BIFROST_CONNECT_TIMEOUT_MS: "1200",
  });
  assert.equal(cfg.homeDir, path.resolve("/new/bifrost"));
  assert.equal(cfg.instanceId, 3);
  assert.equal(cfg.defaultTimeoutMs, 45000);
  assert.equal(cfg.connectTimeoutMs, 1200);
});

test("BifrostClient.submit, getRequestStatus, and cancelRequest work out-of-band over IPC", async (t) => {
  const { startMockIpcServer } = await import("./helpers/mock-ipc-server.mjs");
  const states = new Map();
  const mock = await startMockIpcServer(t, {
    runtime: { sessionId: "b".repeat(32) },
    onFrame(frame, socket, runtime) {
      if (frame.type === "request") {
        states.set(frame.id, { state: "pending" });
        return;
      }
      if (frame.type === "status") {
        const entry = states.get(frame.id);
        socket.write(`${JSON.stringify({
          type: "status_response",
          id: frame.id,
          state: entry ? entry.state : "not_found",
          runtime,
          ...(entry?.result ? { result: entry.result } : {}),
        })}\n`);
        if (frame.consume && entry?.state === "completed") states.delete(frame.id);
        return;
      }
      if (frame.type === "cancel") {
        const entry = states.get(frame.id);
        const canCancel = entry?.state === "pending";
        if (canCancel) states.delete(frame.id);
        socket.write(`${JSON.stringify({
          type: "cancel_response",
          id: frame.id,
          cancelled: canCancel,
          state: canCancel ? "cancelled" : (entry?.state ?? "not_found"),
        })}\n`);
      }
    },
  });

  const client = new BifrostClient({ homeDir: mock.homeDir, endpoint: mock.endpoint });
  t.after(() => client.close());

  const sub = await client.submit("script.evaluate", { code: "1+1" });
  assert.ok(sub.requestId);
  assert.equal(sub.sessionId, "b".repeat(32));
  assert.equal(sub.endpoint, mock.endpoint);

  // Wait briefly for server to ingest request frame.
  await new Promise((r) => setTimeout(r, 15));
  const s1 = await client.getRequestStatus(sub.requestId);
  assert.equal(s1.state, "pending");

  states.set(sub.requestId, { state: "running" });
  const s2 = await client.getRequestStatus(sub.requestId);
  assert.equal(s2.state, "running");

  states.set(sub.requestId, {
    state: "completed",
    result: { protocol: "bifrost/2", id: sub.requestId, outcome: "succeeded", execution: "finished", data: { value: 2 } },
  });
  const s3 = await client.getRequestStatus(sub.requestId, { consume: true });
  assert.equal(s3.state, "completed");
  assert.equal(s3.result.outcome, "succeeded");
  assert.deepEqual(s3.result.data, { value: 2 });

  const s4 = await client.getRequestStatus(sub.requestId);
  assert.equal(s4.state, "not_found");

  // Submit another queued request and cancel it out-of-band.
  const sub2 = await client.submit("script.evaluate", { code: "2+2" });
  await new Promise((r) => setTimeout(r, 15));
  const cancelled = await client.cancelRequest(sub2.requestId);
  assert.equal(cancelled.cancelled, true);
  assert.equal(cancelled.state, "cancelled");
});

test("clone_image, set_mask, manage_windows, run_pipeline, and workspace checkpoint work cleanly", async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "bifrost-ckpt-test-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const calls = [];
  const fakeRuntime = {
    async request(operation, args) {
      calls.push({ operation, args });
      if (operation === "image.save") {
        await fs.writeFile(args.path, Buffer.from("XISF0100fake"));
        return { imageId: args.imageId, path: args.path, saved: true, formatHints: args.formatHints };
      }
      if (operation === "image.open") {
        return { images: [{ id: args.imageId, filePath: args.path, geometry: { width: 100, height: 100, channels: 3 }, sample: { bits: 32, floatingPoint: true, color: true }, astrometry: { hasSolution: false }, views: [{ id: args.imageId, kind: "main" }] }] };
      }
      if (operation === "script.evaluate") {
        const code = args.code;
        if (code.includes("new ImageWindow") && code.includes("copyAstrometricSolution") && !code.includes("cleanupIds")) {
          return { value: JSON.stringify({ sourceViewId: "A", newId: "A_copy", width: 100, height: 100, channels: 3, bits: 32, floatingPoint: true, color: true, visible: true, iconic: false, hasAstrometricSolution: true }) };
        }
        if (code.includes("win.setMask")) {
          return { value: JSON.stringify({ viewId: "A_copy", hasMask: true, maskId: "M1", enabled: true, inverted: true, showMask: false }) };
        }
        if (code.includes("ImageWindow.windows")) {
          return { value: JSON.stringify({ windows: [{ id: "A", iconic: true, filePath: null, width: 100, height: 100, channels: 3, bits: 32, floatingPoint: true, color: true }] }) };
        }
        if (code.includes("iconizeIds")) {
          return { value: JSON.stringify({ closed: ["TMP1"], iconized: ["A"], shown: [], missing: [] }) };
        }
        if (code.includes("cleanupIds")) {
          return { value: JSON.stringify({ completed: [{ step: 0, action: "clone" }, { step: 1, action: "process", processId: "SCNR" }], cleanedUp: ["_tmp"], totalDurationMs: 12 }) };
        }
      }
      throw new Error(`Unexpected call: ${operation}`);
    },
  };

  const server = createServer(fakeRuntime);
  const client = new Client({ name: "p1-test", version: "1" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  t.after(async () => { await client.close(); await server.close(); });
  await server.connect(a); await client.connect(b);

  const cloned = await client.callTool({ name: "clone_image", arguments: { viewId: "A", newId: "A_copy" } });
  assert.equal(cloned.isError, undefined);
  assert.equal(cloned.structuredContent.data.newId, "A_copy");

  const masked = await client.callTool({ name: "set_mask", arguments: { viewId: "A_copy", maskViewId: "M1", inverted: true, showMask: false } });
  assert.equal(masked.isError, undefined);
  assert.equal(masked.structuredContent.data.inverted, true);

  const managed = await client.callTool({ name: "manage_windows", arguments: { closeIds: ["TMP1"], iconizeIds: ["A"] } });
  assert.equal(managed.isError, undefined);
  assert.deepEqual(managed.structuredContent.data.closed, ["TMP1"]);

  // run_pipeline should also surface verified facts (SCNR colorToRemove=0 removes RED!)
  const pipe = await client.callTool({
    name: "run_pipeline",
    arguments: {
      steps: [
        { action: "clone", viewId: "A", newId: "_tmp" },
        { action: "process", processId: "SCNR", viewId: "_tmp", settings: { colorToRemove: 0 } },
      ],
      cleanupViewIds: ["_tmp"],
    },
  });
  assert.equal(pipe.isError, undefined);
  assert.match(pipe.content[0].text, /SCNR colorToRemove=0/);

  // workspace_checkpoint(save) writes .xisf + checkpoint.json + restore_workspace.js
  const ckpt = await client.callTool({ name: "workspace_checkpoint", arguments: { action: "save", dir } });
  assert.equal(ckpt.isError, undefined);
  assert.equal(ckpt.structuredContent.data.count, 1);
  const manifest = JSON.parse(await fs.readFile(path.join(dir, "checkpoint.json"), "utf8"));
  assert.equal(manifest.format, "bifrost-workspace-checkpoint/1");
  assert.equal(manifest.windows[0].id, "A");
  assert.equal(manifest.windows[0].iconic, true);
  const restoreJs = await fs.readFile(path.join(dir, "restore_workspace.js"), "utf8");
  assert.match(restoreJs, /A\.xisf/);

  // workspace_checkpoint(restore) reads checkpoint.json cleanly
  const restored = await client.callTool({ name: "workspace_checkpoint", arguments: { action: "restore", dir } });
  assert.equal(restored.isError, undefined);
  assert.deepEqual(restored.structuredContent.data.alreadyOpen, ["A"]);
});
