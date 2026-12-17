import fs from "node:fs/promises";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";

/**
 * Real Unix Domain Socket (POSIX) / Named Pipe (Windows) mock bifrost/2 server for unit tests.
 * Uses short socket paths under /tmp on POSIX so sun_path (104 bytes on macOS) is never exceeded.
 */
export async function startMockIpcServer(t, options = {}) {
  const homeDir = options.homeDir ?? await fs.mkdtemp(path.join(os.tmpdir(), "bf-home-"));
  if (!options.homeDir) t.after(() => fs.rm(homeDir, { recursive: true, force: true }));

  const instanceId = options.instanceId ?? 1;
  const instancesDir = path.join(homeDir, "instances");
  await fs.mkdir(instancesDir, { recursive: true });

  const tag = crypto.randomBytes(6).toString("hex");
  const endpoint = options.endpoint ?? (
    process.platform === "win32"
      ? `\\\\.\\pipe\\bifrost-test-${tag}-${instanceId}`
      : path.join(os.tmpdir(), `bf-${tag}-${instanceId}.sock`)
  );
  const descriptorPath = path.join(instancesDir, `${instanceId}.json`);

  const runtime = {
    protocol: "bifrost/2",
    runtime: "Bifrost",
    version: "0.2.0.1",
    buildId: "test-build",
    instanceId,
    pid: process.pid,
    sessionId: "a".repeat(32),
    state: "idle",
    activeId: "",
    endpoint,
    operations: ["runtime.describe", "script.evaluate"],
    ...(options.runtime ?? {}),
  };

  const sockets = new Set();
  const requests = [];
  const requestWaiters = [];

  const server = net.createServer((socket) => {
    sockets.add(socket);
    socket.setEncoding("utf8");
    let buffer = "";
    const hello = options.helloFrame ?? { type: "hello", ...runtime };
    if (options.sendHello !== false) {
      socket.write(`${JSON.stringify(hello)}\n`);
    }
    socket.on("data", (chunk) => {
      buffer += chunk;
      let nl;
      while ((nl = buffer.indexOf("\n")) !== -1) {
        const line = buffer.slice(0, nl).trim();
        buffer = buffer.slice(nl + 1);
        if (!line) continue;
        let frame;
        try { frame = JSON.parse(line); } catch { continue; }
        if (options.onFrame) {
          options.onFrame(frame, socket, runtime);
          continue;
        }
        if (frame.type === "ping") {
          socket.write(`${JSON.stringify({ type: "pong", state: runtime.state, activeId: runtime.activeId, processed: requests.length, clients: sockets.size })}\n`);
          continue;
        }
        const entry = { frame, socket };
        requests.push(entry);
        if (requestWaiters.length > 0) {
          const resolve = requestWaiters.shift();
          resolve(entry);
        }
      }
    });
    socket.on("close", () => sockets.delete(socket));
    socket.on("error", () => sockets.delete(socket));
  });

  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(endpoint, resolve);
  });

  if (options.writeDescriptor !== false) {
    await fs.writeFile(descriptorPath, `${JSON.stringify(runtime)}\n`);
  }

  let closed = false;
  const close = async () => {
    if (closed) return;
    closed = true;
    for (const s of sockets) s.destroy();
    sockets.clear();
    await new Promise((resolve) => server.close(() => resolve()));
    if (process.platform !== "win32") {
      try { await fs.unlink(endpoint); } catch {}
    }
  };
  t.after(close);

  let consumed = 0;
  async function nextFrame(timeoutMs = 1500) {
    if (consumed < requests.length) return requests[consumed++];
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("Timed out waiting for IPC frame")), timeoutMs);
      requestWaiters.push((entry) => {
        clearTimeout(timer);
        consumed++;
        resolve(entry);
      });
    });
  }

  function respond(entry, overrides = {}) {
    const payload = {
      type: "response",
      protocol: "bifrost/2",
      id: entry.frame.id,
      outcome: "succeeded",
      execution: "finished",
      data: { value: 42 },
      ...overrides,
    };
    entry.socket.write(`${JSON.stringify(payload)}\n`);
  }

  return {
    homeDir,
    endpoint,
    descriptorPath,
    runtime,
    server,
    sockets,
    requests,
    nextFrame,
    respond,
    close,
  };
}
