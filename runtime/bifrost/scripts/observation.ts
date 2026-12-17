import type { DispatchContext, JsonObject, JsonValue } from "./types.js";
import { messageFromUnknown } from "./validators.js";

/** Records only host-observable state; matching history positions do not imply identical pixels or history branches. */
export function viewState(view: HostView): JsonObject {
  return { viewId: view.fullId, viewUniqueId: view.uniqueId, historyPosition: view.historyIndex };
}

export function observeViews(): JsonObject {
  try {
    const views = ImageWindow.windows.flatMap((window) => window.isNull ? [] :
      [window.mainView, ...window.previews].filter((view) => !view.isNull).map(viewState));
    return { available: true, views };
  } catch (error: unknown) {
    return { available: false, views: [], diagnostic: messageFromUnknown(error) };
  }
}

export function observedEffects(before: JsonObject, after: JsonObject): JsonObject {
  if (!before["available"] || !after["available"]) return { available: false, before, after };
  const prior = before["views"] as JsonObject[], current = after["views"] as JsonObject[];
  const key = (item: JsonObject): JsonValue | undefined => item["viewUniqueId"];
  return {
    available: true,
    created: current.filter((item) => !prior.some((old) => key(old) === key(item))),
    closed: prior.filter((item) => !current.some((now) => key(now) === key(item))),
    changed: current.flatMap((item) => {
      const old = prior.find((previous) => key(previous) === key(item));
      return old && (old["historyPosition"] !== item["historyPosition"] || old["viewId"] !== item["viewId"])
        ? [{ before: old, after: item }] : [];
    }),
    pixelEqualityChecked: false
  };
}

export function provenance(context: DispatchContext): JsonObject {
  return { requestId: context.id, instanceId: context.runtime.instanceId, sessionId: context.runtime.sessionId };
}
