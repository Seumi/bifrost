import { defineOperation } from "../operation.js";
import { mergeObjects } from "../es5.js";
import { describeImage, imageIdSchema, requireImageId, resolveImage } from "../image-host.js";
import { hasOwnKey, rejectUnknownKeys, requireNonEmptyString, toJsonValue } from "../validators.js";
import { OperationError, type JsonObject } from "../types.js";

export const imageDescribe = defineOperation<{ imageId: string; propertyIds: string[] }>({
  name: "image.describe",
  description: "Read metadata for the specified image window without relying on the active window.",
  argumentSchema: { type: "object", properties: { imageId: imageIdSchema,
    propertyIds: { type: "array", items: { type: "string" }, maxItems: 100 } }, required: ["imageId"], additionalProperties: false },
  validator(input) {
    rejectUnknownKeys(input, ["imageId", "propertyIds"], "arguments");
    const ids = hasOwnKey(input, "propertyIds") ? input["propertyIds"] : [];
    if (!Array.isArray(ids) || ids.length > 100) throw new OperationError("INVALID_ARGUMENTS", "propertyIds must be an array of at most 100 identifiers");
    return { imageId: requireImageId(input["imageId"]), propertyIds: ids.map((id) => requireNonEmptyString(id, "propertyIds[]")) };
  },
  executor(args) {
    const window = resolveImage(args.imageId), view = window.mainView;
    const properties = args.propertyIds.map((id): JsonObject => {
      try { return { id, value: toJsonValue(view.propertyValue(id), "property." + id), readable: true }; }
      catch (error: unknown) { return { id, readable: false, diagnostic: String(error) }; }
    });
    return mergeObjects(describeImage(window), { stf: toJsonValue(view.stf, "stf"), propertyIds: view.properties, properties });
  }
});
