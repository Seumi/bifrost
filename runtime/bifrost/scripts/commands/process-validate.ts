import { defineOperation } from "../operation.js";
import { applyParameters, constructProcess, describeConstants, describeParameters, processIdSchema, validateProcessId } from "../process-host.js";
import type { JsonObject } from "../types.js";
import { hasOwnKey, rejectUnknownKeys, requireJsonObject, requireString } from "../validators.js";

export const processValidate = defineOperation<{ processId: string; parameters: JsonObject }>({
  name: "process.validate",
  description: "Construct a process and validate parameter assignments and host validate() without executing the process.",
  argumentSchema: { type: "object", required: ["processId"], additionalProperties: false,
    properties: { processId: processIdSchema, parameters: { type: "object" } } },
  validator(input) {
    rejectUnknownKeys(input, ["processId", "parameters"], "arguments");
    const processId = requireString(input["processId"], "arguments.processId");
    validateProcessId(processId);
    return { processId, parameters: hasOwnKey(input, "parameters") ? requireJsonObject(input["parameters"], "arguments.parameters") : {} };
  },
  executor(args) {
    const process = constructProcess(args.processId);
    applyParameters(process, args.parameters);
    const validate = process["validate"];
    const hostValid = typeof validate === "function" ? validate.call(process) === true : null;
    return { processId: args.processId, assignmentValid: true, hostValid, processExecuted: false,
      parameters: describeParameters(process), constants: describeConstants(process), targetCompatibilityChecked: false };
  }
});
