import { readFile } from "node:fs/promises";
import { defineTool } from "./definition.js";
import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { BifrostPort } from "@bifrost/engine/bifrost/port";
import {
  checkProcessCall,
  deadParamsFor,
  formatNotes,
  formatWarnings,
} from "@bifrost/engine/facts/guard";
import { execPjsrJson, jsonErrorContent } from "@bifrost/engine/pjsr/exec";
import { pipelineScript, type PipelineStep } from "@bifrost/engine/pjsr/workspace";
import { preprocessPjsrSource } from "@bifrost/engine/pjsr/scripts";
import { processIconsScript } from "@bifrost/engine/pjsr/advanced";

const GEOMETRIC_NO_GUI_MESSAGES_PROCESSES = new Set([
  "Crop",
  "DynamicCrop",
  "FastRotation",
  "IntegerResample",
  "Resample",
  "Rotation",
]);

function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new Error("Bifrost returned an invalid operation result");
  return value as Record<string, unknown>;
}

function isUnknownOpError(error: unknown): boolean {
  const code = error && typeof error === "object" && "code" in error ? String((error as { code?: unknown }).code) : "";
  const msg = error instanceof Error ? error.message : String(error);
  return code === "UNKNOWN_OPERATION" || msg.includes("UNKNOWN_OPERATION");
}

function formatNativeUpgradeError(op: string, error: unknown): ReturnType<typeof jsonErrorContent> {
  if (isUnknownOpError(error)) {
    return jsonErrorContent(new Error(
      `Native C++ PCL operation '${op}' requires Bifrost >= 0.1.0.17 loaded in PixInsight. ` +
        `Sign and install the updated module (npm run bifrost:sign && npm run bifrost:install), then restart PixInsight.`,
    ));
  }
  return jsonErrorContent(error);
}

const pipelineStepSchema = z.object({
  action: z.enum(["clone", "process", "set_mask", "remove_mask", "close", "iconize", "show"])
    .describe("Action to perform in this step"),
  viewId: z.string().min(1).optional().describe("Target/source view id (omit for global process)"),
  newId: z.string().min(1).optional().describe("For 'clone': destination image id"),
  visible: z.boolean().optional().describe("For 'clone': show cloned window (default true)"),
  iconic: z.boolean().optional().describe("For 'clone': iconize cloned window"),
  overwrite: z.boolean().optional().describe("For 'clone': replace existing window with same newId"),
  processId: z.string().min(1).optional().describe("For 'process': PixInsight process class name"),
  settings: z.record(z.any()).optional().describe("For 'process': process parameters"),
  maskViewId: z.string().min(1).optional().describe("For 'set_mask': mask image id"),
  enabled: z.boolean().optional().describe("For 'set_mask': enable or disable mask"),
  inverted: z.boolean().optional().describe("For 'set_mask': invert mask"),
  showMask: z.boolean().optional().describe("For 'set_mask': show mask overlay"),
  discardUnsavedChanges: z.boolean().optional().describe("For 'close': force-close without dialog (default true; pass false to skip windows with unsaved edits without opening a blocking modal)"),
}).strict();

const pipelineResultSchema = z.object({
  completed: z.array(z.record(z.unknown())),
  cleanedUp: z.array(z.string()),
  totalDurationMs: z.number(),
}).passthrough();

const iconExecResultSchema = z.object({
  iconId: z.string(),
  processId: z.string().nullable().optional(),
  executed: z.boolean(),
}).passthrough();

export function registerProcessingTools(server: McpServer, bifrost: BifrostPort): void {
  defineTool(server, bifrost,
    "run_process",
    "Run any installed PixInsight process by class name (processId) OR execute a desktop Process Icon preset (iconId). " +
      "Inspect parameters first via get_process_parameters, pass an explicit viewId for view execution (omit for executeGlobal), " +
      "and re-measure the result. For long-running AI processes, pass async:true and poll with get_request_status.",
    {
      processId: z.string().min(1).optional()
        .describe("Process class name, e.g. 'BlurXTerminator' or 'PixelMath' (mutually exclusive with iconId)"),
      iconId: z.string().min(1).optional()
        .describe("Desktop Process Icon ID (including ProcessContainer icons) to execute (mutually exclusive with processId)"),
      viewId: z.string().min(1).optional().describe("Explicit target view id; omit for executeGlobal"),
      settings: z.record(z.any()).optional().describe("Process parameters from get_process_parameters (for processId)"),
      timeoutMs: z.number().int().min(1000).max(600000).optional()
        .describe("Optional client wait timeout in ms (default 150000)"),
      async: z.boolean().optional()
        .describe("If true, publish to Bifrost queue and return requestId immediately; poll with get_request_status"),
    },
    async ({ processId, iconId, viewId, settings, timeoutMs, async: isAsync }, target) => {
      try {
        if ((processId && iconId) || (!processId && !iconId)) {
          throw new Error("Provide either processId or iconId (not both or neither).");
        }
        if (iconId) {
          const code = processIconsScript({
            action: "execute",
            iconId,
            ...(viewId !== undefined ? { viewId } : {}),
          });
          if (isAsync) {
            if (!target.submit) throw new Error("This runtime adapter does not support async submission");
            const submission = await target.submit("script.evaluate", { code });
            return {
              structuredContent: { data: { ...submission, iconId } },
              content: [{ type: "text" as const, text: `Submitted process icon **${iconId}**${viewId ? ` on **${viewId}**` : " globally"} asynchronously (requestId: ${submission.requestId}).` }],
            };
          }
          const result = await execPjsrJson(target, code, timeoutMs, iconExecResultSchema);
          const duration = typeof result.durationMs === "number" ? ` in ${result.durationMs}ms` : "";
          return {
            structuredContent: { data: result },
            content: [{ type: "text" as const, text: `Process icon **${iconId}** (${result.processId ?? "process"}) executed${viewId ? ` on **${viewId}**` : " globally"}${duration}.` }],
          };
        }

        const procId = processId!;
        const rawParameters = settings ?? {};
        const parameters =
          GEOMETRIC_NO_GUI_MESSAGES_PROCESSES.has(procId) && !Object.prototype.hasOwnProperty.call(rawParameters, "noGUIMessages")
            ? { noGUIMessages: true, ...rawParameters }
            : rawParameters;
        const { critical, warnings } = checkProcessCall({ processId: procId, viewId, settings: parameters });
        const notices = [...critical, ...warnings];
        const targetSpec: { [key: string]: string } = viewId !== undefined ? { kind: "view", viewId } : { kind: "global" };
        const reqArgs = {
          processId: procId,
          parameters,
          target: targetSpec,
        };
        if (isAsync) {
          if (!target.submit) throw new Error("This runtime adapter does not support async submission");
          const submission = await target.submit("process.execute", reqArgs);
          let text = `Submitted ${procId}${viewId ? ` on **${viewId}**` : " globally"} asynchronously (requestId: ${submission.requestId}). Poll with get_request_status.`;
          if (notices.length > 0) text += formatWarnings(notices);
          return { structuredContent: { data: { ...submission, warnings: notices } }, content: [{ type: "text" as const, text }] };
        }
        const result = record(await target.request("process.execute", reqArgs, timeoutMs !== undefined ? { timeoutMs } : {}));
        const duration = typeof result.durationMs === "number" ? ` in ${result.durationMs}ms` : "";
        let text = `${procId} executed${viewId ? ` on **${viewId}**` : " globally"}${duration}.`;
        if (notices.length > 0) text += formatWarnings(notices);
        return { structuredContent: { data: result }, content: [{ type: "text" as const, text }] };
      } catch (error) {
        return jsonErrorContent(error);
      }
    },
  );

  defineTool(server, bifrost,
    "get_process_parameters",
    "Inspect an installed PixInsight process (with processId: returns current values, constructor enum constants, and—when " +
      "Bifrost >= 0.1.0.17 is loaded—native PCL factory defaultValue, [min..max] bounds, exact enumeration elements & descriptions; " +
      "optionally validate settings without executing). Omit processId to list all installed built-in and third-party processes " +
      "(filterable by category/query via native C++ PCL catalog).",
    {
      processId: z.string().min(1).optional()
        .describe("Process class name to inspect; omit to list all installed processes"),
      settings: z.record(z.any()).optional()
        .describe("With processId: validate these settings on a new process instance without executing it"),
      includeMetadata: z.boolean().default(true)
        .describe("With processId (settings omitted): enrich with native PCL parameter metadata when available (default true)"),
      category: z.string().min(1).optional()
        .describe("When processId is omitted: filter process catalog by category substring (e.g. 'NoiseReduction')"),
      query: z.string().min(1).optional()
        .describe("When processId is omitted: filter process catalog by ID/alias/description substring"),
      includeDescriptions: z.boolean().default(false)
        .describe("When processId is omitted: include process descriptions in catalog output"),
    },
    async ({ processId, settings, includeMetadata, category, query, includeDescriptions }, target) => {
      try {
        // When processId is omitted, enumerate processes via the native C++ process catalog
        if (processId === undefined) {
          try {
            const args: Record<string, unknown> = { includeDescriptions };
            if (category !== undefined) args.category = category;
            if (query !== undefined) args.query = query;
            const data = record(await target.request("native.process.catalog", args as never));
            const procs = Array.isArray(data.processes) ? data.processes as Array<Record<string, unknown>> : [];
            const preview = procs.slice(0, 80)
              .map((p) => `- **${p.id}** [${Array.isArray(p.categories) ? p.categories.join(", ") : ""}]${p.description ? `: ${p.description}` : ""}`)
              .join("\n");
            const suffix = procs.length > 80 ? `\n... (+${procs.length - 80} more in structuredContent.data.processes)` : "";
            return {
              structuredContent: { data },
              content: [{
                type: "text" as const,
                text: `Found ${procs.length} PixInsight process(es)${category ? ` in category '${category}'` : ""}${query ? ` matching '${query}'` : ""}:\n${preview}${suffix}`,
              }],
            };
          } catch (error) {
            return formatNativeUpgradeError("native.process.catalog", error);
          }
        }

        const data = record(settings === undefined ? await target.request("process.describe", { processId })
          : await target.request("process.validate", { processId, parameters: settings }));
        if (!Array.isArray(data.parameters)) throw new Error("Bifrost process.describe returned invalid parameters");

        // Attempt to enrich with native C++ PCL metadata; silently fall back on older modules
        let nativeMeta: Record<string, unknown> | null = null;
        const metaByName = new Map<string, Record<string, unknown>>();
        if (settings === undefined && includeMetadata) {
          try {
            const rawMeta = record(await target.request("native.process.metadata", { processId }));
            nativeMeta = rawMeta;
            if (Array.isArray(rawMeta.parameters)) {
              for (const entry of rawMeta.parameters) {
                if (entry && typeof entry === "object" && !Array.isArray(entry)) {
                  const rec = entry as Record<string, unknown>;
                  if (typeof rec.id === "string") metaByName.set(rec.id, rec);
                }
              }
            }
          } catch (err) {
            if (!isUnknownOpError(err)) {
              data.nativeMetadataWarning = err instanceof Error ? err.message : String(err);
            }
          }
        }

        const dead = deadParamsFor(processId);
        const enrichedParams = data.parameters.map((item) => {
          const parameter = record(item);
          const name = typeof parameter.name === "string" ? parameter.name : "(invalid)";
          const meta = metaByName.get(name);
          return meta ? { ...parameter, meta } : parameter;
        });
        if (nativeMeta) {
          data.parameters = enrichedParams;
          data.nativeMetadata = nativeMeta;
        }

        const lines = enrichedParams.map((parameter) => {
          const name = typeof parameter.name === "string" ? parameter.name : "(invalid)";
          const fact = dead.get(name.toLowerCase());
          const mark = fact ? `   [DEAD, ${fact.id}: ${fact.fix ?? "no effect"}]` : "";
          const value = parameter.serializable === false
            ? `<${String(parameter.valueType ?? "non-serializable")}>`
            : JSON.stringify(parameter.value);
          const meta = (parameter.meta && typeof parameter.meta === "object")
            ? parameter.meta as Record<string, unknown>
            : null;
          let hint = "";
          if (meta) {
            const parts: string[] = [];
            if (typeof meta.type === "string") parts.push(meta.type);
            if (typeof meta.min === "number" && typeof meta.max === "number") {
              parts.push(`[${meta.min}..${meta.max}]`);
            }
            if (Array.isArray(meta.elements) && meta.elements.length > 0) {
              const preview = meta.elements.slice(0, 8)
                .map((e) => {
                  const er = e as Record<string, unknown>;
                  return `${er.id}=${er.value}`;
                })
                .join(", ");
              parts.push(`enum{${preview}${meta.elements.length > 8 ? ", ..." : ""}}`);
            }
            if (meta.defaultValue !== undefined && JSON.stringify(meta.defaultValue) !== value) {
              parts.push(`default=${JSON.stringify(meta.defaultValue)}`);
            }
            if (parts.length > 0) hint = ` (${parts.join("; ")})`;
          }
          return `- ${name} = ${value}${hint}${mark}`;
        }).join("\n");

        let constantsText = "";
        if (data.constants && typeof data.constants === "object" && !Array.isArray(data.constants)) {
          const entries = Object.entries(data.constants as Record<string, unknown>);
          if (entries.length > 0) {
            const preview = entries.slice(0, 60).map(([k, v]) => `${k}=${JSON.stringify(v)}`).join(", ");
            constantsText = `\nConstants (on ${processId} constructor, NOT .prototype): ${preview}` +
              (entries.length > 60 ? ` ... (+${entries.length - 60} more in structuredContent.data.constants)` : "");
          }
        }
        return {
          structuredContent: { data },
          content: [{ type: "text" as const, text: `**${processId}** parameters:\n${lines}${constantsText}` +
            (settings === undefined ? "" : `\nValidation: assignmentValid=${data.assignmentValid}, hostValid=${data.hostValid}; processExecuted=false.`) + formatNotes(processId) }],
        };
      } catch (error) {
        return jsonErrorContent(error);
      }
    },
  );

  defineTool(server, bifrost,
    "run_script",
    "Execute inline PJSR (code) OR load and execute a PixInsight script file from disk (scriptPath, automatically running " +
      "the PJSR preprocessor to expand #include <pjsr/...>, #include \"...\", #define/#ifdef/#endif, and strip #feature-*). " +
      "Inline code can also enable preprocess:true. Never call ImageWindow.close() (it opens a blocking GUI modal that deadlocks Bifrost); " +
      "always use window.forceClose() or manage_windows. Full-capability escape hatch; use async:true + get_request_status for long jobs.",
    {
      code: z.string().optional().describe("Inline PJSR JavaScript source (mutually exclusive with scriptPath)"),
      scriptPath: z.string().min(1).optional()
        .describe("Absolute path to a .js/.jsh PJSR script file on disk; auto-preprocessed (mutually exclusive with code)"),
      preprocess: z.boolean().optional()
        .describe("Run PJSR #include/#define preprocessor (defaults to true for scriptPath, false for inline code)"),
      defines: z.record(z.string()).optional()
        .describe("Optional preprocessor #define symbols (e.g. { __PJSR_NO_MAIN__: '1' } for headless library loading)"),
      prelude: z.string().optional().describe("Optional JS prepended before the script"),
      epilogue: z.string().optional().describe("Optional JS appended after the script (its final expression is returned)"),
      includeDirs: z.array(z.string().min(1)).max(16).optional()
        .describe("Optional extra #include search directories"),
      timeoutMs: z.number().int().min(1000).max(600000).optional()
        .describe("Optional client wait timeout in ms (default 150000)"),
      async: z.boolean().optional()
        .describe("If true, publish to Bifrost queue and return requestId immediately; poll with get_request_status"),
    },
    async ({ code, scriptPath, preprocess, defines, prelude, epilogue, includeDirs, timeoutMs, async: isAsync }, target) => {
      try {
        if ((code !== undefined && scriptPath !== undefined) || (code === undefined && scriptPath === undefined)) {
          throw new Error("Provide either code (inline PJSR) or scriptPath (disk script file), not both or neither.");
        }
        const shouldPreprocess = preprocess ?? (scriptPath !== undefined);
        const rawSource = scriptPath !== undefined ? await readFile(scriptPath, "utf8") : code!;
        const combinedParts: string[] = [];
        if (prelude) combinedParts.push(prelude);
        combinedParts.push(rawSource);
        if (epilogue) combinedParts.push(epilogue);
        const combinedRaw = combinedParts.length === 1 ? combinedParts[0]! : combinedParts.join("\n;\n");
        let finalCode = combinedRaw;
        let includedFiles: string[] | undefined;
        let strippedDirectives: number | undefined;
        if (shouldPreprocess) {
          const pp = preprocessPjsrSource(combinedRaw, scriptPath ?? null, {
            ...(defines !== undefined ? { defines } : {}),
            ...(includeDirs !== undefined ? { includeDirs } : {}),
          });
          finalCode = pp.code;
          includedFiles = pp.includedFiles;
          strippedDirectives = pp.strippedDirectives;
        }

        if (isAsync) {
          if (!target.submit) throw new Error("This runtime adapter does not support async submission");
          const submission = await target.submit("script.evaluate", { code: finalCode });
          return {
            structuredContent: {
              data: {
                ...submission,
                ...(scriptPath !== undefined ? { scriptPath } : {}),
                ...(includedFiles !== undefined ? { includedFiles } : {}),
                ...(strippedDirectives !== undefined ? { strippedDirectives } : {}),
              },
            },
            content: [{
              type: "text" as const,
              text: `Submitted PJSR script${scriptPath ? ` (${scriptPath})` : ""} asynchronously (requestId: ${submission.requestId}). Poll with get_request_status.`,
            }],
          };
        }
        const data = record(await target.request("script.evaluate", { code: finalCode }, timeoutMs !== undefined ? { timeoutMs } : {}));
        if (scriptPath !== undefined) data.scriptPath = scriptPath;
        if (includedFiles !== undefined) data.includedFiles = includedFiles;
        if (strippedDirectives !== undefined) data.strippedDirectives = strippedDirectives;
        const value = data.value;
        const text = data.kind === "undefined"
          ? `Script executed${scriptPath ? ` (${scriptPath})` : ""}; final expression was undefined.`
          : typeof value === "string" ? value : JSON.stringify(value, null, 2);
        return { structuredContent: { data }, content: [{ type: "text" as const, text: text ?? "null" }] };
      } catch (error) {
        return jsonErrorContent(error);
      }
    },
  );

  defineTool(server, bifrost,
    "run_pipeline",
    "Execute a sequence of PixInsight operations (clone, process, set_mask, remove_mask, close, iconize, show) in one atomic Bifrost call with automatic fact-guard checks and guaranteed cleanupViewIds in finally. Ideal for clone -> mask -> process -> unmask -> cleanup workflows without writing raw PJSR boilerplate.",
    {
      steps: z.array(pipelineStepSchema).min(1).max(32).describe("Ordered list of steps to execute"),
      cleanupViewIds: z.array(z.string().min(1)).max(32).default([])
        .describe("Temporary image window IDs guaranteed to be force-closed in finally even if a step throws"),
      timeoutMs: z.number().int().min(1000).max(600000).optional()
        .describe("Optional client wait timeout in ms (default 150000)"),
    },
    async ({ steps, cleanupViewIds, timeoutMs }, target) => {
      try {
        const allNotices = [];
        for (const [idx, step] of steps.entries()) {
          if (step.action === "clone" && (!step.viewId || !step.newId))
            throw new Error(`Step ${idx} (clone) requires viewId and newId`);
          if (step.action === "process") {
            if (!step.processId) throw new Error(`Step ${idx} (process) requires processId`);
            const { critical, warnings } = checkProcessCall({
              processId: step.processId,
              viewId: step.viewId,
              settings: step.settings ?? {},
            });
            allNotices.push(...critical, ...warnings);
          }
          if (["set_mask", "remove_mask", "close", "iconize", "show"].includes(step.action) && !step.viewId)
            throw new Error(`Step ${idx} (${step.action}) requires viewId`);
        }
        const result = await execPjsrJson(
          target,
          pipelineScript(steps as PipelineStep[], cleanupViewIds),
          timeoutMs,
          pipelineResultSchema,
        );
        let text = `Pipeline completed ${result.completed.length} step(s) in ${result.totalDurationMs}ms` +
          (cleanupViewIds.length > 0 ? ` (cleaned up ${cleanupViewIds.join(", ")})` : "") + ".";
        if (allNotices.length > 0) text += formatWarnings(allNotices);
        return { structuredContent: { data: result }, content: [{ type: "text" as const, text }] };
      } catch (error) {
        return jsonErrorContent(error);
      }
    },
  );

  defineTool(server, bifrost,
    "get_request_status",
    "Query out-of-band IPC status and result of a Bifrost requestId (from async:true or after a timeout), or cancel a queued (not-yet-started) request without occupying PixInsight's root thread.",
    {
      requestId: z.string().min(1).max(128).describe("Bifrost request UUID"),
      consume: z.boolean().default(true)
        .describe("If completed, remove the cached receipt from the runtime's in-memory status ring after reading (default true)"),
      cancel: z.boolean().default(false)
        .describe("If true, cancel this request out-of-band if it is still queued (cannot interrupt an already-running process)"),
    },
    async ({ requestId, consume, cancel }, target) => {
      try {
        if (cancel) {
          if (!target.cancelRequest) throw new Error("This runtime adapter does not support out-of-band cancellation");
          const result = await target.cancelRequest(requestId);
          const summary = result.cancelled
            ? `Request ${requestId} cancelled before execution started.`
            : `Request ${requestId} was not cancelled (state=${result.state}).`;
          return { structuredContent: { data: result }, content: [{ type: "text" as const, text: summary }] };
        }
        if (!target.getRequestStatus) throw new Error("This runtime adapter does not support request status inspection");
        const status = await target.getRequestStatus(requestId, { consume });
        const summary = status.state === "completed" && status.result
          ? `Request ${requestId}: completed (outcome=${status.result.outcome}, execution=${status.result.execution}).`
          : `Request ${requestId}: ${status.state}${status.runtime ? ` (runtime state=${status.runtime.state}, activeId=${status.runtime.activeId || "none"})` : ""}.`;
        return { structuredContent: { data: status }, content: [{ type: "text" as const, text: summary }] };
      } catch (error) {
        return jsonErrorContent(error);
      }
    },
  );
}
