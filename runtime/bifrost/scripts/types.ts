export const PROTOCOL = "bifrost/2";

export type Outcome = "succeeded" | "failed" | "unknown";
export type Execution = "not_started" | "started" | "finished";

export type JsonPrimitive = string | number | boolean | null;
export type JsonValue = JsonPrimitive | JsonValue[] | { [key: string]: JsonValue };
export type JsonObject = { [key: string]: JsonValue };

export interface DispatchContext {
  id: string;
  receiptPath?: string;
  runtime: {
    version: string;
    buildId: string;
    instanceId: number;
    pid: number;
    sessionId: string;
  };
}

export interface BifrostErrorBody {
  code: string;
  message: string;
  details?: JsonValue;
}

interface ResponseIdentity { protocol: typeof PROTOCOL; id: string; }
export type BifrostResponse = ResponseIdentity & (
  | { outcome: "succeeded"; execution: "finished"; data: JsonValue }
  | { outcome: "failed"; execution: "not_started" | "finished"; error: BifrostErrorBody }
  | { outcome: "unknown"; execution: "started"; error: BifrostErrorBody }
);

export interface RequestEnvelope {
  protocol: typeof PROTOCOL;
  id: string;
  operation: string;
  sessionId?: string;
  arguments: JsonObject;
}

export class BifrostError extends Error {
  readonly code: string;
  readonly details?: JsonValue;
  readonly notStarted: boolean;

  constructor(code: string, message: string, details?: JsonValue, notStarted = false) {
    super(message);
    this.name = "BifrostError";
    this.code = code;
    this.notStarted = notStarted;
    if (details !== undefined) this.details = details;
  }
}

export class ProtocolError extends BifrostError {
  constructor(code: string, message: string, details?: JsonValue) {
    super(code, message, details, true);
    this.name = "ProtocolError";
  }
}

export class OperationError extends BifrostError {
  constructor(code: string, message: string, details?: JsonValue, notStarted = false) {
    super(code, message, details, notStarted);
    this.name = "OperationError";
  }
}

export class SerializationError extends BifrostError {
  constructor(message: string, details?: JsonValue) {
    super("JSON_SERIALIZATION_FAILED", message, details);
    this.name = "SerializationError";
  }
}
