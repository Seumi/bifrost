import type { BifrostResponse, BifrostRuntime, JsonObject, JsonValue } from "@bifrost/contracts/bifrost";

export interface BifrostRequestOptions {
  timeoutMs?: number;
}

export interface BifrostSubmission {
  requestId: string;
  instanceId: number;
  sessionId: string;
  endpoint: string;
  operation: string;
}

export interface BifrostRequestStatus {
  requestId: string;
  endpoint: string;
  state: "pending" | "running" | "completed" | "not_found";
  runtime: BifrostRuntime | null;
  result?: BifrostResponse;
}

export interface BifrostCancelResult {
  requestId: string;
  endpoint: string;
  cancelled: boolean;
  state: "cancelled" | "running" | "completed" | "not_found";
}

/** Runtime capability required by application use cases and MCP adapters. */
export interface BifrostPort {
  /** Pin the target instance and startup session; multi-step use cases must share the same binding. */
  bind?(instanceId?: number): Promise<BifrostPort>;
  readonly identity?: { instanceId: number; sessionId: string; endpoint: string; operations?: string[] };
  request(
    operation: string,
    arguments_?: JsonObject,
    options?: BifrostRequestOptions,
  ): Promise<JsonValue>;
  /** Enqueue a request asynchronously over IPC and return its requestId immediately without blocking for completion. */
  submit?(
    operation: string,
    arguments_?: JsonObject,
  ): Promise<BifrostSubmission>;
  /** Query request status and result out-of-band on the IPC I/O thread without occupying PixInsight's root thread. */
  getRequestStatus?(
    requestId: string,
    options?: { consume?: boolean },
  ): Promise<BifrostRequestStatus>;
  /** Cancel a queued (not-yet-started) request out-of-band without interrupting PixInsight's root thread. */
  cancelRequest?(requestId: string): Promise<BifrostCancelResult>;
}
