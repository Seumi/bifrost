import { defineOperation } from "../operation.js";
import { registry } from "../operations.js";
import { PROTOCOL, type JsonObject } from "../types.js";
import { rejectUnknownKeys, toJsonValue } from "../validators.js";

export const runtimeDescribe = defineOperation<Record<string, never>>({
  name: "runtime.describe",
  description: "Return protocol metadata, runtime identity, and all registered operations with their argument schemas.",
  argumentSchema: { type: "object", properties: {}, additionalProperties: false },
  validator(input) {
    rejectUnknownKeys(input, [], "arguments");
    return {};
  },
  executor(_args, context): JsonObject {
    return {
      protocol: PROTOCOL,
      runtime: toJsonValue(context.runtime, "runtime"),
      operations: registry.map((operation) => ({
        name: operation.name,
        description: operation.description,
        arguments: operation.argumentSchema
      }))
    };
  }
});
