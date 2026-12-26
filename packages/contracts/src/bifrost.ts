import { z } from "zod";

export const BIFROST_PROTOCOL = "bifrost/2" as const;
// First runtime version providing native Unix Domain Socket / Named Pipe stream IPC.
export const MINIMUM_RUNTIME_VERSION = "0.2.0.1";

export type JsonPrimitive = string | number | boolean | null;
export type JsonValue = JsonPrimitive | JsonValue[] | { [key: string]: JsonValue };
export type JsonObject = { [key: string]: JsonValue };

export interface BifrostRequest {
  type?: "request";
  protocol: typeof BIFROST_PROTOCOL;
  id: string;
  operation: string;
  sessionId?: string;
  arguments: JsonObject;
}

export interface BifrostErrorBody {
  code: string;
  message: string;
  details?: JsonValue;
}

export type BifrostResponse = {
  protocol: typeof BIFROST_PROTOCOL;
  id: string;
} & (
  | { outcome: "succeeded"; execution: "finished"; data: JsonValue }
  | { outcome: "failed"; execution: "not_started" | "finished"; error: BifrostErrorBody }
  | { outcome: "unknown"; execution: "started"; error: BifrostErrorBody }
);

export interface BifrostRuntime {
  protocol: typeof BIFROST_PROTOCOL;
  runtime: "Bifrost";
  engine?: "pixinsight" | "siril" | "saspro";
  mode?: "gui" | "cli";
  version: string;
  buildId: string;
  instanceId: number;
  pid: number;
  sessionId: string;
  state: "idle" | "executing" | "stopping";
  activeId: string;
  endpoint: string;
  operations: string[];
}

const jsonValueSchema: z.ZodType<JsonValue> = z.lazy(() => z.union([
  z.string(), z.number().finite(), z.boolean(), z.null(),
  z.array(jsonValueSchema), z.record(jsonValueSchema),
]));

const errorSchema = z.object({
  code: z.string().min(1),
  message: z.string(),
  details: jsonValueSchema.optional(),
}).passthrough();

const responseSchema = z.discriminatedUnion("outcome", [
  z.object({
    protocol: z.literal(BIFROST_PROTOCOL),
    id: z.string().min(1).max(128),
    outcome: z.literal("succeeded"),
    execution: z.literal("finished"),
    data: jsonValueSchema,
  }).passthrough(),
  z.object({
    protocol: z.literal(BIFROST_PROTOCOL),
    id: z.string().min(1).max(128),
    outcome: z.literal("failed"),
    execution: z.enum(["not_started", "finished"]),
    error: errorSchema,
  }).passthrough(),
  z.object({
    protocol: z.literal(BIFROST_PROTOCOL),
    id: z.string().min(1).max(128),
    outcome: z.literal("unknown"),
    execution: z.literal("started"),
    error: errorSchema,
  }).passthrough(),
]);

const runtimeSchema = z.object({
  protocol: z.literal(BIFROST_PROTOCOL),
  runtime: z.literal("Bifrost"),
  engine: z.enum(["pixinsight", "siril", "saspro"]).optional(),
  mode: z.enum(["gui", "cli"]).optional(),
  version: z.string().min(1),
  buildId: z.string().min(1),
  instanceId: z.number().int().positive(),
  pid: z.number().int().positive(),
  sessionId: z.string().regex(/^[a-f0-9]{32}$/),
  state: z.enum(["idle", "executing", "stopping"]),
  activeId: z.string(),
  endpoint: z.string().min(1),
  operations: z.array(z.string().min(1)),
}).passthrough();

function issues(error: z.ZodError): string {
  return error.issues.slice(0, 4)
    .map((issue) => `${issue.path.join(".") || "value"}: ${issue.message}`)
    .join("; ");
}

export function parseBifrostResponse(value: unknown, expectedId: string): BifrostResponse {
  const parsed = responseSchema.safeParse(value);
  if (!parsed.success) throw new Error(`Invalid Bifrost response: ${issues(parsed.error)}`);
  if (parsed.data.id !== expectedId)
    throw new Error(`Bifrost response id ${JSON.stringify(parsed.data.id)} does not match request ${expectedId}`);
  if (parsed.data.outcome === "succeeded" && "error" in parsed.data)
    throw new Error("Invalid Bifrost response: succeeded response also contains error");
  if (parsed.data.outcome !== "succeeded" && "data" in parsed.data)
    throw new Error("Invalid Bifrost response: non-success response also contains data");
  return parsed.data as BifrostResponse;
}

export function parseBifrostRuntime(value: unknown): BifrostRuntime {
  const parsed = runtimeSchema.safeParse(value);
  if (!parsed.success) throw new Error(`Invalid Bifrost runtime identity: ${issues(parsed.error)}`);
  return parsed.data;
}
