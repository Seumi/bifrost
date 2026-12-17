import { defineOperation } from "../operation.js";
import { historyIndexSchema, requireHistoryIndex, requireViewId, seekHistory, viewIdSchema } from "../history-host.js";
import { resolveView } from "../view-host.js";
import { rejectUnknownKeys } from "../validators.js";

export const historySeek = defineOperation<{ viewId: string; position: number }>({
  name: "history.seek",
  description: "Move the history position via host View.historyIndex and re-read to verify the resulting state.",
  argumentSchema: { type: "object", properties: { viewId: viewIdSchema, position: historyIndexSchema }, required: ["viewId", "position"], additionalProperties: false },
  validator(input) {
    rejectUnknownKeys(input, ["viewId", "position"], "arguments");
    return { viewId: requireViewId(input["viewId"]), position: requireHistoryIndex(input["position"], "arguments.position") };
  },
  executor(args) { return seekHistory(resolveView(args.viewId), args.position); }
});
