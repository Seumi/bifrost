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
import { SasproSessionManager } from "@bifrost/engine/bifrost/saspro-session";
import { execPjsrJson, jsonContent, jsonErrorContent } from "@bifrost/engine/pjsr/exec";
import { measureImageScript } from "@bifrost/engine/pjsr/measure-image";
import { renderScript } from "@bifrost/engine/pjsr/render";
import { renderCompareScript, exportDeliverableScript } from "@bifrost/engine/pjsr/advanced";
import { queryFieldObjectsScript } from "@bifrost/engine/pjsr/catalogs";
import { cloneImageScript, manageWindowsScript, setMaskScript } from "@bifrost/engine/pjsr/workspace";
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
import { registerSubframeTools } from "../tools/subframes.js";
import { STUDIO_MIME_TYPE, STUDIO_RESOURCE_URI, type StudioHostInfo } from "../tools/studio.js";
import { decodeImageDataUrl, registerRoiCaptureResource } from "../tools/roi-capture.js";
import { registerSirilExclusiveTools } from "../siril/tools-core.js";
import { SIRIL_HOST_INFO } from "../siril/tools-analysis.js";
import { registerSasproExclusiveTools } from "../saspro/tools-core.js";
import { SASPRO_HOST_INFO } from "../saspro/tools-analysis.js";

declare const __BIFROST_VERSION__: string;
declare const __BIFROST_ICON_URI__: string;
const version = __BIFROST_VERSION__;
const iconUri = __BIFROST_ICON_URI__;

export type EngineName = "pixinsight" | "siril" | "saspro";

export interface UnifiedServerOptions extends ServerOptions {
  defaultEngine?: EngineName;
  sasproSession?: SasproSessionManager;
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

const engineParamSchema = z.enum(["pixinsight", "siril", "saspro"]).optional()
  .describe("Target engine ('pixinsight', 'siril', or 'saspro'); omit to use the currently active Bifrost engine");
const rectSchema = z.array(z.number()).length(4);
const displayFunctionSchema = z.array(z.array(z.number()).length(5)).length(4);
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
    "statistics", "noise", "noise_spectrum", "color_spectrum", "diff_audit", "channel_regression", "artifact_scan",
    "gradient", "neutrality", "stars", "structure_color", "regions", "psf", "histogram", "wcs",
  ]),
  gridSize: z.number().int().min(2).max(9).optional(),
  boxFraction: z.number().min(0.01).max(0.2).optional(),
  mode: z.enum(["linear", "poststretch", "pcs_continuum", "hdr_scale"]).optional(),
  signalChannel: z.enum(["R", "G", "B"]).optional(),
  targetSamples: z.number().int().min(1).max(1000000).optional(),
  maxStars: z.number().int().min(10).max(5000).optional(),
  rect: rectSchema.optional(),
  baselineViewId: z.string().min(1).optional(),
  truthViewId: z.string().min(1).optional(),
  referenceViewId: z.string().min(1).optional(),
  referencePath: z.string().min(1).optional(),
  includeBackground: z.boolean().optional(),
  maxTrails: z.number().int().min(1).max(32).optional(),
  trailSnrThreshold: z.number().min(3).max(30).optional(),
  maxHaloStars: z.number().int().min(1).max(32).optional(),
  maxHaloRadiusPx: z.number().int().min(30).max(300).optional(),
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
 * Unified Bifrost MCP server combining PixInsight, Siril 1.4+, AND Seti Astro Suite Pro 2.x
 * behind ONE server with seamless live engine switching.
 */
export function createUnifiedServer(
  piClient: BifrostClient,
  sirilSession: SirilSessionManager,
  options: UnifiedServerOptions = {},
): McpServer {
  const enabled = optionalTools(options);
  const studioEnabled = Boolean(options.studio);
  const sasproSession = options.sasproSession ?? new SasproSessionManager();
  let activeEngine: EngineName = options.defaultEngine ?? "pixinsight";
  let latestComparison: Record<string, unknown> | null = null;
  let latestMedia: LocalMediaItem[] = [];

  const server = new McpServer({
    name: "bifrost",
    version,
    icons: [{ src: iconUri, mimeType: "image/svg+xml", sizes: ["any"] }],
  });

  const resolveEngine = (requested?: EngineName): EngineName => {
    if (requested === "pixinsight" || requested === "siril" || requested === "saspro") return requested;
    return activeEngine;
  };

  const portFor = (engine: EngineName): BifrostPort =>
    engine === "siril" ? sirilSession : engine === "saspro" ? sasproSession : piClient;

  const hostInfoFor = (engine: EngineName): StudioHostInfo =>
    engine === "siril" ? SIRIL_HOST_INFO : engine === "saspro" ? SASPRO_HOST_INFO : PIXINSIGHT_HOST_INFO;

  const probeEngineAvailability = async () => {
    const [piInstances, sirilStatus, sasproStatus] = await Promise.all([
      piClient.discoverInstances().catch(() => []),
      sirilSession.status().catch(() => null),
      sasproSession.status().catch(() => null),
    ]);
    const piLive = piInstances.some((i) => i.live && i.compatible);
    const sirilLiveInst = sirilStatus?.instances.find((i) => i.live && i.compatible) ?? null;
    const sasproLiveInst = sasproStatus?.instances.find((i) => i.live && i.compatible) ?? null;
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
      {
        engine: "saspro" as const,
        displayName: "SASpro",
        connected: Boolean(sasproLiveInst),
        ...(sasproLiveInst?.runtime?.mode ? { mode: sasproLiveInst.runtime.mode } : {}),
        cliAvailable: Boolean(sasproStatus?.sasproBinaryPath),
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
    const hostInfo = hostInfoFor(eng);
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
      const effectiveCompareB = params.compareViewId ?? params.candidates?.[1]?.viewId ?? ((eng === "siril" || eng === "saspro") && images.length > 1 ? images[1]!.id : null);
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
          "Unified PixInsight, Siril, and Seti Astro Suite Pro astrophotography darkroom workbench, A/B Split & Blink comparator, 3x3 Aberration Inspector, Sensor Tilt square, 32-bit Star Post-Processing Audit, and Processing Plan.",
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

  // --- Shared 3-Engine Tools (route cleanly to PixInsight, Siril, or Seti Astro Suite Pro) ---

  defineTool(
    server,
    piClient,
    "list_open_images",
    "List open images/views in PixInsight, active canvas + 32-bit snapshots in Siril, or open documents + snapshots in Seti Astro Suite Pro. Defaults to compact summaries (pass verbose:true for full metadata).",
    {
      engine: engineParamSchema,
      verbose: z.boolean().default(false).describe("Include full file paths, detailed metadata, and full runtime operation lists (default false)"),
      instanceId: z.number().int().positive().optional(),
    },
    async ({ engine, verbose, instanceId }) => {
      const eng = resolveEngine(engine);
      const source = portFor(eng);
      const target = source.bind ? await source.bind(instanceId) : source;
      const raw = await target.request("image.list", {}) as Record<string, unknown>;
      const rawImages = Array.isArray(raw.images) ? raw.images as Array<Record<string, unknown>> : [];
      if (verbose) {
        return jsonContent({ ...raw, engine: eng, runtime: target.identity ?? null });
      }
      const compactImages = rawImages.map((img) => {
        const g = (img.geometry ?? {}) as { width?: number; height?: number; channels?: number };
        const s = (img.sample ?? {}) as { bits?: number; floatingPoint?: boolean; color?: boolean };
        const a = (img.astrometry ?? {}) as { hasSolution?: boolean };
        const views = Array.isArray(img.views) ? img.views as Array<{ id: string; kind?: string }> : [];
        const previews = views.filter((v) => v.kind === "preview").map((v) => v.id);
        return {
          id: String(img.id ?? ""),
          size: `${g.width ?? 0}x${g.height ?? 0}`,
          geometry: g,
          channels: g.channels ?? 0,
          bits: `${s.bits ?? 32}${s.floatingPoint ? "f" : "i"}`,
          hasWcs: Boolean(a.hasSolution),
          ...(img.iconic === true ? { iconic: true } : {}),
          ...(img.isSnapshot === true ? { isSnapshot: true } : {}),
          ...(img.isCurrent === true ? { isCurrent: true } : {}),
          ...(img.hasMask === true ? { hasMask: true } : {}),
          ...(previews.length > 0 ? { previews } : {}),
        };
      });
      const compactRuntime = target.identity
        ? { engine: eng, instanceId: target.identity.instanceId, sessionId: target.identity.sessionId }
        : null;
      const lines = compactImages.map((im) =>
        `- **${im.id}**: ${im.size}, ${im.channels}ch, ${im.bits}` +
        `${im.hasWcs ? ", WCS" : ""}${im.iconic ? ", iconic" : ""}${im.isSnapshot ? ", snapshot" : ""}` +
        `${im.hasMask ? ", masked" : ""}${im.previews ? `; previews: ${im.previews.join(", ")}` : ""}`,
      );
      const text = compactImages.length === 0
        ? `No images are currently open in ${eng}.`
        : `Open images in ${eng} (${compactImages.length}):\n${lines.join("\n")}`;
      return {
        structuredContent: { data: { engine: eng, images: compactImages, runtime: compactRuntime } },
        content: [{ type: "text" as const, text }],
      };
    },
    false,
  );

  defineTool(
    server,
    piClient,
    "inspect_image",
    "Inspect full image metadata, geometry, bit depth, astrometry/WCS, statistics, and keywords on PixInsight, Siril, or Seti Astro Suite Pro.",
    {
      engine: engineParamSchema,
      viewId: z.string().min(1).optional().describe("Target view/snapshot ID (Siril/SASpro default to 'current'; PixInsight accepts viewId or imageId)"),
      imageId: z.string().min(1).optional().describe("Alias for viewId (PixInsight compatibility)"),
      propertyIds: z.array(z.string().min(1)).max(100).default([]),
      includeKeywords: z.boolean().default(true),
      instanceId: z.number().int().positive().optional(),
    },
    async ({ engine, viewId, imageId, propertyIds, includeKeywords, instanceId }) => {
      const eng = resolveEngine(engine);
      const source = portFor(eng);
      const target = source.bind ? await source.bind(instanceId) : source;
      if (eng === "siril" || eng === "saspro") {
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
    "Open an astronomical image file (XISF, FITS, TIFF, RAW, PNG, JPEG) in PixInsight, Siril, or Seti Astro Suite Pro.",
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
      if (eng === "saspro") {
        const data = await target.request("image.open", { filePath });
        return jsonContent({ ...(data as Record<string, unknown>), engine: eng, runtime: target.identity ?? null });
      }
      const args: Record<string, string | boolean> = { path: filePath, copy, visible };
      if (imageId !== undefined) args.imageId = imageId;
      if (formatHints !== undefined) args.formatHints = formatHints;
      return jsonContent(await target.request("image.open", args));
    },
    false,
  );

  const deliverableItemSchema = z.object({
    filePath: z.string().min(1),
    bitDepth: z.enum(["8", "16", "32f"]).optional(),
    bits: z.number().int().optional(),
    iccProfile: z.string().min(1).optional(),
    maxEdge: z.number().int().min(128).max(16384).optional(),
    quality: z.number().int().min(10).max(100).optional(),
    compression: z.enum(["zlib+sh", "zstd+sh", "lz4+sh", "lz4hc+sh", "zlib", "zstd", "lz4", "lz4hc", "none"]).optional(),
    formatHints: z.string().optional(),
  }).strict();

  defineTool(
    server,
    piClient,
    "save_image",
    "Save an image or batch-export multiple deliverables (`deliverables`) in PixInsight (XISF/FITS/TIFF/PNG/JPEG with sRGB ICC conversion/embedding), Siril, or Seti Astro Suite Pro. Receipts are stored under ~/.bifrost/ledgers/ (never polluting export folders).",
    {
      engine: engineParamSchema,
      viewId: z.string().optional().describe("PixInsight/SASpro: target view ID to save"),
      filePath: z.string().min(1).optional().describe("Output file path (omit when using `deliverables`)"),
      deliverables: z.array(deliverableItemSchema).min(1).max(8).optional()
        .describe("Batch export multiple formats/resolutions in one call"),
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
    async ({ engine, viewId, filePath, deliverables, overwrite, strict, compression, formatHints, bitDepth, bits, iccProfile, maxEdge, quality, instanceId }) => {
      const eng = resolveEngine(engine);
      const source = portFor(eng);
      const bound = source.bind ? await source.bind(instanceId) : source;

      const saveOne = async (item: {
        filePath: string;
        bitDepth?: "8" | "16" | "32f";
        bits?: number;
        iccProfile?: string;
        maxEdge?: number;
        quality?: number;
        compression: string;
        formatHints?: string;
      }): Promise<Record<string, unknown>> => {
        if (eng === "siril") {
          const data = await bound.request("image.save", {
            filePath: item.filePath,
            ...(item.bits !== undefined ? { bits: item.bits } : {}),
            ...(item.quality !== undefined ? { quality: item.quality } : {}),
          }) as Record<string, unknown>;
          return { ...data, engine: eng };
        }
        if (eng === "saspro") {
          const data = await bound.request("image.save", {
            ...(viewId ? { viewId } : {}),
            filePath: item.filePath,
            ...(item.bitDepth !== undefined ? { bitDepth: item.bitDepth } : {}),
            ...(item.maxEdge !== undefined ? { maxEdge: item.maxEdge } : {}),
            ...(item.quality !== undefined ? { quality: item.quality } : {}),
            overwrite,
          }) as Record<string, unknown>;
          return { ...data, engine: eng };
        }
        if (!viewId) throw new Error("viewId is required for PixInsight save_image");
        const isDeliverable = item.bitDepth !== undefined || item.iccProfile !== undefined || item.maxEdge !== undefined || item.quality !== undefined;
        if (isDeliverable) {
          return await withArtifactWrite(item.filePath, async () => {
            const result = await execPjsrJson(bound, exportDeliverableScript({
              viewId, outputPath: item.filePath, overwrite,
              compression: item.compression,
              ...(item.bitDepth !== undefined ? { bitDepth: item.bitDepth } : {}),
              ...(item.iccProfile !== undefined ? { iccProfile: item.iccProfile } : {}),
              ...(item.maxEdge !== undefined ? { maxEdge: item.maxEdge } : {}),
              ...(item.quality !== undefined ? { quality: item.quality } : {}),
            })) as Record<string, unknown>;
            const artifact = await recordArtifact(item.filePath, null, { kind: "image" });
            return { ...result, artifact, engine: eng };
          });
        }
        const isXisf = extname(item.filePath).toLowerCase() === ".xisf";
        const hints = item.formatHints ?? (isXisf ? (item.compression === "none" ? "compression-codec none" : `compression-codec ${item.compression}`) : "");
        return await withArtifactWrite(item.filePath, async () => {
          const saved = await bound.request("image.save", {
            imageId: viewId, path: item.filePath, overwrite, strict, formatHints: hints,
          }) as Record<string, unknown>;
          const artifact = await recordArtifact(String(saved.path ?? item.filePath), (saved.source as never) ?? null, { kind: "image" });
          return { ...saved, artifact, engine: eng };
        });
      };

      try {
        if (deliverables && deliverables.length > 0) {
          const results: Array<Record<string, unknown>> = [];
          for (const d of deliverables) {
            results.push(await saveOne({
              filePath: d.filePath,
              ...(d.bitDepth !== undefined ? { bitDepth: d.bitDepth } : {}),
              ...(d.bits !== undefined ? { bits: d.bits } : {}),
              ...(d.iccProfile !== undefined ? { iccProfile: d.iccProfile } : {}),
              ...(d.maxEdge !== undefined ? { maxEdge: d.maxEdge } : {}),
              ...(d.quality !== undefined ? { quality: d.quality } : {}),
              compression: d.compression ?? compression,
              ...(d.formatHints !== undefined ? { formatHints: d.formatHints } : {}),
            }));
          }
          return jsonContent({ engine: eng, viewId: viewId ?? null, deliverables: results, count: results.length });
        }
        if (!filePath) return jsonErrorContent(new Error("filePath or deliverables is required for save_image"));
        const res = await saveOne({
          filePath,
          ...(bitDepth !== undefined ? { bitDepth } : {}),
          ...(bits !== undefined ? { bits } : {}),
          ...(iccProfile !== undefined ? { iccProfile } : {}),
          ...(maxEdge !== undefined ? { maxEdge } : {}),
          ...(quality !== undefined ? { quality } : {}),
          compression,
          ...(formatHints !== undefined ? { formatHints } : {}),
        });
        return jsonContent(res);
      } catch (err) {
        return jsonErrorContent(err);
      }
    },
    false,
  );

  defineTool(
    server,
    piClient,
    "get_history",
    "Read processing history and undo/redo state on PixInsight, Siril, or Seti Astro Suite Pro.",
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
      if (eng === "siril" || eng === "saspro") {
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
    "Undo, redo, or jump to a history position/bookmark on PixInsight, Siril, or Seti Astro Suite Pro.",
    {
      engine: engineParamSchema,
      target: z.union([
        z.object({ kind: z.literal("position"), viewId: z.string().min(1), position: z.number().int().nonnegative() }).strict(),
        z.object({ kind: z.literal("checkpoint"), checkpoint: z.record(z.unknown()) }).strict(),
      ]).optional().describe("PixInsight history navigation target"),
      viewId: z.string().min(1).optional(),
      delta: z.number().int().min(-50).max(50).optional().describe("Siril/SASpro relative undo/redo steps"),
      position: z.number().int().nonnegative().optional().describe("Siril/SASpro target history position"),
      saveUndoLabel: z.string().min(1).max(68).optional().describe("Siril: save named undo checkpoint"),
      instanceId: z.number().int().positive().optional(),
    },
    async ({ engine, target: dest, viewId, delta, position, saveUndoLabel, instanceId }) => {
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
      if (eng === "saspro") {
        const pos = position ?? (dest && dest.kind === "position" ? dest.position : undefined);
        const resolvedVid = viewId ?? (dest && dest.kind === "position" ? dest.viewId : undefined);
        return jsonContent({
          ...(await bound.request("history.seek", {
            ...(resolvedVid ? { viewId: resolvedVid } : {}),
            ...(delta !== undefined ? { delta } : {}),
            ...(pos !== undefined ? { position: pos } : {}),
          }) as Record<string, unknown>),
          engine: eng,
          runtime: bound.identity ?? null,
        });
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
    "Run 32-bit scientific measurements on PixInsight (native C++20 PCL + automatic PJSR fallback), Siril (32-bit NumPy), or Seti Astro Suite Pro (32-bit NumPy + astropy WCS): " +
      "histogram, noise, noise_spectrum (4-scale CIE L*a*b* dark-pit/mottling/skewness + optional baselineViewId >35% over-smoothing check), " +
      "color_spectrum (12-sector astro hue/sat/lum + Muddy-Chroma Index + C*(L*) washout + ∇h° banding + optional referencePath diff), " +
      "diff_audit (baselineViewId vs candidate: SNR gain dB, nebula SSIM, dark-ringing moats, Pareto score, optional truthViewId Ha authenticity), " +
      "channel_regression (Theil-Sen + Huber IRLS robust fit for PCS Ha-k*R & HDR scaling), " +
      "artifact_scan (Radon satellite trail endpoints + 15-120px bright-star optical halos), gradient, neutrality, psf, wcs, statistics.",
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

      if (eng === "siril" || eng === "saspro") {
        let complete = true;
        const measurements: Array<Record<string, unknown>> = [];
        for (let idx = 0; idx < metrics.length; ++idx) {
          const m = metrics[idx]!;
          const op = m.kind === "statistics" ? "native.image.histogram" : `native.image.${m.kind}`;
          for (const viewId of viewIds) {
            const reqArgs: Record<string, unknown> = { viewId };
            if (m.rect) reqArgs.rect = [...m.rect];
            if (m.baselineViewId !== undefined) reqArgs.baselineViewId = m.baselineViewId;
            if (m.truthViewId !== undefined) reqArgs.truthViewId = m.truthViewId;
            if (m.referenceViewId !== undefined) reqArgs.referenceViewId = m.referenceViewId;
            if (m.referencePath !== undefined) reqArgs.referencePath = m.referencePath;
            if (m.includeBackground !== undefined) reqArgs.includeBackground = m.includeBackground;
            if (m.maxTrails !== undefined) reqArgs.maxTrails = m.maxTrails;
            if (m.trailSnrThreshold !== undefined) reqArgs.trailSnrThreshold = m.trailSnrThreshold;
            if (m.maxHaloStars !== undefined) reqArgs.maxHaloStars = m.maxHaloStars;
            if (m.maxHaloRadiusPx !== undefined) reqArgs.maxHaloRadiusPx = m.maxHaloRadiusPx;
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

      // PixInsight path: native C++20 PCL ops + automatic PJSR fallback for older modules
      const advertisedOps = new Set(bound.identity?.operations ?? []);
      const nativeOnly = new Set(["psf", "histogram", "wcs"]);
      const hybridNativeMap: Record<string, string> = {
        gradient: "native.image.gradient",
        neutrality: "native.image.neutrality",
        noise_spectrum: "native.image.noise_spectrum",
        color_spectrum: "native.image.color_spectrum",
        diff_audit: "native.image.diff_audit",
        channel_regression: "native.image.channel_regression",
        artifact_scan: "native.image.artifact_scan",
      };
      const pjsrItems: Array<{ origIndex: number; metric: Record<string, unknown> }> = [];
      const measurements: Array<Record<string, unknown>> = [];
      let complete = true;

      for (let i = 0; i < metrics.length; ++i) {
        const m = metrics[i]!;
        const hybridOp = hybridNativeMap[m.kind];
        const nativeOp = nativeOnly.has(m.kind) ? `native.image.${m.kind}`
          : (hybridOp && advertisedOps.has(hybridOp)) ? hybridOp
          : null;
        if (nativeOp) {
          let fellBack = false;
          for (const viewId of viewIds) {
            const reqArgs: Record<string, unknown> = { viewId };
            if (m.psfType) reqArgs.psfType = m.psfType;
            if (m.maxStars !== undefined) reqArgs.maxStars = m.maxStars;
            if (m.sensitivity !== undefined) reqArgs.sensitivity = m.sensitivity;
            if (m.radialProfiles !== undefined) reqArgs.radialProfiles = m.radialProfiles;
            if (m.includeLuminance !== undefined) reqArgs.includeLuminance = m.includeLuminance;
            if (m.rect) reqArgs.rect = [...m.rect];
            if (m.baselineViewId !== undefined) reqArgs.baselineViewId = m.baselineViewId;
            if (m.truthViewId !== undefined) reqArgs.truthViewId = m.truthViewId;
            if (m.referenceViewId !== undefined) reqArgs.referenceViewId = m.referenceViewId;
            if (m.referencePath !== undefined) reqArgs.referencePath = m.referencePath;
            if (m.includeBackground !== undefined) reqArgs.includeBackground = m.includeBackground;
            if (m.maxTrails !== undefined) reqArgs.maxTrails = m.maxTrails;
            if (m.trailSnrThreshold !== undefined) reqArgs.trailSnrThreshold = m.trailSnrThreshold;
            if (m.maxHaloStars !== undefined) reqArgs.maxHaloStars = m.maxHaloStars;
            if (m.maxHaloRadiusPx !== undefined) reqArgs.maxHaloRadiusPx = m.maxHaloRadiusPx;
            if (m.gridSize !== undefined) reqArgs.gridSize = m.gridSize;
            if (m.boxFraction !== undefined) reqArgs.boxFraction = m.boxFraction;
            if (m.mode !== undefined) reqArgs.mode = m.mode;
            if (m.signalChannel !== undefined) reqArgs.signalChannel = m.signalChannel;
            if (m.targetSamples !== undefined) reqArgs.targetSamples = m.targetSamples;
            if (m.pixelPoints) reqArgs.pixelPoints = m.pixelPoints;
            if (m.celestialPoints) reqArgs.celestialPoints = m.celestialPoints;
            try {
              const data = await bound.request(nativeOp, reqArgs as never);
              measurements.push({ metricIndex: i, kind: m.kind, viewIds: [viewId], ok: true, data });
            } catch (err) {
              const code = err && typeof err === "object" && "code" in err ? String((err as { code?: unknown }).code) : "";
              const msg = err instanceof Error ? err.message : String(err);
              if ((code === "UNKNOWN_OPERATION" || msg.includes("UNKNOWN_OPERATION")) && !nativeOnly.has(m.kind)) {
                pjsrItems.push({ origIndex: i, metric: m as unknown as Record<string, unknown> });
                fellBack = true;
                break;
              }
              complete = false;
              measurements.push({ metricIndex: i, kind: m.kind, viewIds: [viewId], ok: false, error: { message: msg } });
            }
          }
          if (fellBack) {
            for (let k = measurements.length - 1; k >= 0; --k) {
              if (measurements[k]?.metricIndex === i) measurements.splice(k, 1);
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
    "Render an image view or snapshot from PixInsight, Siril, or Seti Astro Suite Pro to a preview image (supports linked/unlinked STF, asis, 1:1 rect crop, 2–4 view comparison plates on all 3 engines including local disk reference image paths, and inline MCP image return).",
    {
      engine: engineParamSchema,
      viewId: z.string().min(1).optional(),
      viewIds: z.array(z.string().min(1)).min(2).max(4).optional().describe("2–4 open views, snapshots, or local disk reference image paths (.jpg/.png/.tif — never double-stretched) rendered side-by-side in one labeled comparison plate"),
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
        if (viewIds && viewIds.length >= 2) {
          let res: Record<string, unknown>;
          if (eng === "saspro" || eng === "siril") {
            res = await bound.request("native.image.render", {
              viewIds,
              outputPath: targetPath,
              ...(labels ? { labels } : {}),
              stf: stf ?? "auto",
              ...(rect ? { rect: [...rect] } : {}),
              maxTileEdge: Math.min(2048, maxEdge ?? 900),
              ...(columns !== undefined ? { columns } : {}),
              quality: quality ?? 92,
            }) as Record<string, unknown>;
          } else {
            res = await execPjsrJson(bound, renderCompareScript({
              viewIds, outputPath: targetPath,
              ...(labels ? { labels } : {}),
              stf: stf ?? "asis",
              ...(rect ? { rect: toRectTuple(rect)! } : {}),
              maxTileEdge: Math.min(2048, maxEdge ?? 900),
              ...(columns ? { columns } : {}),
              quality: quality ?? 93,
            })) as Record<string, unknown>;
          }
          const bytes = await readFile(targetPath);
          const mimeType = typeof res.mimeType === "string" ? res.mimeType : "image/jpeg";
          const meta = { ...res, bytes: bytes.length, renderMs: Date.now() - started, engine: eng, ...(keepFile ? { outputPath: targetPath } : {}) };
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
        }

        const resolvedViewId = viewId ?? (eng === "siril" || eng === "saspro" ? "current" : "");
        if (!resolvedViewId) return jsonErrorContent(new Error("viewId is required"));
        const effectiveStf = stf ?? "auto";
        const effectiveMaxEdge = maxEdge ?? 1600;
        const effectiveQuality = quality ?? 92;

        let raw: Record<string, unknown>;
        const useNative = eng === "siril" || eng === "saspro" || Boolean(bound.identity?.operations?.includes("native.image.render"));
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

  defineTool(
    server,
    piClient,
    "query_field_objects",
    "Query installed offline astronomical catalogs against a WCS-solved view across PixInsight (40 built-in .xesd databases via ExtendedSources + Messier/NGC-IC CSV), " +
      "Siril, or Seti Astro Suite Pro (installed CSV catalogs). Returns exact pixel (x, y) positions, angular sizes, magnitudes, and optional clean annotated JPEG overlay. " +
      "Pass listCatalogs:true to list all available offline catalogs.",
    {
      engine: engineParamSchema,
      viewId: z.string().min(1).optional().describe("Solved view/snapshot ID (Siril/SASpro default to 'current'; required for PI unless listCatalogs:true)"),
      listCatalogs: z.boolean().default(false).describe("List installed offline catalogs instead of querying a view"),
      catalogs: z.array(z.string().min(1)).max(42).optional().describe("Catalog IDs to query (e.g. ['Messier','NGC-IC','Sh2','LDN','Barnard','vdB','Open-Clusters'])"),
      includeStars: z.boolean().default(false).describe("Include bright stars when catalogs is omitted"),
      maxMagnitude: z.number().min(-5).max(30).optional(),
      minDiameterArcmin: z.number().min(0).max(3600).optional(),
      maxObjects: z.number().int().min(1).max(500).default(80),
      includeOutsideMarginPx: z.number().min(0).max(5000).default(0),
      renderAnnotatedPath: z.string().min(1).optional().describe("Optional absolute .jpg/.jpeg path for a clean labeled annotation overlay"),
      annotateInline: z.boolean().default(false).describe("Return a clean labeled annotation JPEG overlay inline in MCP response"),
      stf: stfModeSchema.default("auto"),
      maxEdge: z.number().int().min(256).max(4096).default(2000),
      quality: z.number().int().min(40).max(100).default(93),
      instanceId: z.number().int().positive().optional(),
    },
    async ({
      engine, viewId, listCatalogs, catalogs, includeStars, maxMagnitude, minDiameterArcmin,
      maxObjects, includeOutsideMarginPx, renderAnnotatedPath, annotateInline, stf, maxEdge, quality, instanceId,
    }) => {
      const eng = resolveEngine(engine);
      const source = portFor(eng);
      const bound = source.bind ? await source.bind(instanceId) : source;
      const wantOverlay = Boolean(renderAnnotatedPath || annotateInline);
      const keepFile = Boolean(renderAnnotatedPath);
      const outPath = renderAnnotatedPath
        ? resolve(renderAnnotatedPath)
        : (wantOverlay ? join(tmpdir(), `bifrost-annotated-${randomUUID()}.jpg`) : undefined);
      if (outPath) {
        const ext = extname(outPath).toLowerCase();
        if (ext !== ".jpg" && ext !== ".jpeg") {
          return jsonErrorContent(new Error(`renderAnnotatedPath must end in .jpg or .jpeg (got '${ext || "(none)"}')`));
        }
      }
      try {
        let data: Record<string, unknown>;
        if (eng === "siril" || eng === "saspro") {
          data = await bound.request("native.image.catalog_objects", {
            viewId: viewId ?? "current",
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
        } else {
          data = await execPjsrJson(bound, queryFieldObjectsScript({
            ...(viewId !== undefined ? { viewId } : {}),
            listCatalogs,
            ...(catalogs !== undefined ? { catalogs } : {}),
            includeStars,
            ...(maxMagnitude !== undefined ? { maxMagnitude } : {}),
            ...(minDiameterArcmin !== undefined ? { minDiameterArcmin } : {}),
            maxObjects,
            includeOutsideMarginPx,
            ...(outPath !== undefined ? { renderAnnotatedPath: outPath } : {}),
            stf,
            maxEdge,
            quality,
          })) as Record<string, unknown>;
        }
        const payload = { ...data, engine: eng };
        if (wantOverlay && outPath && (annotateInline || !keepFile)) {
          const info = await stat(outPath);
          if (info.isFile() && info.size > 0) {
            const bytes = await readFile(outPath);
            return {
              structuredContent: { data: payload },
              content: [
                { type: "text" as const, text: JSON.stringify(payload) },
                { type: "image" as const, data: bytes.toString("base64"), mimeType: "image/jpeg" },
              ],
            };
          }
        }
        return jsonContent(payload);
      } catch (err) {
        return jsonErrorContent(err);
      } finally {
        if (outPath && !keepFile) {
          try { await unlink(outPath); } catch {}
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
    "Open or update the unified Bifrost Studio astrophotography darkroom workbench supporting PixInsight, Siril, and Seti Astro Suite Pro inside one workspace. " +
      "Users can switch engines live right inside the Studio topbar.",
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
        const useNative = eng === "siril" || eng === "saspro" || Boolean(bound.identity?.operations?.includes("native.image.render"));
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
    "App-only instant engine switcher for Bifrost Studio (switches live between PixInsight, Siril, and Seti Astro Suite Pro).",
    {
      engine: z.enum(["pixinsight", "siril", "saspro"]).describe("Target engine to activate in Bifrost Studio"),
    },
    async ({ engine }) => {
      activeEngine = engine;
      return buildStudioPayload({ engine });
    },
    false,
    { title: "Switch Bifrost Engine", _meta: APP_ONLY_META },
  );
  }

  // --- Shared Multi-Engine Window, Mask & Snapshot Tools ---

  defineTool(
    server,
    piClient,
    "clone_image",
    "Duplicate an open image window into a new view ID on PixInsight or Seti Astro Suite Pro, preserving 32-bit pixels, FITS keywords, and WCS.",
    {
      engine: z.enum(["pixinsight", "saspro"]).optional().describe("Target engine ('pixinsight' or 'saspro'); defaults to active engine when saspro, else pixinsight"),
      viewId: z.string().min(1).optional().describe("Source view ID to clone (required on PixInsight; defaults to active doc on SASpro)"),
      newId: z.string().min(1).describe("Destination image window ID / name"),
      visible: z.boolean().default(true).describe("PixInsight: show cloned window"),
      iconic: z.boolean().default(false).describe("PixInsight: iconize cloned window"),
      overwrite: z.boolean().default(false).describe("Force-close existing window with newId if present"),
      instanceId: z.number().int().positive().optional(),
    },
    async ({ engine, viewId, newId, visible, iconic, overwrite, instanceId }) => {
      const eng = engine ?? (activeEngine === "saspro" ? "saspro" : "pixinsight");
      try {
        if (eng === "saspro") {
          const bound = await sasproSession.bind(instanceId);
          const data = await bound.request("image.clone", { ...(viewId ? { viewId } : {}), newId, overwrite });
          return jsonContent({ ...(data as Record<string, unknown>), engine: eng, runtime: bound.identity ?? null });
        }
        if (!viewId) return jsonErrorContent(new Error("viewId is required for PixInsight clone_image"));
        const bound = await piClient.bind(instanceId);
        const data = await execPjsrJson(bound, cloneImageScript(viewId, newId, { visible, iconic, overwrite }));
        return jsonContent({ ...(data as Record<string, unknown>), engine: eng });
      } catch (err) {
        return jsonErrorContent(err);
      }
    },
    false,
  );

  defineTool(
    server,
    piClient,
    "set_mask",
    "Attach, invert, enable/disable, hide/show, or remove a mask on an open image window in PixInsight or Seti Astro Suite Pro.",
    {
      engine: z.enum(["pixinsight", "saspro"]).optional().describe("Target engine ('pixinsight' or 'saspro'); defaults to active engine when saspro, else pixinsight"),
      viewId: z.string().min(1).optional().describe("Target image window ID (required on PixInsight; defaults to active doc on SASpro)"),
      maskViewId: z.string().min(1).optional().describe("Mask view/snapshot ID to attach"),
      remove: z.boolean().default(false).describe("Set true to remove the current mask"),
      enabled: z.boolean().optional().describe("PixInsight: enable or disable mask protection"),
      inverted: z.boolean().optional().describe("Invert mask"),
      showMask: z.boolean().optional().describe("PixInsight: show or hide red mask overlay"),
      instanceId: z.number().int().positive().optional(),
    },
    async ({ engine, viewId, maskViewId, remove, enabled: maskEnabled, inverted, showMask, instanceId }) => {
      const eng = engine ?? (activeEngine === "saspro" ? "saspro" : "pixinsight");
      try {
        if (eng === "saspro") {
          const bound = await sasproSession.bind(instanceId);
          const data = await bound.request("mask.set", {
            ...(viewId ? { viewId } : {}),
            ...(maskViewId ? { maskViewId } : {}),
            remove,
            inverted: Boolean(inverted),
          });
          return jsonContent({ ...(data as Record<string, unknown>), engine: eng, runtime: bound.identity ?? null });
        }
        if (!viewId) return jsonErrorContent(new Error("viewId is required for PixInsight set_mask"));
        const bound = await piClient.bind(instanceId);
        const data = await execPjsrJson(bound, setMaskScript(viewId, { maskViewId, remove, enabled: maskEnabled, inverted, showMask }));
        return jsonContent({ ...(data as Record<string, unknown>), engine: eng });
      } catch (err) {
        return jsonErrorContent(err);
      }
    },
    false,
  );

  defineTool(
    server,
    piClient,
    "manage_windows",
    "Close (closeIds, closeMatching glob wildcards with keepIds whitelist, or closeAllExcept, non-blocking), activate/rename (SASpro), iconize/show/arrangeIcons grid (PixInsight), update live GUI STF/autostretch, or gracefully quit PixInsight (quitHost) without blocking modals.",
    {
      engine: z.enum(["pixinsight", "saspro"]).optional().describe("Target engine ('pixinsight' or 'saspro'); defaults to active engine when saspro, else pixinsight"),
      closeIds: z.array(z.string().min(1)).max(64).default([]),
      closeAllExcept: z.array(z.string().min(1)).max(64).optional(),
      closeMatching: z.array(z.string().min(1)).max(32).optional().describe("Close open windows matching glob patterns (e.g. ['tmp_*', '*_trial']), respecting keepIds"),
      keepIds: z.array(z.string().min(1)).max(64).optional().describe("Whitelist of window IDs never closed by closeMatching"),
      discardUnsavedChanges: z.boolean().default(true),
      activateId: z.string().min(1).optional().describe("SASpro: activate document window"),
      rename: z.object({ viewId: z.string().min(1), newName: z.string().min(1) }).strict().optional().describe("SASpro: rename document"),
      iconizeIds: z.array(z.string().min(1)).max(64).default([]),
      showIds: z.array(z.string().min(1)).max(64).default([]),
      arrangeIcons: z.object({
        edge: z.enum(["left", "right", "bottom"]).default("left"),
        startX: z.number().int().min(0).max(8000).optional(),
        startY: z.number().int().min(0).max(8000).optional(),
        spacingX: z.number().int().min(60).max(1000).optional(),
        spacingY: z.number().int().min(24).max(400).optional(),
        maxRows: z.number().int().min(1).max(64).optional(),
        onlyIconic: z.boolean().default(true),
      }).strict().optional().describe("PixInsight: arrange iconized windows into a clean desktop grid"),
      stfIds: z.array(z.string().min(1)).max(64).default([]),
      stfMode: z.enum(["auto", "auto_unlinked", "reset", "explicit"]).default("auto"),
      shadowsClipping: z.number().min(-10).max(10).optional(),
      targetBackground: z.number().min(0.01).max(0.95).optional(),
      displayFunction: displayFunctionSchema.optional(),
      quitHost: z.object({
        confirm: z.literal(true),
        discardUnsavedChanges: z.boolean().default(false),
      }).strict().optional().describe("PixInsight: graceful shutdown after closing open windows (requires confirm:true)"),
      instanceId: z.number().int().positive().optional(),
    },
    async ({ engine, closeIds, closeAllExcept, closeMatching, keepIds, discardUnsavedChanges, activateId, rename, iconizeIds, showIds, arrangeIcons, stfIds, stfMode, shadowsClipping, targetBackground, displayFunction, quitHost, instanceId }) => {
      const eng = engine ?? (activeEngine === "saspro" ? "saspro" : "pixinsight");
      try {
        if (eng === "saspro") {
          const bound = await sasproSession.bind(instanceId);
          const data = await bound.request("image.manage", {
            closeIds,
            ...(closeAllExcept !== undefined ? { closeAllExcept } : {}),
            ...(closeMatching !== undefined ? { closeMatching } : {}),
            ...(keepIds !== undefined ? { keepIds } : {}),
            ...(activateId ? { activateId } : {}),
            ...(rename ? { rename } : {}),
            stfIds,
            stfMode: stfMode === "explicit" ? "auto" : stfMode,
            ...(targetBackground !== undefined ? { targetBackground } : {}),
            ...(shadowsClipping !== undefined ? { shadowsClipping } : {}),
          });
          return jsonContent({ ...(data as Record<string, unknown>), engine: eng, runtime: bound.identity ?? null });
        }
        const bound = await piClient.bind(instanceId);
        const data = await execPjsrJson(bound, manageWindowsScript({
          closeIds,
          ...(closeAllExcept !== undefined ? { closeAllExcept } : {}),
          ...(closeMatching !== undefined ? { closeMatching } : {}),
          ...(keepIds !== undefined ? { keepIds } : {}),
          discardUnsavedChanges,
          iconizeIds,
          showIds,
          ...(arrangeIcons !== undefined ? { arrangeIcons } : {}),
          stfIds,
          stfMode,
          ...(shadowsClipping !== undefined ? { shadowsClipping } : {}),
          ...(targetBackground !== undefined ? { targetBackground } : {}),
          ...(displayFunction !== undefined ? { displayFunction } : {}),
          ...(quitHost !== undefined ? { quitHost } : {}),
        }));
        return jsonContent({ ...(data as Record<string, unknown>), engine: eng });
      } catch (err) {
        return jsonErrorContent(err);
      }
    },
    false,
  );

  defineTool(
    server,
    sirilSession,
    "manage_snapshots",
    "Create, list, restore, or delete lossless 32-bit virtual snapshots on Siril or Seti Astro Suite Pro for instant A/B rendering, quantitative deltas, and safe rollbacks.",
    {
      engine: z.enum(["siril", "saspro"]).optional().describe("Target engine ('siril' or 'saspro'); defaults to active engine when saspro, else siril"),
      action: z.enum(["list", "create", "restore", "delete"]).describe("Snapshot operation"),
      name: z.string().min(1).max(120).optional().describe("Snapshot name/ID"),
      viewId: z.string().min(1).optional().describe("SASpro: target document ID for create/restore"),
      openAsNew: z.boolean().default(false).describe("SASpro: open restored snapshot as a new document"),
      note: z.string().max(600).optional().describe("Optional short note describing the processing stage"),
      instanceId: z.number().int().positive().optional(),
    },
    async ({ engine, action, name, viewId, openAsNew, note, instanceId }) => {
      const eng = engine ?? (activeEngine === "saspro" ? "saspro" : "siril");
      const source = eng === "saspro" ? sasproSession : sirilSession;
      try {
        const bound = await source.bind(instanceId);
        const data = await bound.request(`snapshot.${action}`, {
          ...(name ? { name } : {}),
          ...(viewId && eng === "saspro" ? { viewId } : {}),
          ...(openAsNew && eng === "saspro" ? { openAsNew } : {}),
          ...(note ? { note } : {}),
        });
        return jsonContent({ ...(data as Record<string, unknown>), engine: eng, runtime: bound.identity ?? null });
      } catch (err) {
        return jsonErrorContent(err);
      }
    },
    false,
  );

  defineTool(
    server,
    piClient,
    "list_instances",
    "Discover all live PixInsight, Siril (Live GUI & headless siril-cli), AND Seti Astro Suite Pro (Live GUI & headless CLI) Bifrost instances, switch the active default engine, or trigger Siril/SASpro lifecycle actions.",
    {
      setActiveEngine: z.enum(["pixinsight", "siril", "saspro"]).optional().describe("Switch the default active engine for subsequent calls"),
      sirilAction: z.enum(["none", "spawn_cli", "stop_cli", "auto"]).default("none").describe("Optional lifecycle action for Siril CLI worker"),
      sasproAction: z.enum(["none", "attach_gui", "detach_gui", "auto"]).default("none").describe("Optional lifecycle action for Seti Astro Suite Pro GUI bridge"),
    },
    async ({ setActiveEngine, sirilAction, sasproAction }) => {
      if (setActiveEngine) activeEngine = setActiveEngine;
      let spawnedSlot: number | undefined;
      let stoppedCli: boolean | undefined;
      if (sirilAction === "spawn_cli") spawnedSlot = await sirilSession.ensureHeadlessCli();
      else if (sirilAction === "stop_cli") stoppedCli = await sirilSession.stopHeadlessCli();
      else if (sirilAction === "auto") sirilSession.selectInstance(null);

      let attachedSasproSlot: number | undefined;
      let detachedSaspro: boolean | undefined;
      if (sasproAction === "attach_gui") attachedSasproSlot = await sasproSession.attachGui();
      else if (sasproAction === "detach_gui") detachedSaspro = await sasproSession.detachBridge();
      else if (sasproAction === "auto") sasproSession.selectInstance(null);

      const heartbeatStarted = Date.now();
      const [piInstances, sirilStatus, sasproStatus] = await Promise.all([
        piClient.discoverInstances().catch(() => []),
        sirilSession.status(),
        sasproSession.status(),
      ]);
      const heartbeatMs = Date.now() - heartbeatStarted;
      const health = {
        heartbeatMs,
        pixinsight: piInstances.map((i) => ({
          instanceId: i.instanceId, live: i.live, state: i.runtime?.state ?? (i.live ? "unknown" : "down"),
          activeRequestId: i.runtime?.activeId || null, busy: i.runtime?.state === "executing",
        })),
        siril: sirilStatus.instances.map((i) => ({
          instanceId: i.instanceId, live: i.live, mode: i.runtime?.mode ?? null,
          state: i.runtime?.state ?? (i.live ? "unknown" : "down"), busy: i.runtime?.state === "executing",
        })),
        saspro: sasproStatus.instances.map((i) => ({
          instanceId: i.instanceId, live: i.live, state: i.runtime?.state ?? (i.live ? "unknown" : "down"),
          busy: i.runtime?.state === "executing",
        })),
      };
      return jsonContent({
        activeEngine,
        health,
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
        saspro: {
          ...sasproStatus,
          ...(attachedSasproSlot !== undefined ? { attachedSlot: attachedSasproSlot } : {}),
          ...(detachedSaspro !== undefined ? { detached: detachedSaspro } : {}),
        },
      });
    },
    false,
  );

  // --- Collaborative Plan & Review (opt-in with Studio) ---
  if (studioEnabled) {
    registerPlanTools(server, piClient);
  }

  // --- Engine-Agnostic Subframe Batch Inspector ---
  registerSubframeTools(server, piClient);

  // --- PixInsight-Exclusive Tools ---
  registerPixInsightExclusiveImageTools(server, piClient, { includeWindowMaskTools: false });
  registerProcessingTools(server, piClient);
  registerWorkspaceTools(server, piClient);
  if (enabled.has("export_container")) registerExportTools(server, piClient);
  if (enabled.has("discover_assets")) registerAssetTools(server, piClient);

  // --- Siril-Exclusive Tools ---
  registerSirilExclusiveTools(server, sirilSession, { includeSnapshots: false });

  // --- Seti Astro Suite Pro-Exclusive Tools ---
  registerSasproExclusiveTools(server, sasproSession);

  return server;
}
