import { z } from "zod";
import { randomUUID } from "node:crypto";
import { readFile, stat, unlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { BifrostPort } from "@bifrost/engine/bifrost/port";
import { jsonContent, jsonErrorContent } from "@bifrost/engine/pjsr/exec";
import { readActivePlan, summarizePlan } from "@bifrost/engine/application/plan-store";
import { defineTool } from "../tools/definition.js";
import {
  STUDIO_MIME_TYPE,
  STUDIO_RESOURCE_URI,
  type StudioHostInfo,
} from "../tools/studio.js";
import { decodeImageDataUrl, registerRoiCaptureResource } from "../tools/roi-capture.js";

const SIRIL_STUDIO_ENTRYPOINT_META: Record<string, unknown> = {
  ui: { resourceUri: STUDIO_RESOURCE_URI },
  "ui/resourceUri": STUDIO_RESOURCE_URI,
  "com.google.antigravity/ui": {
    entrypoints: [
      { type: "aux_pane", title: "Bifrost Studio (Siril)" },
      { type: "global", title: "Bifrost Studio (Siril)" },
    ],
  },
};

const APP_ONLY_META: Record<string, unknown> = {
  ui: { visibility: ["app"] },
};

export const SIRIL_HOST_INFO: StudioHostInfo = {
  engine: "siril",
  displayName: "Siril",
  capabilities: {
    multiView: true,
    previews: false,
    history: true,
    syncHostStf: true,
    nativeMeasure: true,
    stfModes: ["auto", "auto_unlinked", "asis", "view"],
  },
};

const rectSchema = z.array(z.number()).length(4);
const stfModeSchema = z.enum(["auto", "auto_unlinked", "asis", "view"]);
const inspectModeSchema = z.enum(["rgb", "r", "g", "b", "l", "clipping"]);
const densityModeSchema = z.enum(["guided", "pro"]);

const flatSirilMetricSchema = z.object({
  kind: z.enum([
    "statistics", "noise", "noise_spectrum", "color_spectrum", "diff_audit", "channel_regression", "artifact_scan",
    "gradient", "neutrality", "psf", "histogram", "wcs",
  ]).describe("32-bit scientific metric kind"),
  gridSize: z.number().int().min(2).max(9).optional().describe("For 'gradient': grid size (default 5)"),
  boxFraction: z.number().min(0.01).max(0.2).optional().describe("For 'gradient': sample box fraction (default 0.04)"),
  mode: z.enum(["linear", "poststretch", "pcs_continuum", "hdr_scale"]).optional()
    .describe("For 'neutrality': 'linear'/'poststretch'; for 'channel_regression': 'pcs_continuum'/'hdr_scale'"),
  signalChannel: z.enum(["R", "G", "B"]).optional().describe("For 'neutrality': dominant signal channel (default 'R')"),
  targetSamples: z.number().int().min(1000).max(1000000).optional().describe("For 'neutrality'/'color_spectrum'/'channel_regression': sample budget"),
  maxStars: z.number().int().min(10).max(5000).optional().describe("For 'psf': max stars (default 500)"),
  rect: rectSchema.optional().describe("For 'histogram'/'noise_spectrum'/'color_spectrum'/'diff_audit'/'channel_regression': optional crop [x0, y0, x1, y1]"),
  baselineViewId: z.string().min(1).optional().describe("For 'diff_audit' (required) or 'noise_spectrum' (optional before/after retention): baseline snapshot/view ID"),
  truthViewId: z.string().min(1).optional().describe("For 'diff_audit': optional high-SNR truth snapshot/view ID (e.g. Ha)"),
  referenceViewId: z.string().min(1).optional().describe("For 'channel_regression' (required): reference channel snapshot/view ID"),
  referencePath: z.string().min(1).optional().describe("For 'color_spectrum': optional local disk reference image path for 12-sector hue/sat/lum diff"),
  includeBackground: z.boolean().optional().describe("For 'color_spectrum': include dark sky background (default false)"),
  maxTrails: z.number().int().min(1).max(32).optional().describe("For 'artifact_scan': max linear trails to detect (default 8)"),
  trailSnrThreshold: z.number().min(3).max(30).optional().describe("For 'artifact_scan': Radon trail SNR threshold (default 6.0)"),
  maxHaloStars: z.number().int().min(1).max(32).optional().describe("For 'artifact_scan': max bright stars for 15-120px optical halo audit (default 8)"),
  maxHaloRadiusPx: z.number().int().min(30).max(300).optional().describe("For 'artifact_scan': max halo scan radius px (default 120)"),
  psfType: z.enum(["moffat", "moffat4", "moffat25", "gaussian"]).optional().describe("For 'psf': model label"),
  radialProfiles: z.number().int().min(0).max(20).optional().describe("For 'psf': bright stars to extract concentric RGB radial profiles for (default 5)"),
  includeLuminance: z.boolean().optional().describe("For 'histogram': include CIE L* luminance quantiles (default true)"),
  pixelPoints: z.array(z.object({ x: z.number(), y: z.number() }).strict()).max(256).optional(),
  celestialPoints: z.array(z.object({ raDeg: z.number(), decDeg: z.number() }).strict()).max(256).optional(),
}).strict();

const annotationItemSchema = z.object({
  id: z.string().min(1).max(60).optional(),
  label: z.string().min(1).max(120),
  note: z.string().max(1200).optional(),
  kind: z.enum(["info", "issue", "good", "target"]).optional(),
  x: z.number().optional(),
  y: z.number().optional(),
  rect: rectSchema.optional(),
}).strict();

const mediaItemSchema = z.object({
  id: z.string().min(1).max(80).optional(),
  label: z.string().min(1).max(120),
  path: z.string().min(1).max(1024),
  kind: z.enum(["reference", "temp", "diagram"]).optional(),
  note: z.string().max(600).optional(),
}).strict();

const candidateItemSchema = z.object({
  viewId: z.string().min(1),
  label: z.string().min(1).max(120).optional(),
  summary: z.string().max(600).optional(),
  badge: z.string().max(40).optional(),
  stf: stfModeSchema.optional(),
}).strict();

const MAX_MEDIA_BYTES = 15 * 1024 * 1024;
const MEDIA_MIME_BY_EXT: Record<string, string> = {
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".png": "image/png",
  ".webp": "image/webp",
  ".gif": "image/gif",
};

interface LocalMediaItem {
  id: string;
  label: string;
  kind: "reference" | "temp" | "diagram";
  dataUrl: string;
  sourcePath: string;
  bytes: number;
  note?: string;
}

async function loadLocalMedia(items: Array<z.infer<typeof mediaItemSchema>>): Promise<LocalMediaItem[]> {
  const out: LocalMediaItem[] = [];
  for (let i = 0; i < items.length; ++i) {
    const item = items[i]!;
    const absPath = resolve(item.path);
    const mime = MEDIA_MIME_BY_EXT[extname(absPath).toLowerCase()];
    if (!mime) throw new Error(`Unsupported media file extension for '${item.label}'.`);
    const info = await stat(absPath);
    if (!info.isFile() || info.size === 0) throw new Error(`Media file not found or empty: ${absPath}`);
    if (info.size > MAX_MEDIA_BYTES) throw new Error(`Media file '${item.label}' exceeds 15 MiB limit.`);
    const bytes = await readFile(absPath);
    out.push({
      id: item.id?.trim() || `media_${i + 1}_${randomUUID().slice(0, 6)}`,
      label: item.label.trim(),
      kind: item.kind ?? "reference",
      dataUrl: `data:${mime};base64,${bytes.toString("base64")}`,
      sourcePath: absPath,
      bytes: info.size,
      ...(item.note?.trim() ? { note: item.note.trim() } : {}),
    });
  }
  return out;
}

async function loadStudioHtml(): Promise<string> {
  const envOverride = process.env.BIFROST_STUDIO_HTML?.trim();
  const here = dirname(fileURLToPath(import.meta.url));
  const candidates = [
    ...(envOverride ? [resolve(envOverride)] : []),
    resolve(here, "../ui/studio.html"),
    resolve(here, "./ui/studio.html"),
    resolve(here, "../../ui/studio.html"),
    resolve(process.cwd(), "build/ui/studio.html"),
  ];
  let lastErr: unknown;
  for (const candidate of candidates) {
    try {
      return await readFile(candidate, "utf8");
    } catch (err) {
      lastErr = err;
    }
  }
  throw new Error(
    `Bifrost Studio UI bundle not found (${candidates.join(", ")}). Run 'npm run build'. ` +
      (lastErr instanceof Error ? lastErr.message : ""),
  );
}

const imageListSchema = z.object({
  images: z.array(z.object({
    id: z.string(),
    visible: z.union([z.boolean(), z.null()]).optional(),
    filePath: z.union([z.string(), z.null()]),
    geometry: z.object({ width: z.number().int(), height: z.number().int(), channels: z.number().int() }),
    sample: z.object({ bits: z.number().int(), floatingPoint: z.boolean(), color: z.boolean() }),
    astrometry: z.object({ hasSolution: z.boolean() }),
    views: z.array(z.object({ id: z.string(), kind: z.enum(["main", "preview"]) }).passthrough()),
  }).passthrough()),
}).passthrough();

function toRectTuple(rect: number[] | undefined): [number, number, number, number] | undefined {
  if (!rect || rect.length !== 4) return undefined;
  return [rect[0]!, rect[1]!, rect[2]!, rect[3]!];
}

export function registerSirilAnalysisTools(
  server: McpServer,
  port: BifrostPort,
  options: { studio?: boolean } = {},
): void {
  const studioEnabled = Boolean(options.studio);
  let latestComparison: Record<string, unknown> | null = null;
  let latestMedia: LocalMediaItem[] = [];

  if (studioEnabled && typeof server.registerResource === "function") {
    server.registerResource(
      "Bifrost Studio",
      STUDIO_RESOURCE_URI,
      {
        title: "Bifrost Studio (Siril)",
        description:
          "Interactive Siril astrophotography darkroom workbench, Before/After Split & Blink comparator, 3x3 Aberration Inspector, Sensor Tilt square, 32-bit Star Post-Processing Audit, and collaborative plan.",
        mimeType: STUDIO_MIME_TYPE,
        _meta: { ui: { prefersBorder: false } },
      },
      async () => ({
        contents: [{
          uri: STUDIO_RESOURCE_URI,
          mimeType: STUDIO_MIME_TYPE,
          text: await loadStudioHtml(),
          _meta: { ui: { prefersBorder: false } },
        }],
      }),
    );
  }

  defineTool(
    server,
    port,
    "measure_image",
    "Run 32-bit scientific measurements on Siril's active canvas or any saved snapshot: " +
      "'histogram' (65536-bin quantiles p001..p999, clipping, CIE L*), 'noise' (per-channel robust MAD noise), " +
      "'noise_spectrum' (4-scale CIE L*a*b* dark-pit/mottling/skewness + optional baselineViewId >35% over-smoothing check), " +
      "'color_spectrum' (12-sector hue/sat/lum + Muddy-Chroma Index + C*(L*) washout + ∇h° banding + optional referencePath diff), " +
      "'diff_audit' (baselineViewId vs candidate: SNR gain dB, nebula SSIM, dark-ringing moats, Pareto score, optional truthViewId check), " +
      "'channel_regression' (Theil-Sen + Huber IRLS robust fit for PCS Ha-k*R & HDR scaling), " +
      "'artifact_scan' (Radon satellite trail endpoints + 15-120px extended optical star halos), " +
      "'gradient', 'neutrality', 'psf' (5-zone tilt square + Star Post-Processing Artifact Audit), and 'wcs'.",
    {
      viewIds: z.array(z.string().min(1)).min(1).max(8).default(["current"]),
      metrics: z.array(flatSirilMetricSchema).min(1).max(16).default([{ kind: "histogram" }]),
    },
    async ({ viewIds, metrics }, target) => {
      let complete = true;
      const measurements: Array<Record<string, unknown>> = [];

      for (let idx = 0; idx < metrics.length; ++idx) {
        const m = metrics[idx]!;
        const op = m.kind === "statistics" ? "native.image.histogram" : `native.image.${m.kind}`;
        for (const viewId of viewIds) {
          const reqArgs: Record<string, unknown> = { viewId };
          if (m.kind === "histogram" || m.kind === "statistics") {
            if (m.rect) reqArgs.rect = [...m.rect];
            if (m.includeLuminance !== undefined) reqArgs.includeLuminance = m.includeLuminance;
          } else if (m.kind === "noise_spectrum") {
            if (m.rect) reqArgs.rect = [...m.rect];
            if (m.baselineViewId) reqArgs.baselineViewId = m.baselineViewId;
          } else if (m.kind === "color_spectrum") {
            if (m.rect) reqArgs.rect = [...m.rect];
            if (m.referencePath) reqArgs.referencePath = m.referencePath;
            if (m.includeBackground !== undefined) reqArgs.includeBackground = m.includeBackground;
            if (m.targetSamples !== undefined) reqArgs.targetSamples = m.targetSamples;
          } else if (m.kind === "diff_audit") {
            if (m.baselineViewId) reqArgs.baselineViewId = m.baselineViewId;
            if (m.truthViewId) reqArgs.truthViewId = m.truthViewId;
            if (m.rect) reqArgs.rect = [...m.rect];
          } else if (m.kind === "channel_regression") {
            if (m.referenceViewId) reqArgs.referenceViewId = m.referenceViewId;
            if (m.mode) reqArgs.mode = m.mode;
            if (m.rect) reqArgs.rect = [...m.rect];
            if (m.targetSamples !== undefined) reqArgs.targetSamples = m.targetSamples;
          } else if (m.kind === "artifact_scan") {
            if (m.maxTrails !== undefined) reqArgs.maxTrails = m.maxTrails;
            if (m.trailSnrThreshold !== undefined) reqArgs.trailSnrThreshold = m.trailSnrThreshold;
            if (m.maxHaloStars !== undefined) reqArgs.maxHaloStars = m.maxHaloStars;
            if (m.maxHaloRadiusPx !== undefined) reqArgs.maxHaloRadiusPx = m.maxHaloRadiusPx;
          } else if (m.kind === "gradient") {
            if (m.gridSize !== undefined) reqArgs.gridSize = m.gridSize;
            if (m.boxFraction !== undefined) reqArgs.boxFraction = m.boxFraction;
          } else if (m.kind === "neutrality") {
            reqArgs.mode = m.mode ?? "linear";
            if (m.signalChannel) reqArgs.signalChannel = m.signalChannel;
            if (m.targetSamples !== undefined) reqArgs.targetSamples = m.targetSamples;
          } else if (m.kind === "psf") {
            if (m.psfType) reqArgs.psfType = m.psfType;
            if (m.maxStars !== undefined) reqArgs.maxStars = m.maxStars;
            if (m.radialProfiles !== undefined) reqArgs.radialProfiles = m.radialProfiles;
          } else if (m.kind === "wcs") {
            if (m.pixelPoints) reqArgs.pixelPoints = m.pixelPoints;
            if (m.celestialPoints) reqArgs.celestialPoints = m.celestialPoints;
          }
          try {
            const data = await target.request(op, reqArgs as never);
            measurements.push({
              metricIndex: idx,
              kind: m.kind,
              viewIds: [viewId],
              ok: true,
              data,
            });
          } catch (err) {
            complete = false;
            measurements.push({
              metricIndex: idx,
              kind: m.kind,
              viewIds: [viewId],
              ok: false,
              error: { message: err instanceof Error ? err.message : String(err) },
            });
          }
        }
      }

      const payload = {
        complete,
        sourceStateUnchanged: true,
        measurements,
        runtime: target.identity ?? null,
      };
      const res = jsonContent(payload);
      return complete ? res : { ...res, isError: true };
    },
  );

  defineTool(
    server,
    port,
    "render_view",
    "Render Siril's active canvas or a saved snapshot (single view via `viewId`, OR a 2–4 view labeled side-by-side comparison plate via `viewIds`, which may mix live views, snapshots, and local disk reference images `.jpg`/`.png`/`.tif`) with MTF autostretch ('auto', 'auto_unlinked', 'asis'), optional 1:1 pixel crop, and inline preview image return.",
    {
      viewId: z.string().min(1).optional().describe("Target view or snapshot ID (omit or 'current' for active canvas)"),
      viewIds: z.array(z.string().min(1)).min(2).max(4).optional().describe("2–4 views, snapshots, or local disk reference image paths (.jpg/.png/.tif) for a labeled side-by-side comparison plate"),
      labels: z.array(z.string().min(1)).max(4).optional().describe("Optional custom titles for each tile in a comparison plate"),
      columns: z.number().int().min(1).max(4).optional().describe("Optional column count for a comparison plate"),
      stf: stfModeSchema.default("auto").describe("Stretch transfer mode"),
      rect: rectSchema.optional().describe("Optional crop [x0, y0, x1, y1] in top-down display pixels"),
      maxEdge: z.number().int().min(128).max(4096).default(1600).describe("Maximum rendered output edge (or per-tile edge for comparison plates)"),
      quality: z.number().int().min(40).max(100).default(90).describe("JPEG quality (when JPEG encoding is available)"),
      outputPath: z.string().min(1).optional().describe("Optional path to persist rendered preview"),
      inline: z.boolean().optional().describe("Include inline base64 image in MCP response (defaults true when outputPath is omitted)"),
    },
    async ({ viewId, viewIds, labels, columns, stf, rect, maxEdge, quality, outputPath, inline }, target) => {
      const targetPath = outputPath ? resolve(outputPath) : join(tmpdir(), `bifrost-siril-render-${randomUUID()}.jpg`);
      const keepFile = Boolean(outputPath);
      const started = Date.now();
      try {
        const reqArgs: Record<string, unknown> = {
          outputPath: targetPath,
          stf,
          ...(rect ? { rect: [...rect] } : {}),
          quality,
        };
        if (viewIds && viewIds.length >= 2) {
          reqArgs.viewIds = viewIds;
          reqArgs.maxTileEdge = Math.min(2048, maxEdge);
          if (labels) reqArgs.labels = labels;
          if (columns !== undefined) reqArgs.columns = columns;
        } else {
          reqArgs.viewId = viewId ?? "current";
          reqArgs.maxEdge = maxEdge;
        }
        const raw = await target.request("native.image.render", reqArgs as never) as Record<string, unknown>;
        const info = await stat(targetPath);
        if (!info.isFile() || info.size === 0) throw new Error(`Render produced an empty file for ${viewId ?? viewIds?.join(",")}`);
        const bytes = await readFile(targetPath);
        const mimeType = typeof raw.mimeType === "string" ? raw.mimeType : "image/jpeg";
        const renderMs = Date.now() - started;
        const meta = {
          ...raw,
          bytes: info.size,
          renderMs,
          ...(keepFile ? { outputPath: targetPath } : {}),
          runtime: target.identity ?? null,
        };
        const useInline = inline ?? true;
        return {
          structuredContent: { data: meta },
          content: useInline
            ? [
                { type: "image" as const, data: bytes.toString("base64"), mimeType },
                { type: "text" as const, text: JSON.stringify(meta) },
              ]
            : [{ type: "text" as const, text: JSON.stringify(meta) }],
        };
      } catch (err) {
        return jsonErrorContent(err);
      } finally {
        if (!keepFile) {
          try { await unlink(targetPath); } catch {}
        }
      }
    },
  );

  defineTool(
    server,
    port,
    "query_field_objects",
    "Query installed offline astronomical CSV catalogs (Messier, NGC, IC, LDN, Sh2, Stars) against a WCS-solved Siril canvas/snapshot. " +
      "Returns exact pixel (x, y) positions, angular diameters, and frame overlap, and can optionally render a labeled annotation JPEG overlay.",
    {
      viewId: z.string().min(1).default("current").describe("Solved view or snapshot ID ('current' for active canvas)"),
      listCatalogs: z.boolean().default(false).describe("List installed offline CSV catalogs instead of querying a view"),
      catalogs: z.array(z.string().min(1)).max(24).optional().describe("Catalog IDs to query (e.g. ['Messier','NGC','IC','Sh2','LDN'])"),
      includeStars: z.boolean().default(false).describe("Include named bright stars when catalogs is omitted"),
      maxMagnitude: z.number().min(-5).max(30).optional(),
      minDiameterArcmin: z.number().min(0).max(3600).optional(),
      maxObjects: z.number().int().min(1).max(500).default(80),
      includeOutsideMarginPx: z.number().min(0).max(5000).default(0),
      renderAnnotatedPath: z.string().min(1).optional().describe("Optional .jpg output path for a labeled annotation overlay"),
      annotateInline: z.boolean().default(false).describe("Return annotated JPEG overlay inline in MCP response"),
      stf: stfModeSchema.default("auto"),
      maxEdge: z.number().int().min(256).max(4096).default(2000),
      quality: z.number().int().min(40).max(100).default(92),
    },
    async ({
      viewId, listCatalogs, catalogs, includeStars, maxMagnitude, minDiameterArcmin,
      maxObjects, includeOutsideMarginPx, renderAnnotatedPath, annotateInline, stf, maxEdge, quality,
    }, target) => {
      const wantOverlay = Boolean(renderAnnotatedPath || annotateInline);
      const keepFile = Boolean(renderAnnotatedPath);
      const outPath = renderAnnotatedPath ? resolve(renderAnnotatedPath) : (wantOverlay ? join(tmpdir(), `bifrost-siril-ann-${randomUUID()}.jpg`) : undefined);
      try {
        const data = await target.request("native.image.catalog_objects", {
          viewId,
          listCatalogs,
          ...(catalogs ? { catalogs } : {}),
          includeStars,
          ...(maxMagnitude !== undefined ? { maxMagnitude } : {}),
          ...(minDiameterArcmin !== undefined ? { minDiameterArcmin } : {}),
          maxObjects,
          includeOutsideMarginPx,
          ...(outPath ? { renderAnnotatedPath: outPath } : {}),
          stf,
          maxEdge,
          quality,
        }) as Record<string, unknown>;
        if (wantOverlay && outPath && (annotateInline || !keepFile)) {
          const info = await stat(outPath);
          if (info.isFile() && info.size > 0) {
            const bytes = await readFile(outPath);
            return {
              structuredContent: { data },
              content: [
                { type: "text" as const, text: JSON.stringify(data) },
                { type: "image" as const, data: bytes.toString("base64"), mimeType: "image/jpeg" },
              ],
            };
          }
        }
        return jsonContent(data);
      } catch (err) {
        return jsonErrorContent(err);
      } finally {
        if (outPath && !keepFile) {
          try { await unlink(outPath); } catch {}
        }
      }
    },
    true,
  );

  if (!studioEnabled) return;
  const saveRoiCapture = registerRoiCaptureResource(server);

  defineTool(
    server,
    port,
    "open_studio",
    "Open or update the Bifrost Studio astrophotography darkroom workbench for Siril (supports Live GUI & headless siril-cli): " +
      "primary darkroom canvas, instant A/B Split & Space-Blink against saved 32-bit snapshots, Synchronized Multi-Grid comparison, " +
      "1:1 3x3 Aberration Inspector, Sensor Tilt crosshair square, 32-bit Star Post-Processing Artifact Audit, AI visual teaching callouts, and collaborative Processing Plan.",
    {
      viewId: z.string().min(1).optional(),
      compareViewId: z.string().min(1).optional(),
      tab: z.enum(["viewer", "compare", "plan", "metrics", "history"]).optional(),
      drawer: z.enum(["none", "plan", "metrics", "versions", "views", "history"]).optional(),
      stf: stfModeSchema.default("auto"),
      inspectMode: inspectModeSchema.optional(),
      density: densityModeSchema.optional(),
      annotations: z.array(annotationItemSchema).max(16).optional(),
      media: z.array(mediaItemSchema).max(12).optional(),
      activeMediaId: z.string().min(1).max(80).optional(),
      candidates: z.array(candidateItemSchema).min(2).max(6).optional(),
      comparisonTitle: z.string().max(240).optional(),
      comparisonPrompt: z.string().max(2000).optional(),
      rect: rectSchema.optional(),
      instanceId: z.number().int().positive().max(Number.MAX_SAFE_INTEGER).optional(),
    },
    async ({ viewId, compareViewId, tab, drawer, stf, inspectMode, density, annotations, media, activeMediaId, candidates, comparisonTitle, comparisonPrompt, rect, instanceId }, source) => {
      if (media !== undefined) {
        try {
          latestMedia = media.length > 0 ? await loadLocalMedia(media) : [];
        } catch (err) {
          return jsonErrorContent(err);
        }
      }
      const plan = await readActivePlan().catch(() => null);
      const planSummary = summarizePlan(plan);
      const effectiveTab = tab ?? (candidates && candidates.length >= 2 ? "compare" : "viewer");
      const rawDrawer = drawer ?? (effectiveTab === "plan" || effectiveTab === "metrics" ? effectiveTab : effectiveTab === "history" ? "versions" : "none");
      const effectiveDrawer = rawDrawer === "views" || rawDrawer === "history" ? "versions" : rawDrawer;
      const cropRect = toRectTuple(rect) ?? null;
      const resolvedActiveMediaId = activeMediaId && latestMedia.some((m) => m.id === activeMediaId) ? activeMediaId : null;
      const normalizedAnnotations = annotations
        ? annotations.map((a, idx) => ({
            id: a.id?.trim() || `ann_${idx + 1}`,
            label: a.label.trim(),
            ...(a.note?.trim() ? { note: a.note.trim() } : {}),
            kind: a.kind ?? "info",
            ...(typeof a.x === "number" ? { x: a.x } : {}),
            ...(typeof a.y === "number" ? { y: a.y } : {}),
            ...(a.rect ? { rect: toRectTuple(a.rect) } : {}),
          }))
        : undefined;

      const buildComparison = (images: z.infer<typeof imageListSchema>["images"]) => {
        const byId = new Map<string, { width: number; height: number }>();
        for (const img of images) byId.set(img.id, { width: img.geometry.width, height: img.geometry.height });
        if (candidates && candidates.length >= 2) {
          latestComparison = {
            id: `cmp_${randomUUID().slice(0, 8)}`,
            title: comparisonTitle?.trim() || "Siril Visual Comparison",
            ...(comparisonPrompt?.trim() ? { prompt: comparisonPrompt.trim() } : {}),
            stf,
            rect: cropRect,
            candidates: candidates.map((c) => {
              const g = byId.get(c.viewId);
              return {
                viewId: c.viewId,
                label: c.label?.trim() || c.viewId,
                ...(c.summary?.trim() ? { summary: c.summary.trim() } : {}),
                ...(c.badge?.trim() ? { badge: c.badge.trim() } : {}),
                ...(c.stf ? { stf: c.stf } : {}),
                ...(g ? { width: g.width, height: g.height } : {}),
                exists: images.length === 0 ? true : byId.has(c.viewId),
              };
            }),
            createdAt: new Date().toISOString(),
          };
        }
        return latestComparison;
      };

      try {
        const target = source.bind ? await source.bind(instanceId) : source;
        const { images } = imageListSchema.parse(await target.request("image.list", {}));
        const comparison = buildComparison(images);
        const activeViewId = viewId ?? candidates?.[0]?.viewId ?? images[0]?.id ?? null;
        const effectiveCompareB = compareViewId ?? candidates?.[1]?.viewId ?? (images.length > 1 ? images[1]!.id : null);
        return {
          structuredContent: {
            data: {
              mode: "studio",
              host: SIRIL_HOST_INFO,
              connected: true,
              images,
              media: latestMedia,
              ...(resolvedActiveMediaId ? { activeMediaId: resolvedActiveMediaId } : {}),
              activeViewId,
              compareViewId: effectiveCompareB,
              tab: effectiveTab,
              drawer: effectiveDrawer,
              stf,
              ...(inspectMode !== undefined ? { inspectMode } : {}),
              ...(density !== undefined ? { density } : {}),
              ...(normalizedAnnotations !== undefined ? { annotations: normalizedAnnotations } : {}),
              ...(cropRect && !candidates ? { focusRect: cropRect } : {}),
              comparison,
              plan,
              planSummary,
              runtime: target.identity ?? null,
            },
          },
          content: [{
            type: "text" as const,
            text: `Bifrost Studio (Siril) opened (${images.length} view/snapshot${images.length === 1 ? "" : "s"}${activeViewId ? `, active: ${activeViewId}` : ""}).`,
          }],
        };
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        return {
          structuredContent: {
            data: {
              mode: "studio",
              host: SIRIL_HOST_INFO,
              connected: false,
              error: message,
              images: [],
              media: latestMedia,
              ...(resolvedActiveMediaId ? { activeMediaId: resolvedActiveMediaId } : {}),
              activeViewId: viewId ?? null,
              compareViewId: compareViewId ?? null,
              tab: effectiveTab,
              drawer: effectiveDrawer,
              stf,
              ...(inspectMode !== undefined ? { inspectMode } : {}),
              ...(density !== undefined ? { density } : {}),
              ...(normalizedAnnotations !== undefined ? { annotations: normalizedAnnotations } : {}),
              comparison: latestComparison,
              plan,
              planSummary,
              runtime: null,
            },
          },
          content: [{ type: "text" as const, text: `Bifrost Studio (Siril) opened (disconnected: ${message}).` }],
        };
      }
    },
    false,
    { title: "Bifrost Studio (Siril)", _meta: SIRIL_STUDIO_ENTRYPOINT_META },
  );

  defineTool(
    server,
    port,
    "bifrost_app_render",
    "App-only fast frame renderer for Bifrost Studio (Siril), with optional ROI screenshot capture to bifrost://roi/{captureId}.",
    {
      viewId: z.string().min(1),
      stf: stfModeSchema.default("auto"),
      rect: rectSchema.optional(),
      maxEdge: z.number().int().min(128).max(4096).default(1600),
      quality: z.number().int().min(40).max(100).default(90),
      saveCapture: z.boolean().optional(),
      clientDataUrl: z.string().min(32).max(14_000_000).optional(),
      captureLabel: z.string().min(1).max(120).optional(),
      captureWidth: z.number().int().positive().max(16384).optional(),
      captureHeight: z.number().int().positive().max(16384).optional(),
      instanceId: z.number().int().positive().max(Number.MAX_SAFE_INTEGER).optional(),
    },
    async ({ viewId, stf, rect, maxEdge, quality, saveCapture, clientDataUrl, captureLabel, captureWidth, captureHeight, instanceId }, target) => {
      const started = Date.now();
      if (clientDataUrl) {
        try {
          const { bytes, mimeType } = decodeImageDataUrl(clientDataUrl);
          const cropTuple = toRectTuple(rect);
          const w = captureWidth ?? (cropTuple ? Math.max(1, Math.round(cropTuple[2] - cropTuple[0])) : undefined);
          const h = captureHeight ?? (cropTuple ? Math.max(1, Math.round(cropTuple[3] - cropTuple[1])) : undefined);
          const saved = await saveRoiCapture({
            bytes,
            mimeType,
            label: captureLabel ?? viewId,
            ...(w !== undefined ? { width: w } : {}),
            ...(h !== undefined ? { height: h } : {}),
            ...(cropTuple ? { rect: cropTuple } : {}),
          });
          const renderMs = Date.now() - started;
          return {
            structuredContent: {
              data: {
                ...saved,
                viewId,
                dataUrl: clientDataUrl,
                ...(w !== undefined ? { width: w } : {}),
                ...(h !== undefined ? { height: h } : {}),
                ...(cropTuple ? { cropRect: cropTuple } : {}),
                stfMode: stf,
                renderMs,
                warnings: [],
              },
            },
            content: [{ type: "text" as const, text: JSON.stringify({ viewId, captureUri: saved.captureUri, captureFilePath: saved.captureFilePath, bytes: bytes.length, renderMs }) }],
          };
        } catch (err) {
          return jsonErrorContent(err);
        }
      }
      const targetPath = join(tmpdir(), `bifrost-siril-app-${randomUUID()}.jpg`);
      try {
        const bound = target.bind ? await target.bind(instanceId) : target;
        const raw = await bound.request("native.image.render", {
          viewId,
          outputPath: targetPath,
          stf,
          ...(rect ? { rect: [...rect] } : {}),
          maxEdge,
          quality,
        }) as Record<string, unknown>;
        const info = await stat(targetPath);
        if (!info.isFile() || info.size === 0) throw new Error(`App render produced an empty file for ${viewId}`);
        const bytes = await readFile(targetPath);
        const mime = typeof raw.mimeType === "string" ? raw.mimeType : "image/jpeg";
        const dataUrl = `data:${mime};base64,${bytes.toString("base64")}`;
        const renderMs = Date.now() - started;
        const cropRect = Array.isArray(raw.cropRect) ? raw.cropRect : [0, 0, Number(raw.sourceWidth ?? raw.width), Number(raw.sourceHeight ?? raw.height)];
        const resolvedViewId = typeof raw.viewId === "string" ? raw.viewId : viewId;
        const saved = saveCapture
          ? await saveRoiCapture({
              bytes,
              mimeType: mime,
              label: captureLabel ?? resolvedViewId,
              width: Number(raw.width),
              height: Number(raw.height),
              ...(cropRect.length === 4 ? { rect: [Number(cropRect[0]), Number(cropRect[1]), Number(cropRect[2]), Number(cropRect[3])] } : {}),
            })
          : null;
        return {
          structuredContent: {
            data: {
              viewId: resolvedViewId,
              dataUrl,
              mimeType: mime,
              width: Number(raw.width),
              height: Number(raw.height),
              sourceWidth: Number(raw.sourceWidth ?? raw.width),
              sourceHeight: Number(raw.sourceHeight ?? raw.height),
              cropRect,
              stfMode: typeof raw.stfMode === "string" ? raw.stfMode : stf,
              bytes: info.size,
              renderMs,
              warnings: Array.isArray(raw.warnings) ? raw.warnings : [],
              ...(saved ?? {}),
            },
          },
          content: [{
            type: "text" as const,
            text: JSON.stringify({
              viewId: resolvedViewId,
              width: raw.width,
              height: raw.height,
              bytes: info.size,
              renderMs,
              ...(saved ? { captureUri: saved.captureUri, captureFilePath: saved.captureFilePath } : {}),
            }),
          }],
        };
      } catch (err) {
        return jsonErrorContent(err);
      } finally {
        try { await unlink(targetPath); } catch {}
      }
    },
    false,
    { title: "Bifrost Studio Render (Siril)", _meta: APP_ONLY_META },
  );
}
