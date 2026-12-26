import { isIntegerNumber, mergeObjects } from "./es5.js";
import { OperationError, type JsonObject } from "./types.js";
import { requireNonEmptyString } from "./validators.js";

export const viewIdSchema: JsonObject = { type: "string", minLength: 1 };
export const historyIndexSchema: JsonObject = { type: "integer", minimum: 0, maximum: 4294967295 };

export function requireViewId(value: unknown): string {
  return requireNonEmptyString(value, "arguments.viewId");
}

export function requireHistoryIndex(value: unknown, path: string): number {
  if (!isIntegerNumber(value) || value < 0 || value > 4294967295)
    throw new OperationError("INVALID_ARGUMENTS", path + " must be a uint32 history index", { path });
  return value;
}

export function describeHistory(view: HostView): JsonObject {
  return {
    viewId: view.fullId, viewUniqueId: view.uniqueId,
    position: requireHistoryIndex(view.historyIndex, "view.historyIndex"),
    canUndo: view.canGoBackward, canRedo: view.canGoForward
  };
}

export function seekHistory(view: HostView, position: number): JsonObject {
  const before = view.historyIndex;
  if (before !== position) view.historyIndex = position;
  const after = view.historyIndex;
  if (after !== position)
    throw new OperationError("HISTORY_POSITION_UNREACHED", "Host did not reach the requested history position", { requested: position, before, after });
  return mergeObjects(describeHistory(view), { previousPosition: before, moved: before !== after });
}
