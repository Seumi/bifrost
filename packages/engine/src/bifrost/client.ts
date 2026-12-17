import { randomUUID } from "node:crypto";
import { createConnection, type Socket } from "node:net";
import {
  BIFROST_PROTOCOL,
  MINIMUM_RUNTIME_VERSION,
  parseBifrostResponse,
  parseBifrostRuntime,
  type BifrostRequest,
  type BifrostResponse,
  type BifrostRuntime,
  type JsonObject,
  type JsonValue,
} from "@bifrost/contracts/bifrost";
import {
  instanceDescriptorPath,
  instanceEndpoint,
  resolveBifrostConfig,
  type BifrostClientConfig,
} from "./config.js";
import type {
  BifrostCancelResult,
  BifrostPort,
  BifrostRequestOptions,
  BifrostRequestStatus,
  BifrostSubmission,
} from "./port.js";
import {
  discoverBifrostInstances,
  isVersionAtLeast,
  readDescriptorEndpoint,
  type BifrostInstanceInfo,
} from "./discovery.js";

export class BifrostRequestError extends Error {
  readonly requestId: string;
  readonly code: string;
  readonly outcome: "failed" | "unknown";
  readonly execution: "not_started" | "started" | "finished";
  readonly response: Exclude<BifrostResponse, { outcome: "succeeded" }>;

  constructor(response: Exclude<BifrostResponse, { outcome: "succeeded" }>) {
    const certainty = response.execution === "not_started"
      ? "PixInsight execution did not start."
      : "PixInsight may have changed; inspect state and do not retry automatically.";
    super(`${response.error.code}: ${response.error.message} ${certainty}`);
    this.name = "BifrostRequestError";
    this.requestId = response.id;
    this.code = response.error.code;
    this.outcome = response.outcome;
    this.execution = response.execution;
    this.response = response;
  }
}

export class BifrostTransportError extends Error {
  readonly code: string;
  readonly requestId?: string;
  readonly published: boolean;

  constructor(code: string, message: string, options: { requestId?: string; published?: boolean } = {}) {
    super(message);
    this.name = "BifrostTransportError";
    this.code = code;
    if (options.requestId !== undefined) this.requestId = options.requestId;
    this.published = options.published ?? false;
  }
}

interface Target {
  instanceId?: number;
  endpointOverride?: string;
  sessionId?: string;
}

interface PendingWaiter<T> {
  resolve: (value: T) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

interface LiveConnection {
  endpoint: string;
  socket: Socket;
  runtime: BifrostRuntime;
  lineBuffer: string;
  closed: boolean;
  inFlight: Map<string, PendingWaiter<BifrostResponse>>;
  statusWaiters: Map<string, PendingWaiter<BifrostRequestStatus>[]>;
  cancelWaiters: Map<string, PendingWaiter<BifrostCancelResult>[]>;
}

export class BifrostClient implements BifrostPort {
  private config: BifrostClientConfig;
  private endpointOverride?: string;
  private readonly connections = new Map<string, LiveConnection>();
  private readonly connecting = new Map<string, Promise<LiveConnection>>();
  private readonly pendingByTarget = new Map<string, Promise<void>>();

  constructor(
    options: Partial<BifrostClientConfig> & { endpoint?: string } = {},
  ) {
    const base = resolveBifrostConfig();
    this.config = { ...base, ...options };
    if (options.endpoint) this.endpointOverride = options.endpoint;
  }

  getHomeDir(): string {
    return this.config.homeDir;
  }

  getInstanceId(): number {
    return this.config.instanceId;
  }

  getEndpoint(): string {
    return this.endpointOverride ?? instanceEndpoint(this.config.homeDir, this.config.instanceId);
  }

  setInstance(instanceId: number): void {
    delete this.endpointOverride;
    this.config = { ...this.config, instanceId };
  }

  setEndpoint(endpoint: string): void {
    this.endpointOverride = endpoint;
  }

  close(): void {
    for (const conn of this.connections.values()) {
      conn.closed = true;
      conn.socket.destroy();
    }
    this.connections.clear();
  }

  async discoverInstances(): Promise<BifrostInstanceInfo[]> {
    return discoverBifrostInstances(this.config.homeDir, Math.min(this.config.connectTimeoutMs, 500));
  }

  async selectInstance(instanceId: number): Promise<BifrostRuntime> {
    const runtime = await this.runtimeInfo({ instanceId });
    delete this.endpointOverride;
    this.config = { ...this.config, instanceId };
    return runtime;
  }

  async bind(instanceId?: number): Promise<BifrostPort> {
    const base: Target = instanceId !== undefined ? { instanceId } : this.currentTarget();
    const endpoint = await this.resolveTargetEndpoint(base);
    const runtime = await this.runtimeInfo({ endpointOverride: endpoint });
    const pinned: Target = { endpointOverride: endpoint, sessionId: runtime.sessionId };
    const bound: BifrostPort = {
      identity: { instanceId: runtime.instanceId, sessionId: runtime.sessionId, endpoint, operations: runtime.operations },
      bind: async (other?: number) => {
        if (other !== undefined && other !== runtime.instanceId)
          throw new BifrostTransportError("INSTANCE_MISMATCH", `Bound client targets instance ${runtime.instanceId}, not ${other}.`);
        return bound;
      },
      request: (operation, arguments_ = {}, options = {}) => this.requestAt(pinned, operation, arguments_, options),
      submit: (operation, arguments_ = {}) => this.submitAt(pinned, operation, arguments_),
      getRequestStatus: (requestId, options = {}) => this.getRequestStatusAt(pinned, requestId, options),
      cancelRequest: (requestId) => this.cancelRequestAt(pinned, requestId),
    };
    return bound;
  }

  async runtimeInfo(target: Target = this.currentTarget()): Promise<BifrostRuntime> {
    const conn = await this.ensureConnected(target);
    this.validateRuntime(conn.runtime, target);
    return conn.runtime;
  }

  request(
    operation: string,
    arguments_: JsonObject = {},
    options: BifrostRequestOptions = {},
  ): Promise<JsonValue> {
    return this.requestAt(this.currentTarget(), operation, arguments_, options);
  }

  submit(operation: string, arguments_: JsonObject = {}): Promise<BifrostSubmission> {
    return this.submitAt(this.currentTarget(), operation, arguments_);
  }

  getRequestStatus(requestId: string, options: { consume?: boolean } = {}): Promise<BifrostRequestStatus> {
    return this.getRequestStatusAt(this.currentTarget(), requestId, options);
  }

  cancelRequest(requestId: string): Promise<BifrostCancelResult> {
    return this.cancelRequestAt(this.currentTarget(), requestId);
  }

  private currentTarget(): Target {
    return this.endpointOverride
      ? { endpointOverride: this.endpointOverride }
      : { instanceId: this.config.instanceId };
  }

  private async resolveTargetEndpoint(target: Target): Promise<string> {
    if (target.endpointOverride) return target.endpointOverride;
    const id = target.instanceId ?? this.config.instanceId;
    const fromDescriptor = await readDescriptorEndpoint(instanceDescriptorPath(this.config.homeDir, id));
    return fromDescriptor ?? instanceEndpoint(this.config.homeDir, id);
  }

  private validateRuntime(runtime: BifrostRuntime, target: Target): void {
    if (!isVersionAtLeast(runtime.version, MINIMUM_RUNTIME_VERSION)) {
      throw new BifrostTransportError(
        "RUNTIME_UPGRADE_REQUIRED",
        `Bifrost ${MINIMUM_RUNTIME_VERSION} or newer is required; installed ${runtime.version}. Upgrade the module before using this MCP server. No request was published.`,
      );
    }
    if (runtime.state === "stopping") {
      throw new BifrostTransportError("RUNTIME_STOPPING", "Bifrost is stopping; no request was published.");
    }
    if (target.sessionId !== undefined && runtime.sessionId !== target.sessionId) {
      throw new BifrostTransportError("SESSION_CHANGED", "The bound Bifrost session restarted; no request was published.");
    }
  }

  private updateSocketRef(conn: LiveConnection): void {
    const active = conn.inFlight.size > 0 || conn.statusWaiters.size > 0 || conn.cancelWaiters.size > 0;
    if (active) conn.socket.ref();
    else conn.socket.unref();
  }

  private async ensureConnected(target: Target): Promise<LiveConnection> {
    const endpoint = await this.resolveTargetEndpoint(target);
    const existing = this.connections.get(endpoint);
    if (existing && !existing.closed && !existing.socket.destroyed) {
      return existing;
    }
    const inflightConnect = this.connecting.get(endpoint);
    if (inflightConnect) return inflightConnect;

    const promise = this.openConnection(endpoint);
    this.connecting.set(endpoint, promise);
    try {
      const conn = await promise;
      this.connections.set(endpoint, conn);
      return conn;
    } finally {
      if (this.connecting.get(endpoint) === promise) this.connecting.delete(endpoint);
    }
  }

  private openConnection(endpoint: string): Promise<LiveConnection> {
    return new Promise<LiveConnection>((resolve, reject) => {
      let handshakeDone = false;
      const socket = createConnection(endpoint);
      socket.setEncoding("utf8");

      let conn: LiveConnection | null = null;
      let handshakeBuffer = "";

      const timer = setTimeout(() => {
        if (!handshakeDone) {
          handshakeDone = true;
          socket.destroy();
          reject(new BifrostTransportError(
            "RUNTIME_UNAVAILABLE",
            `Timed out connecting to Bifrost IPC endpoint ${endpoint}; open Process > Utilities > Bifrost and click Start.`,
          ));
        }
      }, this.config.connectTimeoutMs);
      timer.unref?.();

      const failHandshake = (code: string, message: string) => {
        if (handshakeDone) return;
        handshakeDone = true;
        clearTimeout(timer);
        socket.destroy();
        reject(new BifrostTransportError(code, message));
      };

      const failAllPending = (reason: string) => {
        if (!conn) return;
        conn.closed = true;
        if (this.connections.get(endpoint) === conn) this.connections.delete(endpoint);
        for (const [id, waiter] of conn.inFlight.entries()) {
          clearTimeout(waiter.timer);
          waiter.reject(new BifrostTransportError(
            "RUNTIME_STOPPED",
            `Bifrost IPC connection closed while request ${id} was in flight (${reason}); outcome is unknown. Inspect state and do not retry automatically.`,
            { requestId: id, published: true },
          ));
        }
        conn.inFlight.clear();
        for (const [id, list] of conn.statusWaiters.entries()) {
          for (const w of list) {
            clearTimeout(w.timer);
            w.reject(new BifrostTransportError("RUNTIME_STOPPED", `Connection closed while querying status of ${id}: ${reason}`));
          }
        }
        conn.statusWaiters.clear();
        for (const [id, list] of conn.cancelWaiters.entries()) {
          for (const w of list) {
            clearTimeout(w.timer);
            w.reject(new BifrostTransportError("RUNTIME_STOPPED", `Connection closed while cancelling ${id}: ${reason}`));
          }
        }
        conn.cancelWaiters.clear();
      };

      const handleLine = (line: string) => {
        if (!conn || !line.trim()) return;
        let parsed: Record<string, unknown>;
        try {
          parsed = JSON.parse(line) as Record<string, unknown>;
        } catch {
          return;
        }
        const type = parsed.type;
        if (type === "response") {
          const id = typeof parsed.id === "string" ? parsed.id : "";
          const waiter = conn.inFlight.get(id);
          if (!waiter) return;
          conn.inFlight.delete(id);
          clearTimeout(waiter.timer);
          this.updateSocketRef(conn);
          try {
            const response = parseBifrostResponse(parsed, id);
            waiter.resolve(response);
          } catch (error) {
            waiter.reject(new BifrostTransportError(
              "MALFORMED_RESULT",
              `${error instanceof Error ? error.message : String(error)} Outcome is unknown; do not retry automatically.`,
              { requestId: id, published: true },
            ));
          }
          return;
        }
        if (type === "status_response") {
          const id = typeof parsed.id === "string" ? parsed.id : "";
          const list = conn.statusWaiters.get(id);
          if (!list || list.length === 0) return;
          const waiter = list.shift()!;
          if (list.length === 0) conn.statusWaiters.delete(id);
          clearTimeout(waiter.timer);
          this.updateSocketRef(conn);
          try {
            const runtime = parsed.runtime ? parseBifrostRuntime(parsed.runtime) : null;
            const state = parsed.state as BifrostRequestStatus["state"];
            let result: BifrostResponse | undefined;
            if (parsed.result !== undefined) {
              result = parseBifrostResponse(parsed.result, id);
            }
            waiter.resolve({
              requestId: id,
              endpoint: conn.endpoint,
              state,
              runtime,
              ...(result ? { result } : {}),
            });
          } catch (error) {
            waiter.reject(new BifrostTransportError(
              "MALFORMED_RESULT",
              `Malformed status response for ${id}: ${error instanceof Error ? error.message : String(error)}`,
              { requestId: id, published: true },
            ));
          }
          return;
        }
        if (type === "cancel_response") {
          const id = typeof parsed.id === "string" ? parsed.id : "";
          const list = conn.cancelWaiters.get(id);
          if (!list || list.length === 0) return;
          const waiter = list.shift()!;
          if (list.length === 0) conn.cancelWaiters.delete(id);
          clearTimeout(waiter.timer);
          this.updateSocketRef(conn);
          waiter.resolve({
            requestId: id,
            endpoint: conn.endpoint,
            cancelled: Boolean(parsed.cancelled),
            state: (parsed.state as BifrostCancelResult["state"]) ?? "not_found",
          });
        }
      };

      socket.on("data", (chunk: string) => {
        if (!handshakeDone) {
          handshakeBuffer += chunk;
          const nl = handshakeBuffer.indexOf("\n");
          if (nl === -1) return;
          const firstLine = handshakeBuffer.slice(0, nl).trim();
          const rest = handshakeBuffer.slice(nl + 1);
          try {
            const parsed = JSON.parse(firstLine) as Record<string, unknown>;
            if (parsed.type !== "hello") {
              failHandshake("INVALID_RUNTIME_IDENTITY", `Expected hello frame from Bifrost, got ${String(parsed.type ?? "unknown")}`);
              return;
            }
            const runtime = parseBifrostRuntime(parsed);
            handshakeDone = true;
            clearTimeout(timer);
            conn = {
              endpoint,
              socket,
              runtime,
              lineBuffer: rest,
              closed: false,
              inFlight: new Map(),
              statusWaiters: new Map(),
              cancelWaiters: new Map(),
            };
            this.updateSocketRef(conn);
            resolve(conn);
            // Process any trailing lines delivered in the same packet as hello.
            let nextNl: number;
            while ((nextNl = conn.lineBuffer.indexOf("\n")) !== -1) {
              const line = conn.lineBuffer.slice(0, nextNl);
              conn.lineBuffer = conn.lineBuffer.slice(nextNl + 1);
              handleLine(line);
            }
          } catch (error) {
            failHandshake("INVALID_RUNTIME_IDENTITY", error instanceof Error ? error.message : String(error));
          }
          return;
        }

        if (!conn) return;
        conn.lineBuffer += chunk;
        let nl: number;
        while ((nl = conn.lineBuffer.indexOf("\n")) !== -1) {
          const line = conn.lineBuffer.slice(0, nl);
          conn.lineBuffer = conn.lineBuffer.slice(nl + 1);
          handleLine(line);
        }
      });

      socket.on("error", (error: NodeJS.ErrnoException) => {
        if (!handshakeDone) {
          failHandshake(
            "RUNTIME_UNAVAILABLE",
            `Bifrost runtime is not running at ${endpoint} (${error.code ?? error.message}); open Process > Utilities > Bifrost and press Start.`,
          );
        } else {
          failAllPending(error.code ?? error.message);
        }
      });

      socket.on("close", () => {
        if (!handshakeDone) {
          failHandshake("RUNTIME_UNAVAILABLE", `Bifrost IPC endpoint ${endpoint} closed before handshake.`);
        } else {
          failAllPending("EOF");
        }
      });
    });
  }

  private requestAt(
    target: Target,
    operation: string,
    arguments_: JsonObject,
    options: BifrostRequestOptions,
  ): Promise<JsonValue> {
    const timeoutMs = options.timeoutMs ?? this.config.defaultTimeoutMs;
    const deadline = Date.now() + timeoutMs;
    const queueKey = target.endpointOverride ?? `instance:${target.instanceId ?? this.config.instanceId}`;
    const previous = this.pendingByTarget.get(queueKey);
    let expired = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const queueError = () => new BifrostTransportError(
      "QUEUE_TIMEOUT",
      `Bifrost request was not published: it waited ${timeoutMs}ms for an earlier call to this instance.`,
    );
    const queueTimeout = new Promise<JsonValue>((_resolve, reject) => {
      if (previous) timer = setTimeout(() => { expired = true; reject(queueError()); }, timeoutMs);
    });
    const run = () => {
      if (timer) clearTimeout(timer);
      if (expired || Date.now() >= deadline) return Promise.reject(queueError());
      return this.sendOverIpc(target, operation, arguments_, deadline, timeoutMs);
    };
    const completion = previous ? previous.then(run) : run();
    const settled = completion.then(() => {}, () => {});
    this.pendingByTarget.set(queueKey, settled);
    void settled.then(() => {
      if (this.pendingByTarget.get(queueKey) === settled) this.pendingByTarget.delete(queueKey);
    });
    return previous ? Promise.race([completion, queueTimeout]) : completion;
  }

  private async sendOverIpc(
    target: Target,
    operation: string,
    arguments_: JsonObject,
    deadline: number,
    timeoutMs: number,
  ): Promise<JsonValue> {
    const attemptSend = async (allowReconnect: boolean): Promise<BifrostResponse> => {
      const conn = await this.ensureConnected(target);
      this.validateRuntime(conn.runtime, target);
      const remaining = deadline - Date.now();
      if (remaining <= 0) {
        throw new BifrostTransportError("QUEUE_TIMEOUT", `Bifrost request was not published within ${timeoutMs}ms.`);
      }

      const id = randomUUID();
      const request: BifrostRequest = {
        type: "request",
        protocol: BIFROST_PROTOCOL,
        id,
        sessionId: conn.runtime.sessionId,
        operation,
        arguments: arguments_,
      };
      const line = `${JSON.stringify(request)}\n`;

      try {
        return await new Promise<BifrostResponse>((resolve, reject) => {
          const timer = setTimeout(() => {
            conn.inFlight.delete(id);
            this.updateSocketRef(conn);
            reject(new BifrostTransportError(
              "REQUEST_TIMEOUT",
              `Bifrost request ${id} timed out after publication; outcome is unknown. Use get_request_status("${id}") to check completion; do not retry automatically.`,
              { requestId: id, published: true },
            ));
          }, Math.max(1, remaining));
          timer.unref?.();

          conn.inFlight.set(id, { resolve, reject, timer });
          this.updateSocketRef(conn);

          conn.socket.write(line, "utf8", (error) => {
            if (error) {
              const waiter = conn.inFlight.get(id);
              if (waiter) {
                conn.inFlight.delete(id);
                clearTimeout(waiter.timer);
                this.updateSocketRef(conn);
                waiter.reject(new BifrostTransportError(
                  "REQUEST_PUBLISH_FAILED",
                  `Failed to send Bifrost request ${id}: ${error.message}`,
                  { requestId: id, published: false },
                ));
              }
            }
          });
        });
      } catch (error) {
        // If an idle persistent socket died (EPIPE/ECONNRESET) before the frame was written (published=false),
        // transparently evict the stale socket and reconnect once.
        if (allowReconnect && error instanceof BifrostTransportError && error.code === "REQUEST_PUBLISH_FAILED" && !error.published) {
          conn.closed = true;
          conn.socket.destroy();
          if (this.connections.get(conn.endpoint) === conn) this.connections.delete(conn.endpoint);
          return attemptSend(false);
        }
        throw error;
      }
    };

    const response = await attemptSend(true);
    if (response.outcome !== "succeeded") throw new BifrostRequestError(response);
    return response.data;
  }

  private async submitAt(
    target: Target,
    operation: string,
    arguments_: JsonObject,
  ): Promise<BifrostSubmission> {
    const conn = await this.ensureConnected(target);
    this.validateRuntime(conn.runtime, target);
    const id = randomUUID();
    const request: BifrostRequest = {
      type: "request",
      protocol: BIFROST_PROTOCOL,
      id,
      sessionId: conn.runtime.sessionId,
      operation,
      arguments: arguments_,
    };
    await new Promise<void>((resolve, reject) => {
      conn.socket.write(`${JSON.stringify(request)}\n`, "utf8", (error) => {
        if (error) {
          reject(new BifrostTransportError(
            "REQUEST_PUBLISH_FAILED",
            `Failed to submit Bifrost request ${id}: ${error.message}`,
            { requestId: id, published: false },
          ));
        } else {
          resolve();
        }
      });
    });
    return {
      requestId: id,
      instanceId: conn.runtime.instanceId,
      sessionId: conn.runtime.sessionId,
      endpoint: conn.endpoint,
      operation,
    };
  }

  private async getRequestStatusAt(
    target: Target,
    requestId: string,
    options: { consume?: boolean } = {},
  ): Promise<BifrostRequestStatus> {
    if (!/^[A-Za-z0-9_-]{1,128}$/.test(requestId)) {
      throw new BifrostTransportError("INVALID_REQUEST_ID", `Unsafe requestId: ${requestId}`);
    }
    const conn = await this.ensureConnected(target);
    const frame = `${JSON.stringify({ type: "status", id: requestId, consume: Boolean(options.consume) })}\n`;
    return new Promise<BifrostRequestStatus>((resolve, reject) => {
      const timer = setTimeout(() => {
        const list = conn.statusWaiters.get(requestId);
        if (list) {
          const idx = list.findIndex((item) => item.timer === timer);
          if (idx !== -1) list.splice(idx, 1);
          if (list.length === 0) conn.statusWaiters.delete(requestId);
        }
        this.updateSocketRef(conn);
        reject(new BifrostTransportError("STATUS_TIMEOUT", `Timed out querying status for request ${requestId}`));
      }, this.config.connectTimeoutMs);
      timer.unref?.();

      const list = conn.statusWaiters.get(requestId) ?? [];
      list.push({ resolve, reject, timer });
      conn.statusWaiters.set(requestId, list);
      this.updateSocketRef(conn);

      conn.socket.write(frame, "utf8", (error) => {
        if (error) {
          clearTimeout(timer);
          const cur = conn.statusWaiters.get(requestId);
          if (cur) {
            const idx = cur.findIndex((item) => item.timer === timer);
            if (idx !== -1) cur.splice(idx, 1);
            if (cur.length === 0) conn.statusWaiters.delete(requestId);
          }
          this.updateSocketRef(conn);
          reject(new BifrostTransportError("RUNTIME_STOPPED", `Failed to query status for ${requestId}: ${error.message}`));
        }
      });
    });
  }

  private async cancelRequestAt(
    target: Target,
    requestId: string,
  ): Promise<BifrostCancelResult> {
    if (!/^[A-Za-z0-9_-]{1,128}$/.test(requestId)) {
      throw new BifrostTransportError("INVALID_REQUEST_ID", `Unsafe requestId: ${requestId}`);
    }
    const conn = await this.ensureConnected(target);
    const frame = `${JSON.stringify({ type: "cancel", id: requestId })}\n`;
    return new Promise<BifrostCancelResult>((resolve, reject) => {
      const timer = setTimeout(() => {
        const list = conn.cancelWaiters.get(requestId);
        if (list) {
          const idx = list.findIndex((item) => item.timer === timer);
          if (idx !== -1) list.splice(idx, 1);
          if (list.length === 0) conn.cancelWaiters.delete(requestId);
        }
        this.updateSocketRef(conn);
        reject(new BifrostTransportError("CANCEL_TIMEOUT", `Timed out cancelling request ${requestId}`));
      }, this.config.connectTimeoutMs);
      timer.unref?.();

      const list = conn.cancelWaiters.get(requestId) ?? [];
      list.push({ resolve, reject, timer });
      conn.cancelWaiters.set(requestId, list);
      this.updateSocketRef(conn);

      conn.socket.write(frame, "utf8", (error) => {
        if (error) {
          clearTimeout(timer);
          const cur = conn.cancelWaiters.get(requestId);
          if (cur) {
            const idx = cur.findIndex((item) => item.timer === timer);
            if (idx !== -1) cur.splice(idx, 1);
            if (cur.length === 0) conn.cancelWaiters.delete(requestId);
          }
          this.updateSocketRef(conn);
          reject(new BifrostTransportError("RUNTIME_STOPPED", `Failed to cancel ${requestId}: ${error.message}`));
        }
      });
    });
  }
}
