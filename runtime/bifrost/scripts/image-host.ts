import { OperationError, type JsonObject } from "./types.js";
import { requireString } from "./validators.js";

export const imageIdSchema: JsonObject = { type: "string", minLength: 1 };

export function requireImageId(value: unknown): string {
  const id = requireString(value, "arguments.imageId");
  if (!id) throw new OperationError("INVALID_ARGUMENTS", "imageId must be non-empty");
  return id;
}

export function resolveImage(imageId: string): HostImageWindow {
  const window = ImageWindow.windowById(imageId);
  if (window === null || window.isNull) throw new OperationError("IMAGE_NOT_FOUND", "Image window was not found", { imageId });
  return window;
}

export function describeImage(window: HostImageWindow): JsonObject {
  if (window.isNull) throw new OperationError("IMAGE_NOT_FOUND", "Image window is no longer available");
  const image = window.mainView.image;
  const id = window.mainView.id;
  const active = ImageWindow.activeWindow;
  return {
    id,
    viewUniqueId: window.mainView.uniqueId,
    historyPosition: window.mainView.historyIndex,
    modified: window.isModified !== undefined && window.isModified !== null ? window.isModified : null,
    visible: window.visible !== undefined && window.visible !== null ? window.visible : null,
    active: active && !active.isNull ? active.mainView.uniqueId === window.mainView.uniqueId : false,
    filePath: window.filePath,
    geometry: { width: image.width, height: image.height, channels: image.numberOfChannels },
    sample: { bits: window.bitsPerSample, floatingPoint: window.isFloatSample, color: image.isColor },
    astrometry: { hasSolution: window.hasAstrometricSolution },
    views: ([
      { id, kind: "main", uniqueId: window.mainView.uniqueId }
    ] as JsonObject[]).concat(
      window.previews.map((view): JsonObject => ({ id: id + "->" + view.id, kind: "preview", uniqueId: view.uniqueId }))
    )
  };
}
