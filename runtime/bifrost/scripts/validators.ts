import { isFiniteNumber } from "./es5.js";
import { BifrostError, PROTOCOL, ProtocolError, SerializationError, type BifrostResponse, type Execution, type JsonObject, type JsonValue, type Outcome, type RequestEnvelope } from "./types.js";

const ID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;
const C_IDENTIFIER_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*$/;
const FORBIDDEN_KEYS = ["__proto__", "prototype", "constructor"];
const hasOwn = Object.prototype.hasOwnProperty;

export function isRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

export function hasOwnKey(value: Record<string, unknown>, key: string): boolean {
  return hasOwn.call(value, key);
}

export function isValidId(value: unknown): value is string {
  return typeof value === "string" && ID_PATTERN.test(value);
}

export function isSafeIdentifier(value: string): boolean {
  return C_IDENTIFIER_PATTERN.test(value);
}

export function isForbiddenKey(key: string): boolean {
  return FORBIDDEN_KEYS.indexOf(key) !== -1;
}

export function requireJsonObject(value: unknown, path: string): JsonObject {
  if (!isRecord(value)) {
    throw new ProtocolError("INVALID_ARGUMENTS", path + " must be a JSON object", { path });
  }
  return toJsonObject(value, path);
}

export function requireString(value: unknown, path: string): string {
  if (typeof value !== "string") {
    throw new ProtocolError("INVALID_ARGUMENTS", path + " must be a string", { path });
  }
  return value;
}

export function requireBoolean(value: unknown, path: string): boolean {
  if (typeof value !== "boolean") throw new ProtocolError("INVALID_ARGUMENTS", path + " must be a boolean", { path });
  return value;
}

export function requireNonEmptyString(value: unknown, path: string): string {
  const text = requireString(value, path);
  if (!text) throw new ProtocolError("INVALID_ARGUMENTS", path + " must be non-empty", { path });
  return text;
}

export function rejectUnknownKeys(value: Record<string, unknown>, allowed: readonly string[], path: string): void {
  const keys = Object.keys(value);
  for (let index = 0; index < keys.length; index += 1) {
    const key = keys[index] as string;
    if (allowed.indexOf(key) === -1) {
      throw new ProtocolError("INVALID_ARGUMENTS", path + " has unsupported field " + key, { path, field: key });
    }
  }
}

export function parseRequest(source: string, contextId: string, sessionId: string): RequestEnvelope {
  let parsed: unknown;
  try {
    parsed = JSON.parse(source) as unknown;
  } catch (error: unknown) {
    throw new ProtocolError("INVALID_JSON", "Request is not valid JSON", { message: messageFromUnknown(error) });
  }

  if (!isRecord(parsed)) {
    throw new ProtocolError("INVALID_REQUEST", "Request envelope must be a JSON object");
  }

  const protocol = parsed["protocol"];
  if (protocol !== PROTOCOL) {
    throw new ProtocolError("PROTOCOL_MISMATCH", "Request protocol must be " + PROTOCOL, { received: typeof protocol === "string" ? protocol : null });
  }

  const id = parsed["id"];
  if (!isValidId(id)) {
    throw new ProtocolError("INVALID_ID", "Request id must be 1-128 ASCII letters, digits, underscore or hyphen");
  }
  if (id !== contextId) {
    throw new ProtocolError("ID_MISMATCH", "Request id must match dispatch context id", { requestId: id, contextId });
  }

  const operation = parsed["operation"];
  if (typeof operation !== "string" || operation.length === 0) {
    throw new ProtocolError("INVALID_OPERATION", "Request operation must be a non-empty string");
  }

  rejectUnknownKeys(parsed, ["type", "protocol", "id", "operation", "sessionId", "arguments"], "request");
  if (hasOwnKey(parsed, "type") && parsed["type"] !== "request") {
    throw new ProtocolError("INVALID_REQUEST", "Request frame type must be 'request'");
  }
  const requestedSession = parsed["sessionId"];
  if (operation !== "runtime.describe" || hasOwnKey(parsed, "sessionId")) {
    if (typeof requestedSession !== "string" || !/^[a-f0-9]{32}$/.test(requestedSession))
      throw new ProtocolError("SESSION_REQUIRED", "Request must name the runtime session");
    if (requestedSession !== sessionId)
      throw new ProtocolError("SESSION_MISMATCH", "Request belongs to a different runtime session");
  }
  const args = requireJsonObject(parsed["arguments"], "arguments");
  return typeof requestedSession === "string"
    ? { protocol: PROTOCOL, id, operation, sessionId: requestedSession, arguments: args }
    : { protocol: PROTOCOL, id, operation, arguments: args };
}

export function makeResponse(id: string, outcome: Outcome, execution: Execution, body: { data?: JsonValue; error?: BifrostError }): BifrostResponse {
  if (outcome === "succeeded") {
    if (execution !== "finished") throw new BifrostError("INVALID_OUTCOME", "Success requires finished execution");
    return { protocol: PROTOCOL, id, outcome, execution, data: body.data === undefined ? null : body.data };
  }
  const error = body.error ?? new BifrostError("INTERNAL_ERROR", "Operation failed without structured error");
  let safeDetails: JsonValue | undefined;
  if (error.details !== undefined) {
    try {
      safeDetails = toJsonValue(error.details, "error.details");
    } catch (_error: unknown) {
      safeDetails = { unserializable: messageFromUnknown(error.details) };
    }
  }
  const responseError = safeDetails === undefined
    ? { code: error.code, message: error.message }
    : { code: error.code, message: error.message, details: safeDetails };
  if (outcome === "unknown") {
    if (execution !== "started" || error.code !== "UNKNOWN_OUTCOME") throw new BifrostError("INVALID_OUTCOME", "Unknown requires uncertain started execution");
    return { protocol: PROTOCOL, id, outcome, execution, error: responseError };
  }
  if (execution === "started") throw new BifrostError("INVALID_OUTCOME", "Failure must describe a completed attempt or non-execution");
  return { protocol: PROTOCOL, id, outcome, execution, error: responseError };
}

export function responseToText(response: BifrostResponse): string {
  const jsonReady = toJsonValue(response, "response");
  return JSON.stringify(jsonReady);
}

export function toJsonObject(value: Record<string, unknown>, path: string): JsonObject {
  const converted = toJsonValue(value, path);
  if (!isJsonObject(converted)) {
    throw new SerializationError(path + " must be a JSON object", { path });
  }
  return converted;
}

const MAX_JSON_DEPTH = 64;

export function toJsonValue(value: unknown, path: string): JsonValue {
  return toJsonValueInner(value, path, [], 0);
}

function toJsonValueInner(value: unknown, path: string, seen: unknown[], depth: number): JsonValue {
  if (depth > MAX_JSON_DEPTH) {
    throw new SerializationError(path + " exceeds maximum JSON nesting depth (" + String(MAX_JSON_DEPTH) + ")", { path });
  }
  if (value === null) return null;
  const valueType = typeof value;
  if (typeof value === "string" || typeof value === "boolean") return value;
  if (typeof value === "number") {
    if (!isFiniteNumber(value)) throw new SerializationError(path + " must be a finite number", { path });
    return value;
  }
  if (valueType === "undefined" || valueType === "function" || valueType === "symbol" || valueType === "bigint") {
    throw new SerializationError(path + " is not JSON-serializable", { path, type: valueType });
  }
  if (typeof value !== "object") {
    throw new SerializationError(path + " is not JSON-serializable", { path, type: valueType });
  }
  if (seen.indexOf(value) !== -1) {
    throw new SerializationError(path + " contains a circular reference", { path });
  }
  seen.push(value);
  try {
    if (Array.isArray(value)) {
      const result: JsonValue[] = [];
      for (let index = 0; index < value.length; index += 1) {
        result.push(toJsonValueInner(value[index], path + "[" + String(index) + "]", seen, depth + 1));
      }
      return result;
    }
    if (!isRecord(value)) {
      throw new SerializationError(path + " must be a plain JSON object", { path });
    }
    // JSON data may contain arbitrary field names; a null-prototype container prevents __proto__ assignment side effects.
    const result = Object.create(null) as JsonObject;
    const keys = Object.keys(value);
    for (let index = 0; index < keys.length; index += 1) {
      const key = keys[index] as string;
      result[key] = toJsonValueInner(value[key], path + "." + key, seen, depth + 1);
    }
    return result;
  } finally {
    seen.pop();
  }
}

export function isJsonObject(value: JsonValue): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function messageFromUnknown(error: unknown): string {
  try {
    if (error instanceof Error && typeof error.message === "string") return error.message;
    return String(error);
  } catch (_formatError: unknown) {
    return "Thrown value could not be formatted";
  }
}

export function structuredErrorFromUnknown(error: unknown, fallbackCode: string): BifrostError {
  if (error instanceof BifrostError) return error;
  return new BifrostError(fallbackCode, messageFromUnknown(error));
}

export function isResponseEnvelope(value: unknown, expectedId: string): value is BifrostResponse {
  try {
    if (!isRecord(value)) return false;
    if (value["protocol"] !== PROTOCOL) return false;
    if (value["id"] !== expectedId || !isValidId(value["id"])) return false;
    const outcome = value["outcome"];
    const execution = value["execution"];
    if (outcome !== "succeeded" && outcome !== "failed" && outcome !== "unknown") return false;
    if (execution !== "not_started" && execution !== "started" && execution !== "finished") return false;
    rejectUnknownKeys(value, ["protocol", "id", "outcome", "execution", "data", "error"], "response");
    if (outcome === "succeeded") {
      if (execution !== "finished" || !hasOwnKey(value, "data") || hasOwnKey(value, "error")) return false;
      toJsonValue(value["data"], "data");
      return true;
    }
    if (!hasOwnKey(value, "error") || hasOwnKey(value, "data")) return false;
    const error = value["error"];
    if (!isRecord(error)) return false;
    if (typeof error["code"] !== "string" || error["code"].length === 0) return false;
    if (typeof error["message"] !== "string") return false;
    if (outcome === "unknown" && (execution !== "started" || error["code"] !== "UNKNOWN_OUTCOME")) return false;
    if (outcome === "failed" && execution === "started") return false;
    rejectUnknownKeys(error, ["code", "message", "details"], "error");
    if (hasOwnKey(error, "details")) toJsonValue(error["details"], "error.details");
    return true;
  } catch (_error: unknown) {
    return false;
  }
}
