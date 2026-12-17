import { defineOperation } from "../operation.js";
import { imageIdSchema, requireImageId, resolveImage } from "../image-host.js";
import { OperationError } from "../types.js";
import { hasOwnKey, rejectUnknownKeys, requireBoolean } from "../validators.js";

interface Arguments { imageId: string; discardUnsavedChanges: boolean; }

export const imageClose = defineOperation<Arguments>({
  name: "image.close",
  description: "Close the specified image window; discarding unsaved changes must be requested explicitly.",
  argumentSchema: {
    type: "object", required: ["imageId"], additionalProperties: false,
    properties: { imageId: imageIdSchema, discardUnsavedChanges: { type: "boolean", default: false } }
  },
  validator(input) {
    rejectUnknownKeys(input, ["imageId", "discardUnsavedChanges"], "arguments");
    return {
      imageId: requireImageId(input["imageId"]),
      discardUnsavedChanges: hasOwnKey(input, "discardUnsavedChanges") ? requireBoolean(input["discardUnsavedChanges"], "arguments.discardUnsavedChanges") : false
    };
  },
  executor(args) {
    const window = resolveImage(args.imageId);
    let decision: number | null = null;
    if (args.discardUnsavedChanges) window.forceClose();
    else decision = window.close();
    // Verify closure with a fresh lookup instead of relying on StdButton constants or a cached window wrapper.
    const remaining = ImageWindow.windowById(args.imageId);
    if (remaining !== null && !remaining.isNull)
      throw new OperationError("IMAGE_CLOSE_INCOMPLETE", "Image window remains open", { imageId: args.imageId, decision });
    return { imageId: args.imageId, closed: true, discarded: args.discardUnsavedChanges };
  }
});
