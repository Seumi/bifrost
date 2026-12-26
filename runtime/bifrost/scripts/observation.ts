import { findItem } from "./es5.js";
import type { DispatchContext, JsonObject, JsonValue } from "./types.js";
import { messageFromUnknown } from "./validators.js";

/** Records only host-observable state; matching history positions do not imply identical pixels or history branches. */
export function viewState(view: HostView): JsonObject {
  return { viewId: view.fullId, viewUniqueId: view.uniqueId, historyPosition: view.historyIndex };
}

export function observeViews(): JsonObject {
  try {
    const views: JsonObject[] = [];
    const windows = ImageWindow.windows;
    for (let wi = 0; wi < windows.length; wi += 1) {
      const window = windows[wi];
      if (!window || window.isNull) continue;
      if (!window.mainView.isNull) views.push(viewState(window.mainView));
      const previews = window.previews;
      for (let pi = 0; pi < previews.length; pi += 1) {
        const preview = previews[pi];
        if (preview && !preview.isNull) views.push(viewState(preview));
      }
    }
    return { available: true, views };
  } catch (error: unknown) {
    return { available: false, views: [], diagnostic: messageFromUnknown(error) };
  }
}

export function observedEffects(before: JsonObject, after: JsonObject): JsonObject {
  if (!before["available"] || !after["available"]) return { available: false, before, after };
  const prior = before["views"] as JsonObject[], current = after["views"] as JsonObject[];
  const key = (item: JsonObject): JsonValue | undefined => item["viewUniqueId"];
  const changed: JsonObject[] = [];
  for (let index = 0; index < current.length; index += 1) {
    const item = current[index] as JsonObject;
    const old = findItem(prior, (previous) => key(previous) === key(item));
    if (old && (old["historyPosition"] !== item["historyPosition"] || old["viewId"] !== item["viewId"])) {
      changed.push({ before: old, after: item });
    }
  }
  return {
    available: true,
    created: current.filter((item) => !prior.some((old) => key(old) === key(item))),
    closed: prior.filter((item) => !current.some((now) => key(now) === key(item))),
    changed,
    pixelEqualityChecked: false
  };
}

export function provenance(context: DispatchContext): JsonObject {
  return { requestId: context.id, instanceId: context.runtime.instanceId, sessionId: context.runtime.sessionId };
}
