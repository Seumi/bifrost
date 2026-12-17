import fs from "node:fs";
import net from "node:net";
import crypto from "node:crypto";
import vm from "node:vm";
import { compileScripts } from "./bundle.mjs";

export function resolveEndpointFromDescriptorOrPath(endpointOrDescriptor) {
  if (endpointOrDescriptor.endsWith(".json") && fs.existsSync(endpointOrDescriptor)) {
    const parsed = JSON.parse(fs.readFileSync(endpointOrDescriptor, "utf8"));
    if (typeof parsed.endpoint === "string" && parsed.endpoint.length > 0) return parsed.endpoint;
  }
  return endpointOrDescriptor;
}

export async function createProbeClient(endpointOrDescriptor, { timeoutMs = 30000 } = {}) {
  const scripts = await compileScripts();
  const context = vm.createContext({});
  vm.runInContext(scripts.source, context, { timeout: 1000 });

  function connectAndHello() {
    const endpoint = resolveEndpointFromDescriptorOrPath(endpointOrDescriptor);
    return new Promise((resolve, reject) => {
      const socket = net.createConnection(endpoint);
      socket.setEncoding("utf8");
      let buffer = "";
      let settled = false;
      const timer = setTimeout(() => {
        if (!settled) {
          settled = true;
          socket.destroy();
          reject(new Error(`Timed out connecting to Bifrost IPC endpoint ${endpoint}`));
        }
      }, Math.min(timeoutMs, 3000));
      socket.on("data", (chunk) => {
        if (settled) return;
        buffer += chunk;
        const nl = buffer.indexOf("\n");
        if (nl === -1) return;
        const line = buffer.slice(0, nl).trim();
        const rest = buffer.slice(nl + 1);
        try {
          const hello = JSON.parse(line);
          if (hello.type !== "hello" || hello.protocol !== scripts.protocolId || hello.runtime !== "Bifrost" || !/^[a-f0-9]{32}$/.test(hello.sessionId)) {
            throw new Error("Bifrost runtime identity/protocol is invalid");
          }
          settled = true;
          clearTimeout(timer);
          resolve({ socket, runtime: hello, trailing: rest });
        } catch (error) {
          settled = true;
          clearTimeout(timer);
          socket.destroy();
          reject(error);
        }
      });
      socket.on("error", (error) => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          reject(new Error(`Bifrost IPC endpoint unavailable (${endpoint}): ${error.code ?? error.message}`));
        }
      });
      socket.on("close", () => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          reject(new Error(`Bifrost IPC endpoint closed before handshake (${endpoint})`));
        }
      });
    });
  }

  async function runtimeInfo() {
    const { socket, runtime } = await connectAndHello();
    socket.destroy();
    return runtime;
  }

  async function request(operation, args = {}) {
    const { socket, runtime, trailing } = await connectAndHello();
    const id = crypto.randomUUID();
    const frame = JSON.stringify({
      type: "request",
      protocol: scripts.protocolId,
      id,
      sessionId: runtime.sessionId,
      operation,
      arguments: args,
    }) + "\n";

    return new Promise((resolve, reject) => {
      let buffer = trailing;
      let done = false;
      const finish = (err, value) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        socket.destroy();
        if (err) reject(err);
        else resolve(value);
      };
      const timer = setTimeout(() => {
        const error = new Error(`Request ${id} timed out after publication; outcome is unknown, do not automatically retry`);
        error.requestId = id;
        finish(error);
      }, timeoutMs);

      const processLine = (line) => {
        if (!line.trim()) return;
        let parsed;
        try { parsed = JSON.parse(line); } catch { return; }
        if (parsed.type !== "response" || parsed.id !== id) return;
        const envelope = { ...parsed };
        delete envelope.type;
        const text = JSON.stringify(envelope);
        if (!context.BifrostScripts.isResponse(text, id)) {
          finish(new Error(`Malformed result ${id}; do not automatically retry`));
          return;
        }
        if (parsed.outcome !== "succeeded") {
          const error = new Error(`${parsed.error.code}: ${parsed.error.message}`);
          error.requestId = id;
          error.response = envelope;
          finish(error);
          return;
        }
        finish(null, parsed.data);
      };

      socket.on("data", (chunk) => {
        buffer += chunk;
        let nl;
        while ((nl = buffer.indexOf("\n")) !== -1) {
          const line = buffer.slice(0, nl);
          buffer = buffer.slice(nl + 1);
          processLine(line);
        }
      });
      socket.on("error", (error) => {
        const err = new Error(`IPC connection error while executing ${id}: ${error.code ?? error.message}`);
        err.requestId = id;
        finish(err);
      });
      socket.on("close", () => {
        if (!done) {
          const err = new Error(`IPC connection closed while executing ${id}; outcome is unknown`);
          err.requestId = id;
          finish(err);
        }
      });
      socket.write(frame, "utf8");
    });
  }

  return { request, runtimeInfo };
}
