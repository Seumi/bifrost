import { contains, isFiniteNumber } from "./es5.js";
import { OperationError, type JsonObject, type JsonValue } from "./types.js";
import { resolveView } from "./view-host.js";
import { isForbiddenKey, isSafeIdentifier, structuredErrorFromUnknown, toJsonValue } from "./validators.js";

export const processIdSchema: JsonObject = { type: "string", pattern: "^[A-Za-z_][A-Za-z0-9_]*$" };

export function validateProcessId(processId: string): void {
  if (!isSafeIdentifier(processId)) throw new OperationError("INVALID_PROCESS_ID", "processId must be a C identifier");
}

const NON_PROCESS_HOST_GLOBALS: readonly string[] = [
  "ImageWindow", "View", "Image", "Dialog", "Control", "Bitmap", "Graphics",
  "File", "FileFormat", "FileFormatInstance", "FITSKeyword", "Rect", "Point",
  "Font", "Pen", "Brush", "Matrix", "Vector", "ByteArray", "Timer",
  "ExternalProcess", "NetworkTransfer", "Crypto", "CryptographicHash",
];

const SKIP_CONSTRUCTOR_KEYS: readonly string[] = [
  "length", "name", "prototype", "arguments", "caller", "__proto__", "constructor",
];

export function constructProcess(processId: string): Record<string, unknown> {
  validateProcessId(processId);
  if (contains(NON_PROCESS_HOST_GLOBALS, processId)) {
    throw new OperationError("INVALID_PROCESS_INSTANCE", "Target identifier is a host utility class, not a PixInsight process", { processId });
  }
  let constructorValue: unknown;
  try {
    const indirectEval = eval;
    constructorValue = indirectEval(processId);
  } catch (_error: unknown) {
    throw new OperationError("PROCESS_NOT_AVAILABLE", "Process constructor is not available", { processId });
  }
  if (typeof constructorValue !== "function") throw new OperationError("PROCESS_NOT_AVAILABLE", "Process constructor is not available", { processId });
  let instance: unknown;
  try {
    instance = new (constructorValue as { new (): unknown })();
  } catch (error: unknown) {
    throw new OperationError("PROCESS_CONSTRUCTION_FAILED", "Process construction failed", { processId, message: structuredErrorFromUnknown(error, "PROCESS_CONSTRUCTION_FAILED").message });
  }
  // Host process instances carry their own prototype; do not reject them with a plain-JSON-object check.
  if (typeof instance !== "object" || instance === null || Array.isArray(instance))
    throw new OperationError("INVALID_PROCESS_INSTANCE", "Process constructor did not return an instance", { processId });
  const process = instance as Record<string, unknown>;
  if (typeof process["executeOn"] !== "function" && typeof process["executeGlobal"] !== "function")
    throw new OperationError("INVALID_PROCESS_INSTANCE", "Instance does not provide a process execution interface", { processId });
  return process;
}

export function describeConstants(process: Record<string, unknown>): Record<string, JsonValue> {
  const constants: Record<string, JsonValue> = {};
  const ctor = process["constructor"] as Record<string, unknown> | undefined;
  if (!ctor || (typeof ctor !== "function" && typeof ctor !== "object")) return constants;
  let keys: string[] = [];
  try {
    keys = Object.getOwnPropertyNames(ctor);
  } catch (_error: unknown) {
    return constants;
  }
  for (let index = 0; index < keys.length; index += 1) {
    const key = keys[index] as string;
    if (contains(SKIP_CONSTRUCTOR_KEYS, key) || isForbiddenKey(key)) continue;
    try {
      const value = ctor[key];
      if (isFiniteNumber(value)) constants[key] = value;
      else if (typeof value === "string" || typeof value === "boolean") constants[key] = value;
    } catch (_error: unknown) {
      // Ignore restricted host static properties.
    }
  }
  return constants;
}

export function describeParameters(process: Record<string, unknown>): JsonValue[] {
  const result: JsonValue[] = [];
  for (const name in process) {
    if (isForbiddenKey(name)) continue;
    let value: unknown;
    try {
      value = process[name];
    } catch (_error: unknown) {
      result.push({ name, serializable: false, valueType: "unreadable" });
      continue;
    }
    if (typeof value === "function") continue;
    try {
      result.push({ name, value: toJsonValue(value, "parameters." + name), serializable: true,
        valueType: Array.isArray(value) ? "array" : value === null ? "null" : typeof value,
        constraints: null, constraintsKnown: false });
    } catch (_error: unknown) {
      // Preserve metadata for non-serializable host values without failing the entire reflection request.
      result.push({ name, serializable: false, valueType: typeof value });
    }
  }
  return result;
}

export function applyParameters(process: Record<string, unknown>, parameters: JsonObject): void {
  const names = Object.keys(parameters);
  for (let index = 0; index < names.length; index += 1) {
    const name = names[index] as string;
    if (isForbiddenKey(name) || !(name in process) || typeof process[name] === "function")
      throw new OperationError("UNKNOWN_PROCESS_PARAMETER", "Process parameter is not settable", { parameter: name });
  }
  for (let index = 0; index < names.length; index += 1) {
    const name = names[index] as string;
    try { process[name] = parameters[name]; }
    catch (error: unknown) {
      throw new OperationError("PARAMETER_ASSIGNMENT_FAILED", "Process parameter assignment failed", { parameter: name, message: structuredErrorFromUnknown(error, "PARAMETER_ASSIGNMENT_FAILED").message });
    }
  }
}

export function executeView(process: Record<string, unknown>, viewId: string): void {
  const method = process["executeOn"];
  if (typeof method !== "function") throw new OperationError("PROCESS_TARGET_UNSUPPORTED", "Process does not provide executeOn");
  const view = resolveView(viewId);
  const result: unknown = method.call(process, view);
  if (result !== true) {
    const validate = process["validate"];
    let hostValid: boolean | null = null;
    if (typeof validate === "function") {
      try { hostValid = validate.call(process) === true; } catch (_error: unknown) { hostValid = false; }
    }
    throw new OperationError("PROCESS_EXECUTION_FAILED",
      "Process executeOn returned false (check PixInsight Console for parser/parameter details)",
      { viewId, hostValid });
  }
}

export function executeGlobal(process: Record<string, unknown>): void {
  const method = process["executeGlobal"];
  if (typeof method !== "function") throw new OperationError("PROCESS_TARGET_UNSUPPORTED", "Process does not provide executeGlobal");
  const result: unknown = method.call(process);
  if (result !== true) {
    const validate = process["validate"];
    let hostValid: boolean | null = null;
    if (typeof validate === "function") {
      try { hostValid = validate.call(process) === true; } catch (_error: unknown) { hostValid = false; }
    }
    throw new OperationError("PROCESS_EXECUTION_FAILED",
      "Process executeGlobal returned false (check PixInsight Console for parser/parameter details)",
      { hostValid });
  }
}
