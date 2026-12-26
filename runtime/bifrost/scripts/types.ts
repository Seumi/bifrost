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

export interface BifrostError extends Error {
  readonly code: string;
  readonly details?: JsonValue;
  readonly notStarted: boolean;
}

export interface BifrostErrorConstructor {
  new (code: string, message: string, details?: JsonValue, notStarted?: boolean): BifrostError;
  prototype: BifrostError;
}

export interface ProtocolErrorConstructor {
  new (code: string, message: string, details?: JsonValue): BifrostError;
  prototype: BifrostError;
}

export interface OperationErrorConstructor {
  new (code: string, message: string, details?: JsonValue, notStarted?: boolean): BifrostError;
  prototype: BifrostError;
}

export interface SerializationErrorConstructor {
  new (message: string, details?: JsonValue): BifrostError;
  prototype: BifrostError;
}

function initBifrostError(
  target: Record<string, unknown>,
  name: string,
  code: string,
  message: string,
  details?: JsonValue,
  notStarted?: boolean
): void {
  target["name"] = name;
  target["message"] = message;
  target["code"] = code;
  target["notStarted"] = notStarted === true;
  if (details !== undefined) target["details"] = details;
  try {
    const sample = new Error(message);
    if (typeof sample.stack === "string") target["stack"] = sample.stack;
  } catch (_error: unknown) {
    // Ignore hosts without Error.stack.
  }
}

function BifrostErrorImpl(
  this: Record<string, unknown>,
  code: string,
  message: string,
  details?: JsonValue,
  notStarted?: boolean
): void {
  initBifrostError(this, "BifrostError", code, message, details, notStarted);
}
BifrostErrorImpl.prototype = Object.create(Error.prototype);
BifrostErrorImpl.prototype.constructor = BifrostErrorImpl;

function ProtocolErrorImpl(
  this: Record<string, unknown>,
  code: string,
  message: string,
  details?: JsonValue
): void {
  initBifrostError(this, "ProtocolError", code, message, details, true);
}
ProtocolErrorImpl.prototype = Object.create(BifrostErrorImpl.prototype);
ProtocolErrorImpl.prototype.constructor = ProtocolErrorImpl;

function OperationErrorImpl(
  this: Record<string, unknown>,
  code: string,
  message: string,
  details?: JsonValue,
  notStarted?: boolean
): void {
  initBifrostError(this, "OperationError", code, message, details, notStarted);
}
OperationErrorImpl.prototype = Object.create(BifrostErrorImpl.prototype);
OperationErrorImpl.prototype.constructor = OperationErrorImpl;

function SerializationErrorImpl(
  this: Record<string, unknown>,
  message: string,
  details?: JsonValue
): void {
  initBifrostError(this, "SerializationError", "JSON_SERIALIZATION_FAILED", message, details, false);
}
SerializationErrorImpl.prototype = Object.create(BifrostErrorImpl.prototype);
SerializationErrorImpl.prototype.constructor = SerializationErrorImpl;

export const BifrostError = BifrostErrorImpl as unknown as BifrostErrorConstructor;
export const ProtocolError = ProtocolErrorImpl as unknown as ProtocolErrorConstructor;
export const OperationError = OperationErrorImpl as unknown as OperationErrorConstructor;
export const SerializationError = SerializationErrorImpl as unknown as SerializationErrorConstructor;
