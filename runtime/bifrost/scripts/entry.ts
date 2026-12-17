import { getOperation, registry } from "./operations.js";
import type { RegisteredOperation } from "./operation.js";
import { OperationError, PROTOCOL, ProtocolError, type BifrostResponse, type DispatchContext } from "./types.js";
import { isResponseEnvelope, makeResponse, parseRequest, responseToText, structuredErrorFromUnknown, toJsonValue } from "./validators.js";

export type { DispatchContext } from "./types.js";

export const protocolId = PROTOCOL;
export const operationNames = registry.map((operation) => operation.name);

/** Primary zero-disk bifrost/2 entry point: executes a request and returns the serialized JSON response in memory. */
export function dispatchJson(source: string, context: DispatchContext): string {
  return responseToText(runDispatch(source, context));
}

/** Compatibility helper for file-based PJSR unit tests when context.receiptPath is provided. */
export function dispatch(source: string, context: DispatchContext): void {
  const text = dispatchJson(source, context);
  if (!context.receiptPath) throw new OperationError("MISSING_RECEIPT_PATH", "receiptPath is required for file-based dispatch");
  const temporaryPath = context.receiptPath + ".tmp-" + context.id + "-" + String(Date.now());
  File.writeTextFile(temporaryPath, text);
  File.move(temporaryPath, context.receiptPath);
}

export function isResponse(source: string, id: string): boolean {
  try {
    const parsed = JSON.parse(source) as unknown;
    return isResponseEnvelope(parsed, id);
  } catch (_error: unknown) {
    return false;
  }
}

function runDispatch(source: string, context: DispatchContext): BifrostResponse {
  let operation: RegisteredOperation;
  let args: unknown;
  try {
    const request = parseRequest(source, context.id, context.runtime.sessionId);
    const selected = getOperation(request.operation);
    if (!selected) throw new ProtocolError("UNKNOWN_OPERATION", "Operation is not registered", { operation: request.operation });
    operation = selected;
    args = operation.validator(request.arguments);
  } catch (error: unknown) {
    return makeResponse(context.id, "failed", "not_started", {
      error: structuredErrorFromUnknown(error, "INVALID_REQUEST"),
    });
  }

  // Keep execution and response construction outside the not_started catch block so formatting failures cannot downgrade execution certainty.
  try {
    const result = operation.executor(args, context);
    return makeResponse(context.id, "succeeded", "finished", { data: toJsonValue(result, "data") });
  } catch (error: unknown) {
    const structured = structuredErrorFromUnknown(error, "OPERATION_FAILED");
    const execution = structured.notStarted ? "not_started" : "finished";
    return makeResponse(context.id, "failed", execution, {
      error: structured,
    });
  }
}
