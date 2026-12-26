import { OperationError } from "./types.js";

export function resolveView(viewId: string): HostView {
  const view = View.viewById(viewId);
  if (view === null || view.isNull)
    throw new OperationError("VIEW_NOT_FOUND", "Target view was not found", { viewId });
  return view;
}

// uniqueId tracks the view lifetime rather than its name: renamed views stay resolvable, while recreated views with the same name are not confused.
export function resolveViewIdentity(uniqueId: string): HostView {
  const windows = ImageWindow.windows;
  for (let wi = 0; wi < windows.length; wi += 1) {
    const window = windows[wi];
    if (!window || window.isNull) continue;
    if (!window.mainView.isNull && window.mainView.uniqueId === uniqueId) return window.mainView;
    const previews = window.previews;
    for (let pi = 0; pi < previews.length; pi += 1) {
      const preview = previews[pi];
      if (preview && !preview.isNull && preview.uniqueId === uniqueId) return preview;
    }
  }
  throw new OperationError("VIEW_LIFETIME_ENDED", "Checkpoint view is no longer available", { viewUniqueId: uniqueId });
}
