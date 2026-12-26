import { defineOperation } from "../operation.js";
import { mergeObjects } from "../es5.js";
import { describeHistory, requireHistoryIndex, requireViewId, viewIdSchema } from "../history-host.js";
import { resolveView } from "../view-host.js";
import { OperationError, type JsonObject } from "../types.js";
import { hasOwnKey, rejectUnknownKeys } from "../validators.js";

export const historyList = defineOperation<{ viewId: string; offset: number; limit: number; sourceLimit: number }>({
  name: "history.list",
  description: "Paginate processes and native source from view.processing without moving history or claiming to enumerate redo branches.",
  argumentSchema: { type: "object", required: ["viewId"], additionalProperties: false,
    properties: { viewId: viewIdSchema, offset: { type: "integer", minimum: 0 }, limit: { type: "integer", minimum: 1, maximum: 100 }, sourceLimit: { type: "integer", minimum: 0, maximum: 65536 } } },
  validator(input) {
    rejectUnknownKeys(input, ["viewId", "offset", "limit", "sourceLimit"], "arguments");
    const number = (key: string, fallback: number) => hasOwnKey(input, key) ? requireHistoryIndex(input[key], "arguments." + key) : fallback;
    const offset = number("offset", 0), limit = number("limit", 10), sourceLimit = number("sourceLimit", 4096);
    if (limit < 1 || limit > 100 || sourceLimit > 65536) throw new OperationError("INVALID_ARGUMENTS", "History page limits are out of range");
    return { viewId: requireViewId(input["viewId"]), offset, limit, sourceLimit };
  },
  executor(args) {
    const view = resolveView(args.viewId), history = view.processing;
    const entries: JsonObject[] = [];
    const end = Math.min(history.length, args.offset + args.limit);
    for (let index = args.offset; index < end; ++index) {
      const process = history.at(index);
      const source = args.sourceLimit > 0 ? process.toSource() : "";
      entries.push({ containerIndex: index, processId: process.processId(), source: source.slice(0, args.sourceLimit),
        sourceIncluded: args.sourceLimit > 0, sourceTruncated: source.length > args.sourceLimit });
    }
    return mergeObjects(describeHistory(view), { scope: "view.processing", entries, totalEntries: history.length,
      nextOffset: end < history.length ? end : null, redoEnumerated: false, containerIndexIsHistoryPosition: false });
  }
});
