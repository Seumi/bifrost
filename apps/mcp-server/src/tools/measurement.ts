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
    "statistics", "noise", "noise_spectrum", "color_spectrum", "diff_audit", "channel_regression", "artifact_scan",
    "gradient", "neutrality", "stars", "structure_color", "regions", "psf", "histogram", "wcs",
  ]).describe("Metric kind: native C++20 PCL scientific ops (psf/histogram/wcs/gradient/neutrality/noise_spectrum/color_spectrum/diff_audit/channel_regression/artifact_scan with automatic PJSR fallback) or PJSR (statistics/noise/stars/structure_color/regions)"),
  gridSize: z.number().int().min(2).max(9).optional().describe("For 'gradient': grid size (default 5)"),
  boxFraction: z.number().min(0.01).max(0.2).optional().describe("For 'gradient': sample box fraction (default 0.04)"),
  mode: z.enum(["linear", "poststretch", "pcs_continuum", "hdr_scale"]).optional()
    .describe("For 'neutrality': 'linear' or 'poststretch'; for 'channel_regression': 'pcs_continuum' (default) or 'hdr_scale'"),
  signalChannel: z.enum(["R", "G", "B"]).optional().describe("For 'neutrality': dominant signal channel (default 'R')"),
  targetSamples: z.number().int().min(1).max(1000000).optional().describe("For 'neutrality'/'structure_color'/'color_spectrum'/'channel_regression'/'regions': sample count"),
  maxStars: z.number().int().min(10).max(5000).optional().describe("For 'stars' (max 1000, default 200) or native 'psf' (max 5000, default 500)"),
  rect: rectInputSchema.optional().describe("For 'structure_color'/'noise_spectrum'/'color_spectrum'/'diff_audit'/'channel_regression'/'histogram': optional crop [x0,y0,x1,y1]"),
  baselineViewId: z.string().min(1).optional().describe("For 'diff_audit' (required) or 'noise_spectrum' (optional before/after retention & >35% over-smoothing check): baseline view ID"),
  truthViewId: z.string().min(1).optional().describe("For 'diff_audit': optional high-SNR truth channel view ID (e.g. Ha) for hallucinated-detail audit"),
  referenceViewId: z.string().min(1).optional().describe("For 'channel_regression' (required): reference channel view ID (e.g. R for Ha-k*R PCS continuum subtraction, or short exposure for HDR scale)"),
  referencePath: z.string().min(1).optional().describe("For 'color_spectrum': optional absolute path to a local disk reference image (.jpg/.png/.tif) for 12-sector hue/sat/lum spectral diff"),
  includeBackground: z.boolean().optional().describe("For 'color_spectrum': include dark sky background pixels (default false — analyzes signal/nebula pixels only)"),
  maxTrails: z.number().int().min(1).max(32).optional().describe("For 'artifact_scan': max satellite/airplane linear trails to report (default 8)"),
  trailSnrThreshold: z.number().min(3).max(30).optional().describe("For 'artifact_scan': Radon trail SNR threshold (default 6.0)"),
  maxHaloStars: z.number().int().min(1).max(32).optional().describe("For 'artifact_scan': max bright stars to audit for 15-120px optical halos (default 8)"),
  maxHaloRadiusPx: z.number().int().min(30).max(300).optional().describe("For 'artifact_scan': outer radial scan limit in pixels for star halos (default 120)"),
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
  z.object({
    kind: z.literal("noise_spectrum"),
    rect: strictRect.optional(),
    baselineViewId: z.string().min(1).optional(),
  }).strict(),
  z.object({
    kind: z.literal("color_spectrum"),
    rect: strictRect.optional(),
    referencePath: z.string().min(1).optional(),
    includeBackground: z.boolean().default(false),
    targetSamples: z.number().int().min(1000).max(1000000).default(120000),
  }).strict(),
  z.object({
    kind: z.literal("diff_audit"),
    baselineViewId: z.string().min(1),
    truthViewId: z.string().min(1).optional(),
    rect: strictRect.optional(),
  }).strict(),
  z.object({
    kind: z.literal("channel_regression"),
    referenceViewId: z.string().min(1),
    mode: z.enum(["pcs_continuum", "hdr_scale"]).default("pcs_continuum"),
    rect: strictRect.optional(),
    targetSamples: z.number().int().min(1000).max(1000000).default(120000),
  }).strict(),
  z.object({
    kind: z.literal("artifact_scan"),
    maxTrails: z.number().int().min(1).max(32).default(8),
    trailSnrThreshold: z.number().min(3).max(30).default(6.0),
    maxHaloStars: z.number().int().min(1).max(32).default(8),
    maxHaloRadiusPx: z.number().int().min(30).max(300).default(120),
  }).strict(),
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
type NativeCapableMetric = Extract<
  ValidatedMetric,
  { kind: "psf" | "histogram" | "wcs" | "gradient" | "neutrality" | "noise_spectrum" | "color_spectrum" | "diff_audit" | "channel_regression" | "artifact_scan" }
>;
const NATIVE_ONLY_KINDS = new Set(["psf", "histogram", "wcs"]);
const HYBRID_NATIVE_OPS: Partial<Record<ValidatedMetric["kind"], string>> = {
  gradient: "native.image.gradient",
  neutrality: "native.image.neutrality",
  noise_spectrum: "native.image.noise_spectrum",
  color_spectrum: "native.image.color_spectrum",
  diff_audit: "native.image.diff_audit",
  channel_regression: "native.image.channel_regression",
  artifact_scan: "native.image.artifact_scan",
};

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
    "Measure one or more views with only the requested metrics. Runs natively in C++20 PCL (with automatic PJSR fallback on older modules): " +
      "'noise_spectrum' (4-scale CIE L*a*b* spectrum, per-band skewness/dark-pit fraction, optional baselineViewId before/after retention & >35% over-smoothing alert), " +
      "'color_spectrum' (12-sector astro hue/sat/lum, Muddy-Chroma Index, C*(L*) highlight washout curve, ∇h° hue discontinuity, optional referencePath spectral Diff), " +
      "'diff_audit' (baselineViewId vs candidate: bg SNR gain dB, nebula 8x8 SSIM, dark-ringing moats, Pareto score, optional truthViewId Ha texture authenticity check), " +
      "'channel_regression' (Theil-Sen + Huber IRLS robust fit for PCS Ha-k*R continuum subtraction & HDR exposure scaling, predicted negative-clip risk, ready PixelMath), " +
      "'artifact_scan' (fast Radon satellite/airplane trail detector with pixel endpoints + 15-120px extended bright-star optical halo scanner), " +
      "'psf' (multi-threaded 5-zone FWHM/eccentricity/tilt + 32-bit Star Post-Processing Artifact Audit), 'histogram' (65536-bin quantiles + CIE L*), 'wcs', " +
      "'gradient', 'neutrality', 'statistics', 'noise', 'stars', 'structure_color', 'regions'.", {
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
          metric: NativeCapableMetric;
        }> = [];

        for (let i = 0; i < validated.length; ++i) {
          const m = validated[i]!;
          const nativeOp = HYBRID_NATIVE_OPS[m.kind] ?? null;
          if (NATIVE_ONLY_KINDS.has(m.kind) || (nativeOp !== null && advertisedOps.has(nativeOp))) {
            nativeEntries.push({
              origIndex: i,
              metric: m as NativeCapableMetric,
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
          const op = HYBRID_NATIVE_OPS[metric.kind] ?? `native.image.${metric.kind}`;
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
            } else if (metric.kind === "neutrality") {
              args.mode = metric.mode;
              args.signalChannel = metric.signalChannel;
              args.targetSamples = metric.targetSamples;
            } else if (metric.kind === "noise_spectrum") {
              if (metric.rect) args.rect = [...metric.rect];
              if (metric.baselineViewId) args.baselineViewId = metric.baselineViewId;
            } else if (metric.kind === "color_spectrum") {
              if (metric.rect) args.rect = [...metric.rect];
              if (metric.referencePath) args.referencePath = metric.referencePath;
              args.includeBackground = metric.includeBackground;
              args.targetSamples = metric.targetSamples;
            } else if (metric.kind === "diff_audit") {
              args.baselineViewId = metric.baselineViewId;
              if (metric.truthViewId) args.truthViewId = metric.truthViewId;
              if (metric.rect) args.rect = [...metric.rect];
            } else if (metric.kind === "channel_regression") {
              args.referenceViewId = metric.referenceViewId;
              args.mode = metric.mode;
              if (metric.rect) args.rect = [...metric.rect];
              args.targetSamples = metric.targetSamples;
            } else if (metric.kind === "artifact_scan") {
              args.maxTrails = metric.maxTrails;
              args.trailSnrThreshold = metric.trailSnrThreshold;
              args.maxHaloStars = metric.maxHaloStars;
              args.maxHaloRadiusPx = metric.maxHaloRadiusPx;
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
