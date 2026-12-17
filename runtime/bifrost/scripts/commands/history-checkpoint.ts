import { defineOperation } from "../operation.js";
import { requireHistoryIndex, requireViewId, viewIdSchema } from "../history-host.js";
import { resolveView } from "../view-host.js";
import { rejectUnknownKeys } from "../validators.js";

export const historyCheckpoint = defineOperation<{ viewId: string }>({
  name: "history.checkpoint",
  description: "Create a session-scoped history position bookmark without copying pixels or guaranteeing a fixed history branch.",
  argumentSchema: { type: "object", properties: { viewId: viewIdSchema }, required: ["viewId"], additionalProperties: false },
  validator(input) { rejectUnknownKeys(input, ["viewId"], "arguments"); return { viewId: requireViewId(input["viewId"]) }; },
  executor(args, context) {
    const view = resolveView(args.viewId);
    return {
      checkpoint: {
        kind: "history-position", sessionId: context.runtime.sessionId,
        viewId: view.fullId, viewUniqueId: view.uniqueId, position: requireHistoryIndex(view.historyIndex, "view.historyIndex")
      },
      pixelSnapshot: false, branchVerified: false
    };
  }
});
