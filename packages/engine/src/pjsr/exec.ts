import type { ZodType } from "zod";
import type { BifrostPort } from "../bifrost/port.js";
import { BifrostRequestError, BifrostTransportError } from "../bifrost/client.js";

/**
 * Composite tools build a self-contained PJSR IIFE whose final expression is
 * JSON.stringify(result), execute it through Bifrost script.evaluate, and parse
 * the returned value as untrusted JSON.
 *
 * Convention for the PJSR bodies (src/pjsr/measure-*.ts, render.ts):
 *   - wrap everything in (function(){ ... })() so bare `var` declarations do
 *     not leak within the host evaluation;
 *   - use only standard PJSR APIs (View.viewById, Image selections), never
 *     runtime internals;
 *   - on failure return JSON.stringify({error: "..."}) instead of throwing, so
 *     the error arrives as composite data rather than an opaque host error.
 */
export function execPjsrJson<T>(
  bifrost: BifrostPort, code: string, timeoutMs: number | undefined, schema: ZodType<T>
): Promise<T>;
export function execPjsrJson(
  bifrost: BifrostPort, code: string, timeoutMs?: number
): Promise<unknown>;
export async function execPjsrJson<T>(
  bifrost: BifrostPort,
  code: string,
  timeoutMs?: number,
  schema?: ZodType<T>
): Promise<unknown> {
  const data = await bifrost.request(
    "script.evaluate",
    { code },
    timeoutMs ? { timeoutMs } : undefined,
  );
  if (!data || typeof data !== "object" || Array.isArray(data) || !("value" in data))
    throw new Error("Bifrost script.evaluate response must contain data.value");
  const raw = data.value;
  if (typeof raw !== "string") throw new Error("PJSR result value must be a string");
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error(`PJSR returned non-JSON: ${raw.slice(0, 400)}`);
  }
  if (parsed && typeof parsed === "object" && !Array.isArray(parsed) &&
      "error" in parsed && parsed.error) throw new Error(String(parsed.error));
  return schema ? schema.parse(parsed) : parsed;
}

export function jsonErrorContent(err: unknown) {
  const message = err instanceof Error ? err.message : String(err);
  const diagnostic = err instanceof BifrostRequestError
    ? { ...err.response.error, requestId: err.requestId, outcome: err.outcome, execution: err.execution }
    : err instanceof BifrostTransportError
      ? { code: err.code, message, requestId: err.requestId ?? null,
          outcome: err.published ? "unknown" : "failed", execution: err.published ? null : "not_started", published: err.published }
      : { code: "TOOL_ERROR", message };
  return { content: [{ type: "text" as const, text: JSON.stringify({ error: diagnostic }, null, 2) }],
    structuredContent: { error: diagnostic }, isError: true };
}

export function jsonContent(obj: unknown) {
  return { content: [{ type: "text" as const, text: JSON.stringify(obj, null, 2) }],
    structuredContent: { data: obj } };
}
