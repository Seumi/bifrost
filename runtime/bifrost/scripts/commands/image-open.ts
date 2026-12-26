import { defineOperation } from "../operation.js";
import { describeImage } from "../image-host.js";
import { OperationError } from "../types.js";
import { hasOwnKey, rejectUnknownKeys, requireBoolean, requireNonEmptyString, requireString } from "../validators.js";

interface Arguments { path: string; imageId: string; formatHints: string; copy: boolean; visible: boolean; }

export const imageOpen = defineOperation<Arguments>({
  name: "image.open",
  description: "Open an image file with optional identifier, format hints, copy mode, and visibility.",
  argumentSchema: {
    type: "object", required: ["path"], additionalProperties: false,
    properties: { path: { type: "string", minLength: 1 }, imageId: { type: "string" }, formatHints: { type: "string" }, copy: { type: "boolean", default: false }, visible: { type: "boolean", default: true } }
  },
  validator(input) {
    rejectUnknownKeys(input, ["path", "imageId", "formatHints", "copy", "visible"], "arguments");
    return {
      path: requireNonEmptyString(input["path"], "arguments.path"),
      imageId: hasOwnKey(input, "imageId") ? requireString(input["imageId"], "arguments.imageId") : "",
      formatHints: hasOwnKey(input, "formatHints") ? requireString(input["formatHints"], "arguments.formatHints") : "",
      copy: hasOwnKey(input, "copy") ? requireBoolean(input["copy"], "arguments.copy") : false,
      visible: hasOwnKey(input, "visible") ? requireBoolean(input["visible"], "arguments.visible") : true
    };
  },
  executor(args) {
    const opened = ImageWindow.open(args.path, args.imageId, args.formatHints, args.copy);
    if (opened.length === 0) throw new OperationError("IMAGE_OPEN_FAILED", "No image windows were opened", { path: args.path });
    const images = opened.map(describeImage);
    if (args.visible) {
      for (let index = 0; index < opened.length; index += 1) {
        const window = opened[index];
        if (window) window.show();
      }
    }
    return { images };
  }
});
