import { defineOperation } from "../operation.js";
import { constructProcess, describeConstants, describeParameters, processIdSchema, validateProcessId } from "../process-host.js";
import { rejectUnknownKeys, requireString } from "../validators.js";

export const processDescribe = defineOperation<{ processId: string }>({
  name: "process.describe",
  description: "Dynamically construct an installed process and inspect its parameters and constructor enum constants without any preset process allowlist.",
  argumentSchema: { type: "object", properties: { processId: processIdSchema }, required: ["processId"], additionalProperties: false },
  validator(input) {
    rejectUnknownKeys(input, ["processId"], "arguments");
    const processId = requireString(input["processId"], "arguments.processId");
    validateProcessId(processId);
    return { processId };
  },
  executor(args) {
    const process = constructProcess(args.processId);
    return {
      processId: args.processId,
      parameters: describeParameters(process),
      constants: describeConstants(process),
    };
  }
});
