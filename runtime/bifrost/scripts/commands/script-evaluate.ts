import { defineOperation } from "../operation.js";
import { OperationError } from "../types.js";
import { rejectUnknownKeys, requireString, structuredErrorFromUnknown } from "../validators.js";

export const scriptEvaluate = defineOperation<{ code: string }>({
  name: "script.evaluate",
  description: "Evaluate arbitrary PJSR source code and return the completion value of the final expression.",
  argumentSchema: { type: "object", properties: { code: { type: "string" } }, required: ["code"], additionalProperties: false },
  validator(input) {
    rejectUnknownKeys(input, ["code"], "arguments");
    return { code: requireString(input["code"], "arguments.code") };
  },
  executor(args) {
    try {
      const indirectEval = eval;
      const value: unknown = indirectEval(args.code);
      // A missing final expression value is still normal execution; distinguish undefined from JSON null explicitly.
      return value === undefined ? { value: null, kind: "undefined" } : { value };
    } catch (error: unknown) {
      throw new OperationError("SCRIPT_EVALUATION_FAILED", "Script evaluation failed", {
        message: structuredErrorFromUnknown(error, "SCRIPT_EVALUATION_FAILED").message
      });
    }
  }
});
