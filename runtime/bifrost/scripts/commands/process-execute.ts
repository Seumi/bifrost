import { defineOperation } from "../operation.js";
import { applyParameters, constructProcess, executeGlobal, executeView, processIdSchema, validateProcessId } from "../process-host.js";
import { resolveView } from "../view-host.js";
import { OperationError, type JsonObject } from "../types.js";
import { hasOwnKey, isForbiddenKey, isRecord, rejectUnknownKeys, requireJsonObject, requireString, structuredErrorFromUnknown } from "../validators.js";
import { observeViews, observedEffects, provenance } from "../observation.js";

type Target = { kind: "view"; viewId: string } | { kind: "global" };
interface Arguments { processId: string; parameters: JsonObject; target: Target; }

export const processExecute = defineOperation<Arguments>({
  name: "process.execute",
  description: "Configure process parameters and execute on an explicit view or global target.",
  argumentSchema: {
    type: "object", required: ["processId", "target"], additionalProperties: false,
    properties: {
      processId: processIdSchema,
      parameters: { type: "object", propertyNames: { not: { enum: ["__proto__", "prototype", "constructor"] } } },
      target: { oneOf: [
        { type: "object", properties: { kind: { const: "view" }, viewId: { type: "string", minLength: 1 } }, required: ["kind", "viewId"], additionalProperties: false },
        { type: "object", properties: { kind: { const: "global" } }, required: ["kind"], additionalProperties: false }
      ] }
    }
  },
  validator(input) {
    rejectUnknownKeys(input, ["processId", "parameters", "target"], "arguments");
    const processId = requireString(input["processId"], "arguments.processId");
    validateProcessId(processId);
    const parameters = hasOwnKey(input, "parameters") ? requireJsonObject(input["parameters"], "arguments.parameters") : {};
    const paramNames = Object.keys(parameters);
    for (let index = 0; index < paramNames.length; index += 1) {
      const name = paramNames[index] as string;
      if (isForbiddenKey(name)) throw new OperationError("FORBIDDEN_KEY", "Unsafe parameter key", { parameter: name });
    }
    return { processId, parameters, target: parseTarget(input["target"]) };
  },
  executor(args, context) {
    const before = observeViews(), started = Date.now();
    let phase = "prepare";
    try {
      const process = constructProcess(args.processId);
      applyParameters(process, args.parameters);
      if (args.target.kind === "view") {
        if (typeof process["executeOn"] !== "function") throw new OperationError("PROCESS_TARGET_UNSUPPORTED", "Process does not provide executeOn");
        resolveView(args.target.viewId);
      } else if (typeof process["executeGlobal"] !== "function") {
        throw new OperationError("PROCESS_TARGET_UNSUPPORTED", "Process does not provide executeGlobal");
      }
      phase = "execute";
      if (args.target.kind === "view") executeView(process, args.target.viewId);
      else executeGlobal(process);
      return { processId: args.processId, executed: true, target: args.target,
        durationMs: Date.now() - started, provenance: provenance(context), effects: observedEffects(before, observeViews()) };
    } catch (error: unknown) {
      const failure = structuredErrorFromUnknown(error, "PROCESS_EXECUTION_FAILED");
      throw new OperationError(failure.code, failure.message, { cause: failure.details ?? null, phase,
        durationMs: Date.now() - started, provenance: provenance(context), effects: observedEffects(before, observeViews()) },
        phase === "prepare");
    }
  }
});

function parseTarget(value: unknown): Target {
  if (!isRecord(value)) throw new OperationError("INVALID_ARGUMENTS", "arguments.target must be a JSON object");
  if (value["kind"] === "global") {
    rejectUnknownKeys(value, ["kind"], "arguments.target");
    return { kind: "global" };
  }
  if (value["kind"] === "view") {
    rejectUnknownKeys(value, ["kind", "viewId"], "arguments.target");
    const viewId = requireString(value["viewId"], "arguments.target.viewId");
    if (!viewId) throw new OperationError("INVALID_ARGUMENTS", "viewId must be non-empty");
    return { kind: "view", viewId };
  }
  throw new OperationError("INVALID_ARGUMENTS", "target.kind must be view or global");
}
