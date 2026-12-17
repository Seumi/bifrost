import { defineTool } from "./definition.js";
import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { BifrostPort } from "@bifrost/engine/bifrost/port";
import { execPjsrJson, jsonContent, jsonErrorContent } from "@bifrost/engine/pjsr/exec";
import { measureImageScript } from "@bifrost/engine/pjsr/measure-image";
type PjsrMetricInput = Parameters<typeof measureImageScript>[1][number];

// Expose a flat object + array.length(4) in the public MCP schema to avoid discriminatedUnion(oneOf)
// and tuple(prefixItems) being dropped as parameters:null in hosts such as Gemini/Antigravity.
const rectInputSchema = z.array(z.number().int()).length(4);
const flatMetricInputSchema = z.object({
  kind: z.enum([
    "statistics", "noise", "gradient", "neutrality", "stars", "structure_color", "regions",
    "psf", "histogram", "wcs",
  ]).describe("Metric kind: PJSR (statistics/noise/gradient/neutrality/stars/structure_color/regions) or native C++20 PCL (psf/histogram/wcs)"),
  gridSize: z.number().int().min(2).max(9).optional().describe("For 'gradient': grid size (default 5)"),
  boxFraction: z.number().min(0.01).max(0.2).optional().describe("For 'gradient': sample box fraction (default 0.04)"),
  mode: z.enum(["linear", "poststretch"]).optional().describe("For 'neutrality': required, 'linear' or 'poststretch'"),
  signalChannel: z.enum(["R", "G", "B"]).optional().describe("For 'neutrality': dominant signal channel (default 'R')"),
  targetSamples: z.number().int().min(1).max(1000000).optional().describe("For 'neutrality'/'structure_color'/'regions': sample count"),
  maxStars: z.number().int().min(10).max(5000).optional().describe("For 'stars' (max 1000, default 200) or native 'psf' (max 5000, default 500)"),
  rect: rectInputSchema.optional().describe("For 'structure_color' or native 'histogram': optional crop [x0,y0,x1,y1]"),
  tileGrid: z.number().int().min(2).max(12).optional().describe("For 'structure_color': tile grid (default 6)"),
  regions: z.array(z.object({
    name: z.string().min(1),
    rect: rectInputSchema.describe("Region crop [x0,y0,x1,y1]"),
  }).strict()).min(1).max(32).optional().describe("For 'regions': required list of named regions"),
  maskViewId: z.string().min(1).optional().describe("For 'regions': optional mask view id"),
  psfType: z.enum(["moffat", "moffat4", "moffat25", "gaussian"]).optional()
    .describe("For native 'psf': fitting model (default 'moffat')"),
  sensitivity: z.number().min(0.01).max(5).optional()
    .describe("For native 'psf': star detection sensitivity (default 0.1)"),
  radialProfiles: z.number().int().min(0).max(20).optional()
    .describe("For native 'psf': bright stars to measure concentric radial intensity profiles for (0..20, default 5)"),
  includeLuminance: z.boolean().optional()
    .describe("For native 'histogram': include CIE L* luminance quantiles for RGB images (default true)"),
  pixelPoints: z.array(z.object({ x: z.number(), y: z.number() }).strict()).max(256).optional()
    .describe("For native 'wcs': optional pixel points [{x,y}] -> celestial {raDeg,decDeg}"),
  celestialPoints: z.array(z.object({ raDeg: z.number(), decDeg: z.number() }).strict()).max(256).optional()
    .describe("For native 'wcs': optional celestial points [{raDeg,decDeg}] -> pixel {x,y}"),
}).strict();

// Strictly validate internally by kind to enforce equivalent parameter constraints.
const strictRect = z.tuple([z.number().int(), z.number().int(), z.number().int(), z.number().int()]);
const strictMetricSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("statistics") }).strict(),
  z.object({ kind: z.literal("noise") }).strict(),
  z.object({ kind: z.literal("gradient"), gridSize: z.number().int().min(2).max(9).default(5), boxFraction: z.number().min(0.01).max(0.2).default(0.04) }).strict(),
  z.object({ kind: z.literal("neutrality"), mode: z.enum(["linear", "poststretch"]), signalChannel: z.enum(["R", "G", "B"]).default("R"),
    targetSamples: z.number().int().min(10000).max(1000000).default(150000) }).strict(),
  z.object({ kind: z.literal("stars"), maxStars: z.number().int().min(10).max(1000).default(200) }).strict(),
  z.object({ kind: z.literal("structure_color"), rect: strictRect.optional(), tileGrid: z.number().int().min(2).max(12).default(6),
    targetSamples: z.number().int().min(10000).max(1000000).default(150000) }).strict(),
  z.object({ kind: z.literal("regions"),
    regions: z.array(z.object({ name: z.string().min(1), rect: strictRect }).strict()).min(1).max(32),
    targetSamples: z.number().int().min(1).max(1000000).default(100000), maskViewId: z.string().min(1).optional() }).strict(),
  z.object({
    kind: z.literal("psf"),
    psfType: z.enum(["moffat", "moffat4", "moffat25", "gaussian"]).default("moffat"),
    maxStars: z.number().int().min(10).max(5000).default(500),
    sensitivity: z.number().min(0.01).max(5).default(0.1),
    radialProfiles: z.number().int().min(0).max(20).default(5),
  }).strict(),
  z.object({
    kind: z.literal("histogram"),
    rect: strictRect.optional(),
    includeLuminance: z.boolean().default(true),
  }).strict(),
  z.object({
    kind: z.literal("wcs"),
    pixelPoints: z.array(z.object({ x: z.number(), y: z.number() }).strict()).max(256).optional(),
    celestialPoints: z.array(z.object({ raDeg: z.number(), decDeg: z.number() }).strict()).max(256).optional(),
  }).strict(),
]);

type ValidatedMetric = z.infer<typeof strictMetricSchema>;
const NATIVE_ONLY_KINDS = new Set(["psf", "histogram", "wcs"]);

const batchSchema = z.object({ complete: z.boolean(), sourceStateUnchanged: z.boolean(), measurements: z.array(z.object({
  metricIndex: z.number().int().nonnegative(), kind: z.string(), viewIds: z.array(z.string()), ok: z.boolean(),
}).passthrough()) }).passthrough();

function stripUndefined(obj: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj)) {
    if (v !== undefined) out[k] = v;
  }
  return out;
}

function formatNativeMetricError(op: string, error: unknown): string {
  const code = error && typeof error === "object" && "code" in error ? String((error as { code?: unknown }).code) : "";
  const msg = error instanceof Error ? error.message : String(error);
  if (code === "UNKNOWN_OPERATION" || msg.includes("UNKNOWN_OPERATION")) {
    return `Native C++ PCL operation '${op}' requires Bifrost >= 0.1.0.17 in PixInsight (run npm run bifrost:sign && npm run bifrost:install and restart PixInsight).`;
  }
  return msg;
}

export function registerMeasurementTools(server: McpServer, bifrost: BifrostPort): void {
  defineTool(server, bifrost, "measure_image",
    "Measure one or more views with only the requested metrics. Supports PJSR metrics (statistics, noise, gradient, " +
      "neutrality, stars, structure_color, regions) and native C++20 PCL scientific metrics in the same call: " +
      "'psf' (multi-threaded Moffat/Gaussian 5-zone FWHM/eccentricity, per-channel RGB bright-star radial profiles, " +
      "and 32-bit post-processing star artifact audit: core clipping/bleaching, dark ringing moats, chromatic fringing, " +
      "azimuthal chroma blotches, non-Planckian magenta/green stars, hard cutout edges, and worst-offender gallery), " +
      "'histogram' (exact 65536-bin quantiles p001..p999, clipping rates, CIE L*), and 'wcs' (astrometric scale/FOV/rotation & RA/Dec transforms). " +
      "Partial failure returns isError:true while preserving all completed measurements.", {
      viewIds: z.array(z.string().min(1)).min(1).max(8),
      metrics: z.array(flatMetricInputSchema).min(1).max(16).default([{ kind: "statistics" }]),
    }, async ({ viewIds, metrics }, target) => {
      try {
        const bound = target.bind ? await target.bind() : target;
        const advertisedOps = new Set(bound.identity?.operations ?? []);
        const validated: ValidatedMetric[] = metrics.map((m) => strictMetricSchema.parse(stripUndefined(m)));
        const pjsrEntries: Array<{ origIndex: number; metric: PjsrMetricInput }> = [];
        const nativeEntries: Array<{
          origIndex: number;
          metric: Extract<ValidatedMetric, { kind: "psf" | "histogram" | "wcs" | "gradient" | "neutrality" }>;
        }> = [];

        for (let i = 0; i < validated.length; ++i) {
          const m = validated[i]!;
          const nativeOp = m.kind === "gradient" ? "native.image.gradient"
            : m.kind === "neutrality" ? "native.image.neutrality"
            : null;
          if (NATIVE_ONLY_KINDS.has(m.kind) || (nativeOp !== null && advertisedOps.has(nativeOp))) {
            nativeEntries.push({
              origIndex: i,
              metric: m as Extract<ValidatedMetric, { kind: "psf" | "histogram" | "wcs" | "gradient" | "neutrality" }>,
            });
          } else {
            pjsrEntries.push({ origIndex: i, metric: m as PjsrMetricInput });
          }
        }

        // Preserve full backward compatibility with the original single-call response shape for PJSR-only metrics
        if (nativeEntries.length === 0) {
          const pjsrMetrics = pjsrEntries.map((e) => e.metric);
          const result = await execPjsrJson(bound, measureImageScript(viewIds, pjsrMetrics),
            pjsrMetrics.some((metric) => metric.kind === "stars") ? 600000 : undefined, batchSchema);
          const response = jsonContent({ ...result, runtime: bound.identity ?? null });
          return result.complete ? response : { ...response, isError: true };
        }

        let complete = true;
        let sourceStateUnchanged = true;
        let sources: unknown = undefined;
        const measurements: Array<Record<string, unknown>> = [];
        const fallbackPjsrEntries: Array<{ origIndex: number; metric: PjsrMetricInput }> = [];

        for (const entry of nativeEntries) {
          const { origIndex, metric } = entry;
          const op = metric.kind === "psf" ? "native.image.psf"
            : metric.kind === "histogram" ? "native.image.histogram"
            : metric.kind === "wcs" ? "native.image.wcs"
            : metric.kind === "gradient" ? "native.image.gradient"
            : "native.image.neutrality";
          let fellBackToPjsr = false;
          for (const viewId of viewIds) {
            const args: Record<string, unknown> = { viewId };
            if (metric.kind === "psf") {
              args.psfType = metric.psfType;
              args.maxStars = metric.maxStars;
              args.sensitivity = metric.sensitivity;
              args.radialProfiles = metric.radialProfiles;
            } else if (metric.kind === "histogram") {
              args.includeLuminance = metric.includeLuminance;
              if (metric.rect) args.rect = [...metric.rect];
            } else if (metric.kind === "wcs") {
              if (metric.pixelPoints && metric.pixelPoints.length > 0) args.pixelPoints = metric.pixelPoints;
              if (metric.celestialPoints && metric.celestialPoints.length > 0) args.celestialPoints = metric.celestialPoints;
            } else if (metric.kind === "gradient") {
              args.gridSize = metric.gridSize;
              args.boxFraction = metric.boxFraction;
            } else {
              args.mode = metric.mode;
              args.signalChannel = metric.signalChannel;
              args.targetSamples = metric.targetSamples;
            }
            try {
              const data = await bound.request(op, args as never);
              measurements.push({
                metricIndex: origIndex,
                kind: metric.kind,
                viewIds: [viewId],
                ok: true,
                data,
              });
            } catch (err) {
              const code = err && typeof err === "object" && "code" in err ? String((err as { code?: unknown }).code) : "";
              const msg = err instanceof Error ? err.message : String(err);
              const isUnsupported = code === "UNKNOWN_OPERATION" || msg.includes("UNKNOWN_OPERATION");
              if (isUnsupported && !NATIVE_ONLY_KINDS.has(metric.kind)) {
                fallbackPjsrEntries.push({ origIndex, metric: metric as PjsrMetricInput });
                fellBackToPjsr = true;
                break;
              }
              complete = false;
              measurements.push({
                metricIndex: origIndex,
                kind: metric.kind,
                viewIds: [viewId],
                ok: false,
                error: { message: formatNativeMetricError(op, err) },
              });
            }
          }
          if (fellBackToPjsr) {
            // Remove any partial entries for this metric before PJSR fallback runs cleanly for all views.
            for (let k = measurements.length - 1; k >= 0; --k) {
              if (measurements[k]?.metricIndex === origIndex) measurements.splice(k, 1);
            }
          }
        }

        const allPjsr = [...pjsrEntries, ...fallbackPjsrEntries];
        if (allPjsr.length > 0) {
          const pjsrMetrics = allPjsr.map((e) => e.metric);
          const pjsrRes = await execPjsrJson(bound, measureImageScript(viewIds, pjsrMetrics),
            pjsrMetrics.some((metric) => metric.kind === "stars") ? 600000 : undefined, batchSchema);
          if (!pjsrRes.complete) complete = false;
          if (!pjsrRes.sourceStateUnchanged) sourceStateUnchanged = false;
          if ("sources" in pjsrRes) sources = pjsrRes.sources;
          for (const item of pjsrRes.measurements) {
            const origIndex = allPjsr[item.metricIndex]?.origIndex ?? item.metricIndex;
            measurements.push({ ...item, metricIndex: origIndex });
          }
        }

        measurements.sort((a, b) => Number(a.metricIndex) - Number(b.metricIndex));
        const payload = {
          complete,
          sourceStateUnchanged,
          ...(sources !== undefined ? { sources } : {}),
          measurements,
          runtime: bound.identity ?? null,
        };
        const response = jsonContent(payload);
        return complete ? response : { ...response, isError: true };
      } catch (error) { return jsonErrorContent(error); }
    });
}
