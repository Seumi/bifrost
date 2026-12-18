import { z } from "zod";
import { randomUUID } from "node:crypto";
import { readFile, stat, unlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { BifrostClient } from "@bifrost/engine/bifrost/client";
import type { BifrostPort } from "@bifrost/engine/bifrost/port";
import type { SirilSessionManager } from "@bifrost/engine/bifrost/siril-session";
import { execPjsrJson, jsonContent, jsonErrorContent } from "@bifrost/engine/pjsr/exec";
import { measureImageScript } from "@bifrost/engine/pjsr/measure-image";
import { renderScript } from "@bifrost/engine/pjsr/render";
import { renderCompareScript, exportDeliverableScript } from "@bifrost/engine/pjsr/advanced";
import { renderResultSchema } from "@bifrost/engine/pjsr/results";
import { recordArtifact, withArtifactWrite } from "@bifrost/engine/application/artifacts";
import { readActivePlan, summarizePlan } from "@bifrost/engine/application/plan-store";
import { optionalTools, type ServerOptions } from "../configuration.js";
import { defineTool } from "../tools/definition.js";
import { registerPixInsightExclusiveImageTools } from "../tools/image-management.js";
import { registerProcessingTools } from "../tools/processing.js";
import { registerWorkspaceTools } from "../tools/workspace.js";
import { registerExportTools } from "../tools/export.js";
import { registerAssetTools } from "../tools/assets.js";
import { registerPlanTools } from "../tools/plan.js";
import { STUDIO_MIME_TYPE, STUDIO_RESOURCE_URI, type StudioHostInfo } from "../tools/studio.js";
import { decodeImageDataUrl, registerRoiCaptureResource } from "../tools/roi-capture.js";
import { registerSirilExclusiveTools } from "../siril/tools-core.js";
import { SIRIL_HOST_INFO } from "../siril/tools-analysis.js";

declare const __BIFROST_VERSION__: string;
declare const __BIFROST_ICON_URI__: string;
const version = __BIFROST_VERSION__;
const iconUri = __BIFROST_ICON_URI__;

export type EngineName = "pixinsight" | "siril";

export interface UnifiedServerOptions extends ServerOptions {
  defaultEngine?: EngineName;
}

const PIXINSIGHT_HOST_INFO: StudioHostInfo = {
  engine: "pixinsight",
  displayName: "PixInsight",
  capabilities: {
    multiView: true,
    previews: true,
    history: true,
    syncHostStf: true,
    nativeMeasure: true,
    stfModes: ["auto", "auto_unlinked", "asis", "view"],
  },
};

const UNIFIED_STUDIO_ENTRYPOINT_META: Record<string, unknown> = {
  ui: { resourceUri: STUDIO_RESOURCE_URI },
  "ui/resourceUri": STUDIO_RESOURCE_URI,
  "com.google.antigravity/ui": {
    entrypoints: [
      { type: "aux_pane", title: "Bifrost Studio" },
      { type: "global", title: "Bifrost Studio" },
    ],
  },
};

const APP_ONLY_META: Record<string, unknown> = {
  ui: { visibility: ["app"] },
};

const engineParamSchema = z.enum(["pixinsight", "siril"]).optional()
  .describe("Target engine ('pixinsight' or 'siril'); omit to use the currently active Bifrost engine");
const rectSchema = z.array(z.number()).length(4);
const stfModeSchema = z.enum(["auto", "auto_unlinked", "asis", "view"]);
const inspectModeSchema = z.enum(["rgb", "r", "g", "b", "l", "clipping"]);
const densityModeSchema = z.enum(["guided", "pro"]);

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

const flatMetricSchema = z.object({
  kind: z.enum([
    "statistics", "noise", "gradient", "neutrality", "stars", "structure_color", "regions",
    "psf", "histogram", "wcs",
  ]),
  gridSize: z.number().int().min(2).max(9).optional(),
  boxFraction: z.number().min(0.01).max(0.2).optional(),
  mode: z.enum(["linear", "poststretch"]).optional(),
  signalChannel: z.enum(["R", "G", "B"]).optional(),
  targetSamples: z.number().int().min(1).max(1000000).optional(),
  maxStars: z.number().int().min(10).max(5000).optional(),
  rect: rectSchema.optional(),
  tileGrid: z.number().int().min(2).max(12).optional(),
  regions: z.array(z.object({ name: z.string().min(1), rect: rectSchema }).strict()).min(1).max(32).optional(),
  maskViewId: z.string().min(1).optional(),
  psfType: z.enum(["moffat", "moffat4", "moffat25", "gaussian"]).optional(),
  sensitivity: z.number().min(0.01).max(5).optional(),
  radialProfiles: z.number().int().min(0).max(20).optional(),
  includeLuminance: z.boolean().optional(),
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
    if (info.size > 15 * 1024 * 1024) throw new Error(`Media file '${item.label}' exceeds 15 MiB limit.`);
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
  for (const candidate of candidates) {
    try {
      return await readFile(candidate, "utf8");
    } catch {}
  }
  throw new Error(`Bifrost Studio UI bundle not found. Run 'npm run build'.`);
}

function toRectTuple(rect: number[] | undefined): [number, number, number, number] | undefined {
  if (!rect || rect.length !== 4) return undefined;
  return [rect[0]!, rect[1]!, rect[2]!, rect[3]!];
}

/**
 * Unified Bifrost MCP server combining PixInsight AND Siril behind ONE single
 * `Bifrost Studio` darkroom workbench with seamless live engine switching.
 */
export function createUnifiedServer(
  piClient: BifrostClient,
  sirilSession: SirilSessionManager,
  options: UnifiedServerOptions = {},
): McpServer {
  const enabled = optionalTools(options);
  const studioEnabled = Boolean(options.studio);
  let activeEngine: EngineName = options.defaultEngine ?? "pixinsight";
  let latestComparison: Record<string, unknown> | null = null;
  let latestMedia: LocalMediaItem[] = [];

  const server = new McpServer({
    name: "bifrost",
    version,
    icons: [{ src: iconUri, mimeType: "image/svg+xml", sizes: ["any"] }],
  });

  const resolveEngine = (requested?: EngineName): EngineName => {
    if (requested === "pixinsight" || requested === "siril") return requested;
    return activeEngine;
  };

  const portFor = (engine: EngineName): BifrostPort => (engine === "siril" ? sirilSession : piClient);

  const probeEngineAvailability = async () => {
    const [piInstances, sirilStatus] = await Promise.all([
      piClient.discoverInstances().catch(() => []),
      sirilSession.status().catch(() => null),
    ]);
    const piLive = piInstances.some((i) => i.live && i.compatible);
    const sirilLiveInst = sirilStatus?.instances.find((i) => i.live && i.compatible) ?? null;
    return [
      {
        engine: "pixinsight" as const,
        displayName: "PixInsight",
        connected: piLive,
      },
      {
        engine: "siril" as const,
        displayName: "Siril",
        connected: Boolean(sirilLiveInst),
        ...(sirilLiveInst?.runtime?.mode ? { mode: sirilLiveInst.runtime.mode } : {}),
        cliAvailable: Boolean(sirilStatus?.sirilCliPath),
      },
    ];
  };

  const buildStudioPayload = async (params: {
    engine?: EngineName;
    viewId?: string;
    compareViewId?: string;
    tab?: "viewer" | "compare" | "plan" | "metrics" | "history";
    drawer?: "none" | "plan" | "metrics" | "versions" | "views" | "history";
    stf?: "auto" | "auto_unlinked" | "asis" | "view";
    inspectMode?: "rgb" | "r" | "g" | "b" | "l" | "clipping";
    density?: "guided" | "pro";
    annotations?: Array<z.infer<typeof annotationItemSchema>>;
    media?: Array<z.infer<typeof mediaItemSchema>>;
    activeMediaId?: string;
    candidates?: Array<z.infer<typeof candidateItemSchema>>;
    comparisonTitle?: string;
    comparisonPrompt?: string;
    rect?: number[];
    instanceId?: number;
  }) => {
    const eng = resolveEngine(params.engine);
    if (params.engine) activeEngine = params.engine;
    const hostInfo = eng === "siril" ? SIRIL_HOST_INFO : PIXINSIGHT_HOST_INFO;
    if (params.media !== undefined) {
      latestMedia = params.media.length > 0 ? await loadLocalMedia(params.media) : [];
    }
    const [plan, availableEngines] = await Promise.all([
      readActivePlan().catch(() => null),
      probeEngineAvailability(),
    ]);
    const planSummary = summarizePlan(plan);
    const stf = params.stf ?? "auto";
    const effectiveTab = params.tab ?? (params.candidates && params.candidates.length >= 2 ? "compare" : "viewer");
    const rawDrawer = params.drawer ?? (effectiveTab === "plan" || effectiveTab === "metrics" ? effectiveTab : effectiveTab === "history" ? "versions" : "none");
    const effectiveDrawer = rawDrawer === "views" || rawDrawer === "history" ? "versions" : rawDrawer;
    const cropRect = toRectTuple(params.rect) ?? null;
    const resolvedActiveMediaId = params.activeMediaId && latestMedia.some((m) => m.id === params.activeMediaId)
      ? params.activeMediaId
      : null;
    const normalizedAnnotations = params.annotations
      ? params.annotations.map((a, idx) => ({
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
      for (const img of images) {
        byId.set(img.id, { width: img.geometry.width, height: img.geometry.height });
        for (const v of img.views) {
          if (!byId.has(v.id)) byId.set(v.id, { width: img.geometry.width, height: img.geometry.height });
        }
      }
      if (params.candidates && params.candidates.length >= 2) {
        latestComparison = {
          id: `cmp_${randomUUID().slice(0, 8)}`,
          title: params.comparisonTitle?.trim() || "Visual Comparison",
          ...(params.comparisonPrompt?.trim() ? { prompt: params.comparisonPrompt.trim() } : {}),
          stf,
          rect: cropRect,
          candidates: params.candidates.map((c) => {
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
      const source = portFor(eng);
      const target = source.bind ? await source.bind(params.instanceId) : source;
      const { images } = imageListSchema.parse(await target.request("image.list", {}));
      const comparison = buildComparison(images);
      const activeViewId = params.viewId ?? params.candidates?.[0]?.viewId ?? images[0]?.id ?? null;
      const effectiveCompareB = params.compareViewId ?? params.candidates?.[1]?.viewId ?? (eng === "siril" && images.length > 1 ? images[1]!.id : null);
      // Mark active engine as connected in availability list since bind() succeeded
      const updatedAvail = availableEngines.map((e) => e.engine === eng ? { ...e, connected: true } : e);
      return {
        structuredContent: {
          data: {
            mode: "studio",
            host: hostInfo,
            availableEngines: updatedAvail,
            connected: true,
            images,
            media: latestMedia,
            ...(resolvedActiveMediaId ? { activeMediaId: resolvedActiveMediaId } : {}),
            activeViewId,
            compareViewId: effectiveCompareB,
            tab: effectiveTab,
            drawer: effectiveDrawer,
            stf,
            ...(params.inspectMode !== undefined ? { inspectMode: params.inspectMode } : {}),
            ...(params.density !== undefined ? { density: params.density } : {}),
            ...(normalizedAnnotations !== undefined ? { annotations: normalizedAnnotations } : {}),
            ...(cropRect && !params.candidates ? { focusRect: cropRect } : {}),
            comparison,
            plan,
            planSummary,
            runtime: target.identity ?? null,
          },
        },
        content: [{
          type: "text" as const,
          text: `Bifrost Studio opened [${hostInfo.displayName}] (${images.length} view${images.length === 1 ? "" : "s"}${activeViewId ? `, active: ${activeViewId}` : ""}).`,
        }],
      };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      return {
        structuredContent: {
          data: {
            mode: "studio",
            host: hostInfo,
            availableEngines,
            connected: false,
            error: message,
            images: [],
            media: latestMedia,
            ...(resolvedActiveMediaId ? { activeMediaId: resolvedActiveMediaId } : {}),
            activeViewId: params.viewId ?? null,
            compareViewId: params.compareViewId ?? null,
            tab: effectiveTab,
            drawer: effectiveDrawer,
            stf,
            ...(params.inspectMode !== undefined ? { inspectMode: params.inspectMode } : {}),
            ...(params.density !== undefined ? { density: params.density } : {}),
            ...(normalizedAnnotations !== undefined ? { annotations: normalizedAnnotations } : {}),
            comparison: latestComparison,
            plan,
            planSummary,
            runtime: null,
          },
        },
        content: [{
          type: "text" as const,
          text: `Bifrost Studio opened [${hostInfo.displayName} disconnected: ${message}].`,
        }],
      };
    }
  };

  // Single unified MCP App resource (opt-in via BIFROST_ENABLE_STUDIO=1)
  if (studioEnabled && typeof server.registerResource === "function") {
    server.registerResource(
      "Bifrost Studio",
      STUDIO_RESOURCE_URI,
      {
        title: "Bifrost Studio",
        description:
          "Unified PixInsight & Siril astrophotography darkroom workbench, A/B Split & Blink comparator, 3x3 Aberration Inspector, Sensor Tilt square, 32-bit Star Post-Processing Audit, and Processing Plan.",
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

  // --- Shared Dual-Engine Tools (route cleanly to PixInsight or Siril) ---

  defineTool(
    server,
    piClient,
    "list_open_images",
    "List open images/views in PixInsight or active canvas + 32-bit snapshots in Siril.",
    { engine: engineParamSchema, instanceId: z.number().int().positive().optional() },
    async ({ engine, instanceId }) => {
      const eng = resolveEngine(engine);
      const source = portFor(eng);
      const target = source.bind ? await source.bind(instanceId) : source;
      const raw = await target.request("image.list", {}) as Record<string, unknown>;
      return jsonContent({ ...raw, engine: eng, runtime: target.identity ?? null });
    },
    false,
  );

  defineTool(
    server,
    piClient,
    "inspect_image",
    "Inspect full image metadata, geometry, bit depth, astrometry/WCS, statistics, and keywords on PixInsight or Siril.",
    {
      engine: engineParamSchema,
      viewId: z.string().min(1).optional().describe("Target view/snapshot ID (Siril defaults to 'current'; PixInsight accepts viewId or imageId)"),
      imageId: z.string().min(1).optional().describe("Alias for viewId (PixInsight compatibility)"),
      propertyIds: z.array(z.string().min(1)).max(100).default([]),
      includeKeywords: z.boolean().default(true),
      instanceId: z.number().int().positive().optional(),
    },
    async ({ engine, viewId, imageId, propertyIds, includeKeywords, instanceId }) => {
      const eng = resolveEngine(engine);
      const source = portFor(eng);
      const target = source.bind ? await source.bind(instanceId) : source;
      if (eng === "siril") {
        const data = await target.request("image.describe", {
          ...(viewId ?? imageId ? { viewId: viewId ?? imageId } : {}),
          includeKeywords,
        });
        return jsonContent({ ...(data as Record<string, unknown>), engine: eng, runtime: target.identity ?? null });
      }
      const id = imageId ?? viewId;
      if (!id) return jsonErrorContent(new Error("imageId or viewId is required for PixInsight inspect_image"));
      return jsonContent(await target.request("image.describe", { imageId: id, propertyIds }));
    },
    false,
  );

  defineTool(
    server,
    piClient,
    "open_image",
    "Open an astronomical image file (XISF, FITS, TIFF, RAW, PNG, JPEG) in PixInsight or Siril.",
    {
      engine: engineParamSchema,
      filePath: z.string().min(1).describe("Absolute path to image file"),
      imageId: z.string().optional().describe("PixInsight: requested window ID"),
      formatHints: z.string().optional().describe("PixInsight: input format hints"),
      copy: z.boolean().default(false).describe("PixInsight: open as copy"),
      visible: z.boolean().default(true).describe("PixInsight: show window"),
      setWorkingDir: z.boolean().default(false).describe("Siril: switch working directory to file's folder"),
      instanceId: z.number().int().positive().optional(),
    },
    async ({ engine, filePath, imageId, formatHints, copy, visible, setWorkingDir, instanceId }) => {
      const eng = resolveEngine(engine);
      const source = portFor(eng);
      const target = source.bind ? await source.bind(instanceId) : source;
      if (eng === "siril") {
        const data = await target.request("image.open", { filePath, setWorkingDir });
        return jsonContent({ ...(data as Record<string, unknown>), engine: eng, runtime: target.identity ?? null });
      }
      const args: Record<string, string | boolean> = { path: filePath, copy, visible };
      if (imageId !== undefined) args.imageId = imageId;
      if (formatHints !== undefined) args.formatHints = formatHints;
      return jsonContent(await target.request("image.open", args));
    },
    false,
  );

  defineTool(
    server,
    piClient,
    "save_image",
    "Save an image in PixInsight (XISF/FITS/TIFF/PNG/JPEG, including non-destructive deliverable export) or Siril (FITS/TIFF/PNG/JPEG).",
    {
      engine: engineParamSchema,
      viewId: z.string().optional().describe("PixInsight: main view ID to save"),
      filePath: z.string().min(1).describe("Output file path"),
      overwrite: z.boolean().default(false),
      strict: z.boolean().default(true),
      compression: z.enum(["zlib+sh", "zstd+sh", "lz4+sh", "lz4hc+sh", "zlib", "zstd", "lz4", "lz4hc", "none"]).default("zlib+sh"),
      formatHints: z.string().optional(),
      bitDepth: z.enum(["8", "16", "32f"]).optional(),
      bits: z.number().int().optional().describe("Siril TIFF bit depth (8, 16, or 32)"),
      iccProfile: z.string().min(1).optional(),
      maxEdge: z.number().int().min(128).max(16384).optional(),
      quality: z.number().int().min(10).max(100).optional(),
      instanceId: z.number().int().positive().optional(),
    },
    async ({ engine, viewId, filePath, overwrite, strict, compression, formatHints, bitDepth, bits, iccProfile, maxEdge, quality, instanceId }) => {
      const eng = resolveEngine(engine);
      const source = portFor(eng);
      const bound = source.bind ? await source.bind(instanceId) : source;
      if (eng === "siril") {
        const data = await bound.request("image.save", {
          filePath,
          ...(bits !== undefined ? { bits } : {}),
          ...(quality !== undefined ? { quality } : {}),
        });
        return jsonContent({ ...(data as Record<string, unknown>), engine: eng, runtime: bound.identity ?? null });
      }
      if (!viewId) return jsonErrorContent(new Error("viewId is required for PixInsight save_image"));
      const isDeliverable = bitDepth !== undefined || iccProfile !== undefined || maxEdge !== undefined || quality !== undefined;
      if (isDeliverable) {
        return await withArtifactWrite(filePath, async () => {
          const result = await execPjsrJson(bound, exportDeliverableScript({
            viewId, outputPath: filePath, overwrite,
            ...(bitDepth !== undefined ? { bitDepth } : {}),
            ...(iccProfile !== undefined ? { iccProfile } : {}),
            ...(maxEdge !== undefined ? { maxEdge } : {}),
            ...(quality !== undefined ? { quality } : {}),
          }));
          const artifact = await recordArtifact(filePath, null, { kind: "image" });
          return jsonContent({ ...(result as Record<string, unknown>), artifact });
        });
      }
      const isXisf = extname(filePath).toLowerCase() === ".xisf";
      const hints = formatHints ?? (isXisf ? (compression === "none" ? "compression-codec none" : `compression-codec ${compression}`) : "");
      return await withArtifactWrite(filePath, async () => {
        const saved = await bound.request("image.save", {
          imageId: viewId, path: filePath, overwrite, strict, formatHints: hints,
        }) as Record<string, unknown>;
        const artifact = await recordArtifact(String(saved.path ?? filePath), (saved.source as never) ?? null, { kind: "image" });
        return jsonContent({ ...saved, artifact });
      });
    },
    false,
  );

  defineTool(
    server,
    piClient,
    "get_history",
    "Read processing history and undo/redo state on PixInsight or Siril.",
    {
      engine: engineParamSchema,
      viewId: z.string().min(1).optional(),
      includeEntries: z.boolean().default(true),
      offset: z.number().int().nonnegative().default(0),
      limit: z.number().int().min(1).max(100).default(10),
      sourceLimit: z.number().int().min(0).max(65536).default(4096),
      instanceId: z.number().int().positive().optional(),
    },
    async ({ engine, viewId, includeEntries, offset, limit, sourceLimit, instanceId }) => {
      const eng = resolveEngine(engine);
      const source = portFor(eng);
      const target = source.bind ? await source.bind(instanceId) : source;
      if (eng === "siril") {
        const data = await target.request("history.get", viewId ? { viewId } : {});
        return jsonContent({ ...(data as Record<string, unknown>), engine: eng, runtime: target.identity ?? null });
      }
      if (!viewId) return jsonErrorContent(new Error("viewId is required for PixInsight get_history"));
      const data = await target.request(
        includeEntries ? "history.list" : "history.describe",
        includeEntries ? { viewId, offset, limit, sourceLimit } : { viewId },
      ) as Record<string, unknown>;
      const bookmark = await target.request("history.checkpoint", { viewId }) as Record<string, unknown>;
      return jsonContent({ ...data, ...bookmark, runtime: target.identity ?? null });
    },
    false,
  );

  defineTool(
    server,
    piClient,
    "seek_history",
    "Undo, redo, or jump to a history position/bookmark on PixInsight or Siril.",
    {
      engine: engineParamSchema,
      target: z.union([
        z.object({ kind: z.literal("position"), viewId: z.string().min(1), position: z.number().int().nonnegative() }).strict(),
        z.object({ kind: z.literal("checkpoint"), checkpoint: z.record(z.unknown()) }).strict(),
      ]).optional().describe("PixInsight history navigation target"),
      viewId: z.string().min(1).optional(),
      delta: z.number().int().min(-50).max(50).optional().describe("Siril relative undo/redo steps"),
      position: z.number().int().nonnegative().optional().describe("Siril target history position"),
      saveUndoLabel: z.string().min(1).max(68).optional().describe("Siril: save named undo checkpoint"),
      instanceId: z.number().int().positive().optional(),
    },
    async ({ engine, target: dest, delta, position, saveUndoLabel, instanceId }) => {
      const eng = resolveEngine(engine);
      const source = portFor(eng);
      const bound = source.bind ? await source.bind(instanceId) : source;
      if (eng === "siril") {
        if (saveUndoLabel) return jsonContent(await bound.request("history.save_undo", { label: saveUndoLabel }));
        const pos = position ?? (dest && dest.kind === "position" ? dest.position : undefined);
        return jsonContent(await bound.request("history.seek", {
          ...(delta !== undefined ? { delta } : {}),
          ...(pos !== undefined ? { position: pos } : {}),
        }));
      }
      if (!dest) return jsonErrorContent(new Error("target is required for PixInsight seek_history"));
      return jsonContent(
        dest.kind === "checkpoint"
          ? await bound.request("history.restore", { checkpoint: dest.checkpoint as never })
          : await bound.request("history.seek", { viewId: dest.viewId, position: dest.position }),
      );
    },
    false,
  );

  defineTool(
    server,
    piClient,
    "measure_image",
    "Run 32-bit scientific measurements on PixInsight (native C++20 PCL + PJSR) or Siril (32-bit NumPy): " +
      "histogram, noise, gradient, neutrality, psf (5-zone tilt square + 32-bit Star Post-Processing Artifact Audit), wcs, statistics.",
    {
      engine: engineParamSchema,
      viewIds: z.array(z.string().min(1)).min(1).max(8),
      metrics: z.array(flatMetricSchema).min(1).max(16).default([{ kind: "histogram" }]),
      instanceId: z.number().int().positive().optional(),
    },
    async ({ engine, viewIds, metrics, instanceId }) => {
      const eng = resolveEngine(engine);
      const source = portFor(eng);
      const bound = source.bind ? await source.bind(instanceId) : source;

      if (eng === "siril") {
        let complete = true;
        const measurements: Array<Record<string, unknown>> = [];
        for (let idx = 0; idx < metrics.length; ++idx) {
          const m = metrics[idx]!;
          const op = m.kind === "statistics" ? "native.image.histogram" : `native.image.${m.kind}`;
          for (const viewId of viewIds) {
            const reqArgs: Record<string, unknown> = { viewId };
            if (m.rect) reqArgs.rect = [...m.rect];
            if (m.includeLuminance !== undefined) reqArgs.includeLuminance = m.includeLuminance;
            if (m.gridSize !== undefined) reqArgs.gridSize = m.gridSize;
            if (m.boxFraction !== undefined) reqArgs.boxFraction = m.boxFraction;
            if (m.mode !== undefined) reqArgs.mode = m.mode;
            if (m.signalChannel !== undefined) reqArgs.signalChannel = m.signalChannel;
            if (m.targetSamples !== undefined) reqArgs.targetSamples = m.targetSamples;
            if (m.psfType !== undefined) reqArgs.psfType = m.psfType;
            if (m.maxStars !== undefined) reqArgs.maxStars = m.maxStars;
            if (m.radialProfiles !== undefined) reqArgs.radialProfiles = m.radialProfiles;
            if (m.pixelPoints) reqArgs.pixelPoints = m.pixelPoints;
            if (m.celestialPoints) reqArgs.celestialPoints = m.celestialPoints;
            try {
              const data = await bound.request(op, reqArgs as never);
              measurements.push({ metricIndex: idx, kind: m.kind, viewIds: [viewId], ok: true, data });
            } catch (err) {
              complete = false;
              measurements.push({ metricIndex: idx, kind: m.kind, viewIds: [viewId], ok: false, error: { message: err instanceof Error ? err.message : String(err) } });
            }
          }
        }
        const res = jsonContent({ complete, sourceStateUnchanged: true, measurements, engine: eng, runtime: bound.identity ?? null });
        return complete ? res : { ...res, isError: true };
      }

      // PixInsight path: native C++20 PCL ops + PJSR fallback
      const advertisedOps = new Set(bound.identity?.operations ?? []);
      const nativeOnly = new Set(["psf", "histogram", "wcs"]);
      const pjsrItems: Array<{ origIndex: number; metric: Record<string, unknown> }> = [];
      const measurements: Array<Record<string, unknown>> = [];
      let complete = true;

      for (let i = 0; i < metrics.length; ++i) {
        const m = metrics[i]!;
        const nativeOp = m.kind === "psf" ? "native.image.psf"
          : m.kind === "histogram" ? "native.image.histogram"
            : m.kind === "wcs" ? "native.image.wcs"
              : m.kind === "gradient" && advertisedOps.has("native.image.gradient") ? "native.image.gradient"
                : m.kind === "neutrality" && advertisedOps.has("native.image.neutrality") ? "native.image.neutrality"
                  : null;
        if (nativeOp || nativeOnly.has(m.kind)) {
          const op = nativeOp ?? `native.image.${m.kind}`;
          for (const viewId of viewIds) {
            const reqArgs: Record<string, unknown> = { viewId };
            if (m.psfType) reqArgs.psfType = m.psfType;
            if (m.maxStars !== undefined) reqArgs.maxStars = m.maxStars;
            if (m.sensitivity !== undefined) reqArgs.sensitivity = m.sensitivity;
            if (m.radialProfiles !== undefined) reqArgs.radialProfiles = m.radialProfiles;
            if (m.includeLuminance !== undefined) reqArgs.includeLuminance = m.includeLuminance;
            if (m.rect) reqArgs.rect = [...m.rect];
            if (m.gridSize !== undefined) reqArgs.gridSize = m.gridSize;
            if (m.boxFraction !== undefined) reqArgs.boxFraction = m.boxFraction;
            if (m.mode !== undefined) reqArgs.mode = m.mode;
            if (m.signalChannel !== undefined) reqArgs.signalChannel = m.signalChannel;
            if (m.targetSamples !== undefined) reqArgs.targetSamples = m.targetSamples;
            if (m.pixelPoints) reqArgs.pixelPoints = m.pixelPoints;
            if (m.celestialPoints) reqArgs.celestialPoints = m.celestialPoints;
            try {
              const data = await bound.request(op, reqArgs as never);
              measurements.push({ metricIndex: i, kind: m.kind, viewIds: [viewId], ok: true, data });
            } catch (err) {
              complete = false;
              measurements.push({ metricIndex: i, kind: m.kind, viewIds: [viewId], ok: false, error: { message: err instanceof Error ? err.message : String(err) } });
            }
          }
        } else {
          pjsrItems.push({ origIndex: i, metric: m as unknown as Record<string, unknown> });
        }
      }

      if (pjsrItems.length > 0) {
        const pjsrRes = await execPjsrJson(
          bound,
          measureImageScript(viewIds, pjsrItems.map((x) => x.metric as never)),
          pjsrItems.some((x) => x.metric.kind === "stars") ? 600000 : undefined,
        ) as { complete?: boolean; measurements?: Array<Record<string, unknown>> };
        if (pjsrRes.complete === false) complete = false;
        for (const item of pjsrRes.measurements ?? []) {
          const origIndex = pjsrItems[Number(item.metricIndex)]?.origIndex ?? Number(item.metricIndex);
          measurements.push({ ...item, metricIndex: origIndex });
        }
      }

      measurements.sort((a, b) => Number(a.metricIndex) - Number(b.metricIndex));
      const res = jsonContent({ complete, sourceStateUnchanged: true, measurements, engine: eng, runtime: bound.identity ?? null });
      return complete ? res : { ...res, isError: true };
    },
    false,
  );

  defineTool(
    server,
    piClient,
    "render_view",
    "Render an image view or snapshot from PixInsight or Siril to a preview image (supports linked/unlinked STF, asis, 1:1 rect crop, and inline MCP image return).",
    {
      engine: engineParamSchema,
      viewId: z.string().min(1).optional(),
      viewIds: z.array(z.string().min(1)).min(2).max(4).optional().describe("PixInsight: 2-4 view side-by-side comparison plate"),
      labels: z.array(z.string().min(1)).max(4).optional(),
      columns: z.number().int().min(1).max(4).optional(),
      outputPath: z.string().optional(),
      stf: stfModeSchema.optional(),
      rect: rectSchema.optional(),
      maxEdge: z.number().int().min(128).max(8192).optional(),
      quality: z.number().int().min(10).max(100).optional(),
      inline: z.boolean().optional(),
      instanceId: z.number().int().positive().optional(),
    },
    async ({ engine, viewId, viewIds, labels, columns, outputPath, stf, rect, maxEdge, quality, inline, instanceId }) => {
      const eng = resolveEngine(engine);
      const source = portFor(eng);
      const bound = source.bind ? await source.bind(instanceId) : source;
      const keepFile = Boolean(outputPath);
      const targetPath = outputPath ? resolve(outputPath) : join(tmpdir(), `bifrost-render-${randomUUID()}.jpg`);
      const started = Date.now();
      try {
        if (eng === "pixinsight" && viewIds) {
          const res = await execPjsrJson(bound, renderCompareScript({
            viewIds, outputPath: targetPath,
            ...(labels ? { labels } : {}),
            stf: stf ?? "asis",
            ...(rect ? { rect: toRectTuple(rect)! } : {}),
            maxTileEdge: Math.min(2048, maxEdge ?? 900),
            ...(columns ? { columns } : {}),
            quality: quality ?? 93,
          })) as Record<string, unknown>;
          const bytes = await readFile(targetPath);
          const meta = { ...res, bytes: bytes.length, renderMs: Date.now() - started, engine: eng };
          return {
            structuredContent: { data: meta },
            content: [
              { type: "image" as const, data: bytes.toString("base64"), mimeType: "image/jpeg" },
              { type: "text" as const, text: JSON.stringify(meta) },
            ],
          };
        }

        const resolvedViewId = viewId ?? (eng === "siril" ? "current" : "");
        if (!resolvedViewId) return jsonErrorContent(new Error("viewId is required"));
        const effectiveStf = stf ?? "auto";
        const effectiveMaxEdge = maxEdge ?? 1600;
        const effectiveQuality = quality ?? 92;

        let raw: Record<string, unknown>;
        const useNative = eng === "siril" || Boolean(bound.identity?.operations?.includes("native.image.render"));
        if (useNative) {
          raw = await bound.request("native.image.render", {
            viewId: resolvedViewId,
            outputPath: targetPath,
            stf: effectiveStf,
            ...(rect ? { rect: [...rect] } : {}),
            maxEdge: effectiveMaxEdge,
            quality: effectiveQuality,
          }) as Record<string, unknown>;
        } else {
          raw = await execPjsrJson(
            bound,
            renderScript(resolvedViewId, targetPath, effectiveStf, toRectTuple(rect), undefined, effectiveQuality, undefined, effectiveMaxEdge),
            undefined,
            renderResultSchema,
          ) as unknown as Record<string, unknown>;
        }
        const info = await stat(targetPath);
        const bytes = await readFile(targetPath);
        const mimeType = typeof raw.mimeType === "string" ? raw.mimeType : "image/jpeg";
        const meta = { ...raw, bytes: info.size, renderMs: Date.now() - started, engine: eng, ...(keepFile ? { outputPath: targetPath } : {}) };
        const useInline = inline ?? !keepFile;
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
    false,
  );

  // --- Opt-in Unified Bifrost Studio Entrypoint (hidden unless BIFROST_ENABLE_STUDIO=1) ---

  if (studioEnabled) {
  const saveRoiCapture = registerRoiCaptureResource(server);
  defineTool(
    server,
    piClient,
    "open_studio",
    "Open or update the unified Bifrost Studio astrophotography darkroom workbench supporting BOTH PixInsight and Siril inside one workspace. " +
      "Users can switch engines live between PixInsight and Siril right inside the Studio topbar.",
    {
      engine: engineParamSchema,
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
    async (args) => {
      try {
        return await buildStudioPayload(args);
      } catch (err) {
        return jsonErrorContent(err);
      }
    },
    false,
    { title: "Bifrost Studio", _meta: UNIFIED_STUDIO_ENTRYPOINT_META },
  );

  defineTool(
    server,
    piClient,
    "bifrost_app_render",
    "App-only fast frame renderer for unified Bifrost Studio (PixInsight & Siril), with optional ROI screenshot capture to bifrost://roi/{captureId}.",
    {
      engine: engineParamSchema,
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
    },
    async ({ engine, viewId, stf, rect, maxEdge, quality, saveCapture, clientDataUrl, captureLabel, captureWidth, captureHeight }) => {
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
      const eng = resolveEngine(engine);
      const source = portFor(eng);
      const targetPath = join(tmpdir(), `bifrost-app-${randomUUID()}.jpg`);
      try {
        const bound = source.bind ? await source.bind() : source;
        const useNative = eng === "siril" || Boolean(bound.identity?.operations?.includes("native.image.render"));
        let raw: Record<string, unknown>;
        if (useNative) {
          raw = await bound.request("native.image.render", {
            viewId,
            outputPath: targetPath,
            stf,
            ...(rect ? { rect: [...rect] } : {}),
            maxEdge,
            quality,
          }) as Record<string, unknown>;
        } else {
          raw = await execPjsrJson(
            bound,
            renderScript(viewId, targetPath, stf, toRectTuple(rect), undefined, quality, undefined, maxEdge),
            undefined,
            renderResultSchema,
          ) as unknown as Record<string, unknown>;
        }
        const info = await stat(targetPath);
        if (!info.isFile() || info.size === 0) throw new Error(`App render produced an empty file for ${viewId}`);
        const bytes = await readFile(targetPath);
        const mime = typeof raw.mimeType === "string" ? raw.mimeType : "image/jpeg";
        const dataUrl = `data:${mime};base64,${bytes.toString("base64")}`;
        const renderMs = Date.now() - started;
        const sourceWidth = Number(raw.sourceWidth ?? raw.width);
        const sourceHeight = Number(raw.sourceHeight ?? raw.height);
        const cropRect = Array.isArray(raw.cropRect) ? raw.cropRect : (rect ? [...rect] : [0, 0, sourceWidth, sourceHeight]);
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
              sourceWidth,
              sourceHeight,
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
              engine: eng,
              viewId: resolvedViewId,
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
    { title: "Bifrost Studio Render", _meta: APP_ONLY_META },
  );

  defineTool(
    server,
    piClient,
    "bifrost_app_switch_engine",
    "App-only instant engine switcher for Bifrost Studio (switches live between PixInsight and Siril).",
    {
      engine: z.enum(["pixinsight", "siril"]).describe("Target engine to activate in Bifrost Studio"),
    },
    async ({ engine }) => {
      activeEngine = engine;
      return buildStudioPayload({ engine });
    },
    false,
    { title: "Switch Bifrost Engine", _meta: APP_ONLY_META },
  );
  }

  defineTool(
    server,
    piClient,
    "list_instances",
    "Discover all live PixInsight AND Siril (Live GUI & headless siril-cli) Bifrost instances, switch the active default engine, or start/stop the managed Siril CLI worker.",
    {
      setActiveEngine: z.enum(["pixinsight", "siril"]).optional().describe("Switch the default active engine for subsequent calls"),
      sirilAction: z.enum(["none", "spawn_cli", "stop_cli", "auto"]).default("none").describe("Optional lifecycle action for Siril CLI worker"),
    },
    async ({ setActiveEngine, sirilAction }) => {
      if (setActiveEngine) activeEngine = setActiveEngine;
      let spawnedSlot: number | undefined;
      let stoppedCli: boolean | undefined;
      if (sirilAction === "spawn_cli") spawnedSlot = await sirilSession.ensureHeadlessCli();
      else if (sirilAction === "stop_cli") stoppedCli = await sirilSession.stopHeadlessCli();
      else if (sirilAction === "auto") sirilSession.selectInstance(null);

      const [piInstances, sirilStatus] = await Promise.all([
        piClient.discoverInstances().catch(() => []),
        sirilSession.status(),
      ]);
      return jsonContent({
        activeEngine,
        pixinsight: {
          homeDir: piClient.getHomeDir(),
          defaultInstanceId: piClient.getInstanceId(),
          endpoint: piClient.getEndpoint(),
          instances: piInstances,
        },
        siril: {
          ...sirilStatus,
          ...(spawnedSlot !== undefined ? { spawnedSlot } : {}),
          ...(stoppedCli !== undefined ? { stopped: stoppedCli } : {}),
        },
      });
    },
    false,
  );

  // --- Collaborative Plan & Review (opt-in with Studio) ---
  if (studioEnabled) {
    registerPlanTools(server, piClient);
  }

  // --- PixInsight-Exclusive Tools ---
  registerPixInsightExclusiveImageTools(server, piClient);
  registerProcessingTools(server, piClient);
  registerWorkspaceTools(server, piClient);
  if (enabled.has("export_container")) registerExportTools(server, piClient);
  if (enabled.has("discover_assets")) registerAssetTools(server, piClient);

  // --- Siril-Exclusive Tools ---
  registerSirilExclusiveTools(server, sirilSession);

  return server;
}
