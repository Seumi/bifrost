import { defineOperation } from "../operation.js";
import { mergeObjects } from "../es5.js";
import { historyIndexSchema, requireHistoryIndex, seekHistory, viewIdSchema } from "../history-host.js";
import { OperationError } from "../types.js";
import { resolveViewIdentity } from "../view-host.js";
import { rejectUnknownKeys, requireJsonObject, requireNonEmptyString } from "../validators.js";

interface Checkpoint { kind: "history-position"; sessionId: string; viewId: string; viewUniqueId: string; position: number; }

export const historyRestore = defineOperation<{ checkpoint: Checkpoint }>({
  name: "history.restore",
  description: "Locate a view by lifetime uniqueId and seek to the bookmarked position, allowing renames while rejecting same-name recreations.",
  argumentSchema: {
    type: "object", required: ["checkpoint"], additionalProperties: false,
    properties: { checkpoint: {
      type: "object", required: ["kind", "sessionId", "viewId", "viewUniqueId", "position"], additionalProperties: false,
      properties: { kind: { const: "history-position" }, sessionId: { type: "string", pattern: "^[a-f0-9]{32}$" }, viewId: viewIdSchema, viewUniqueId: { type: "string", minLength: 1 }, position: historyIndexSchema }
    } }
  },
  validator(input) {
    rejectUnknownKeys(input, ["checkpoint"], "arguments");
    const value = requireJsonObject(input["checkpoint"], "arguments.checkpoint");
    rejectUnknownKeys(value, ["kind", "sessionId", "viewId", "viewUniqueId", "position"], "arguments.checkpoint");
    if (value["kind"] !== "history-position") throw new OperationError("INVALID_ARGUMENTS", "Checkpoint kind must be history-position");
    const sessionId = requireNonEmptyString(value["sessionId"], "arguments.checkpoint.sessionId");
    if (!/^[a-f0-9]{32}$/.test(sessionId)) throw new OperationError("INVALID_ARGUMENTS", "Invalid checkpoint session identifier");
    return { checkpoint: {
      kind: "history-position", sessionId,
      viewId: requireNonEmptyString(value["viewId"], "arguments.checkpoint.viewId"),
      viewUniqueId: requireNonEmptyString(value["viewUniqueId"], "arguments.checkpoint.viewUniqueId"),
      position: requireHistoryIndex(value["position"], "arguments.checkpoint.position")
    } };
  },
  executor(args, context) {
    if (args.checkpoint.sessionId !== context.runtime.sessionId)
      throw new OperationError("CHECKPOINT_SESSION_MISMATCH", "Checkpoint belongs to a different runtime session");
    const view = resolveViewIdentity(args.checkpoint.viewUniqueId);
    return mergeObjects(seekHistory(view, args.checkpoint.position), { checkpointKind: "history-position", pixelSnapshot: false, branchVerified: false });
  }
});
