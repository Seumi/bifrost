import { defineOperation } from "../operation.js";
import { describeImage } from "../image-host.js";
import { rejectUnknownKeys } from "../validators.js";

export const imageList = defineOperation<Record<string, never>>({
  name: "image.list",
  description: "List open image windows, pixel formats, and explicit view identifiers.",
  argumentSchema: { type: "object", properties: {}, additionalProperties: false },
  validator(input) { rejectUnknownKeys(input, [], "arguments"); return {}; },
  executor() { return { images: ImageWindow.windows.filter((window) => !window.isNull).map(describeImage) }; }
});
