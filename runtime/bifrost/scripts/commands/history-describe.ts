import { defineOperation } from "../operation.js";
import { describeHistory, requireViewId, viewIdSchema } from "../history-host.js";
import { resolveView } from "../view-host.js";
import { rejectUnknownKeys } from "../validators.js";

export const historyDescribe = defineOperation<{ viewId: string }>({
  name: "history.describe",
  description: "Read the history position and backward/forward navigation state of an explicit view without inferring total history length.",
  argumentSchema: { type: "object", properties: { viewId: viewIdSchema }, required: ["viewId"], additionalProperties: false },
  validator(input) { rejectUnknownKeys(input, ["viewId"], "arguments"); return { viewId: requireViewId(input["viewId"]) }; },
  executor(args) { return describeHistory(resolveView(args.viewId)); }
});
