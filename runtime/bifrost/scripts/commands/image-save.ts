import { defineOperation } from "../operation.js";
import { mergeObjects } from "../es5.js";
import { imageIdSchema, requireImageId, resolveImage } from "../image-host.js";
import { OperationError } from "../types.js";
import { hasOwnKey, rejectUnknownKeys, requireBoolean, requireNonEmptyString, requireString } from "../validators.js";
import { provenance, viewState } from "../observation.js";

interface Arguments { imageId: string; path: string; overwrite: boolean; strict: boolean; formatHints: string; }

export const imageSave = defineOperation<Arguments>({
  name: "image.save",
  description: "Save a complete image window with explicit overwrite, strict mode, and format hints.",
  argumentSchema: {
    type: "object", required: ["imageId", "path"], additionalProperties: false,
    properties: { imageId: imageIdSchema, path: { type: "string", minLength: 1 }, overwrite: { type: "boolean", default: false }, strict: { type: "boolean", default: true }, formatHints: { type: "string" } }
  },
  validator(input) {
    rejectUnknownKeys(input, ["imageId", "path", "overwrite", "strict", "formatHints"], "arguments");
    const path = requireNonEmptyString(input["path"], "arguments.path");
    return {
      imageId: requireImageId(input["imageId"]), path,
      overwrite: hasOwnKey(input, "overwrite") ? requireBoolean(input["overwrite"], "arguments.overwrite") : false,
      strict: hasOwnKey(input, "strict") ? requireBoolean(input["strict"], "arguments.strict") : true,
      formatHints: hasOwnKey(input, "formatHints") ? requireString(input["formatHints"], "arguments.formatHints") : /\.xisf$/i.test(path) ? "compression-codec zlib+sh" : ""
    };
  },
  executor(args, context) {
    const window = resolveImage(args.imageId);
    const source = mergeObjects(viewState(window.mainView), provenance(context));
    if (File.exists(args.path) && !args.overwrite)
      throw new OperationError("DESTINATION_EXISTS", "Destination exists; overwrite must be explicit", { path: args.path }, true);
    // Always pass format hints explicitly; overwrite semantics are request-driven without opening an SDK overwrite prompt.
    const saved = window.saveAs(args.path, false, false, args.strict, false, args.formatHints);
    if (saved !== true) throw new OperationError("IMAGE_SAVE_FAILED", "Image saveAs did not report success", { path: args.path });
    return { imageId: args.imageId, path: args.path, saved: true, formatHints: args.formatHints, source, pixelEqualityChecked: false };
  }
});
