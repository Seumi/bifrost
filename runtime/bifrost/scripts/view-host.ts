import { OperationError } from "./types.js";

export function resolveView(viewId: string): HostView {
  const view = View.viewById(viewId);
  if (view === null || view.isNull)
    throw new OperationError("VIEW_NOT_FOUND", "Target view was not found", { viewId });
  return view;
}

// uniqueId tracks the view lifetime rather than its name: renamed views stay resolvable, while recreated views with the same name are not confused.
export function resolveViewIdentity(uniqueId: string): HostView {
  for (const window of ImageWindow.windows) {
    if (window.isNull) continue;
    for (const view of [window.mainView, ...window.previews]) {
      if (!view.isNull && view.uniqueId === uniqueId) return view;
    }
  }
  throw new OperationError("VIEW_LIFETIME_ENDED", "Checkpoint view is no longer available", { viewUniqueId: uniqueId });
}
