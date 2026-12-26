import { defineTool } from "./definition.js";
import { z } from "zod";
import { randomUUID } from "node:crypto";
import { readFile, stat, unlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { BifrostPort } from "@bifrost/engine/bifrost/port";
import { execPjsrJson, jsonErrorContent } from "@bifrost/engine/pjsr/exec";
import { renderResultSchema } from "@bifrost/engine/pjsr/results";
import { renderScript } from "@bifrost/engine/pjsr/render";
import { readActivePlan, summarizePlan } from "@bifrost/engine/application/plan-store";
import { decodeImageDataUrl, registerRoiCaptureResource } from "./roi-capture.js";

export const STUDIO_RESOURCE_URI = "ui://bifrost/studio.html";
export const STUDIO_MIME_TYPE = "text/html;profile=mcp-app";
export const STUDIO_TOOL_META: Record<string, unknown> = {
  ui: { resourceUri: STUDIO_RESOURCE_URI },
  "ui/resourceUri": STUDIO_RESOURCE_URI,
};

const STUDIO_ENTRYPOINT_META: Record<string, unknown> = {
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

const rectArraySchema = z.array(z.number()).length(4);
const stfModeSchema = z.enum(["auto", "auto_unlinked", "asis", "view"]);
const inspectModeSchema = z.enum(["rgb", "r", "g", "b", "l", "clipping"]);
const densityModeSchema = z.enum(["guided", "pro"]);
const annotationKindSchema = z.enum(["info", "issue", "good", "target"]);
const mediaKindSchema = z.enum(["reference", "temp", "diagram"]);
const annotationItemSchema = z.object({
  id: z.string().min(1).max(60).optional().describe("Optional stable annotation ID"),
  label: z.string().min(1).max(120).describe("Short callout heading shown on the canvas (e.g. 'Bright Ridge Clipping')"),
  note: z.string().max(1200).optional().describe("Teaching explanation or quantitative diagnostic note shown when hovering/clicking the callout"),
  kind: annotationKindSchema.optional().describe("Callout semantic color: info (blue), issue (red), good (teal), or target (amber)"),
  x: z.number().optional().describe("Optional source pixel X coordinate for a pin callout"),
  y: z.number().optional().describe("Optional source pixel Y coordinate for a pin callout"),
  rect: rectArraySchema.optional().describe("Optional source pixel rectangle [x0, y0, x1, y1] for a region highlight callout"),
}).strict();
const mediaItemSchema = z.object({
  id: z.string().min(1).max(80).optional().describe("Optional stable media ID"),
  label: z.string().min(1).max(120).describe("Display title (e.g. 'NGC 1499 Reference', 'Scratch Preview')"),
  path: z.string().min(1).max(1024).describe("Absolute local filesystem path to a JPEG, PNG, WebP, or GIF image"),
  kind: mediaKindSchema.optional().describe("Category: 'reference' (benchmark photo), 'temp' (temporary render), or 'diagram' (teaching graphic)"),
  note: z.string().max(600).optional().describe("Optional caption or teaching context"),
}).strict();
const candidateItemSchema = z.object({
  viewId: z.string().min(1).describe("Open PixInsight view ID for this candidate"),
  label: z.string().min(1).max(120).optional().describe("Human-friendly title (e.g. 'Version A · Warm Copper')"),
  summary: z.string().max(600).optional().describe("Concise description of processing changes or visual trade-offs"),
  badge: z.string().max(40).optional().describe("Optional short tag (e.g. 'Recommended', 'Soft Stars')"),
  stf: stfModeSchema.optional().describe("Optional per-candidate STF override"),
}).strict();

export interface StudioHostInfo {
  engine: "pixinsight" | "siril" | "saspro" | "generic";
  displayName: string;
  capabilities: {
    multiView: boolean;
    previews: boolean;
    history: boolean;
    syncHostStf: boolean;
    nativeMeasure: boolean;
    stfModes: Array<"auto" | "auto_unlinked" | "asis" | "view">;
  };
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

interface StudioMediaItem {
  id: string;
  label: string;
  kind: "reference" | "temp" | "diagram";
  dataUrl: string;
  sourcePath: string;
  bytes: number;
  note?: string;
}

const MAX_MEDIA_BYTES = 15 * 1024 * 1024;
const MEDIA_MIME_BY_EXT: Record<string, string> = {
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".png": "image/png",
  ".webp": "image/webp",
  ".gif": "image/gif",
};

async function loadLocalMediaItems(
  items: Array<z.infer<typeof mediaItemSchema>>,
): Promise<StudioMediaItem[]> {
  const out: StudioMediaItem[] = [];
  for (let i = 0; i < items.length; ++i) {
    const item = items[i]!;
    const absPath = resolve(item.path);
    const ext = extname(absPath).toLowerCase();
    const mime = MEDIA_MIME_BY_EXT[ext];
    if (!mime) {
      throw new Error(`Unsupported media file extension '${ext || "(none)"}' for '${item.label}'. Supported: jpg, jpeg, png, webp, gif.`);
    }
    const info = await stat(absPath);
    if (!info.isFile() || info.size === 0) {
      throw new Error(`Media file not found or empty: ${absPath}`);
    }
    if (info.size > MAX_MEDIA_BYTES) {
      throw new Error(`Media file '${item.label}' exceeds 15 MiB limit (${info.size} bytes).`);
    }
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

interface StudioAnnotation {
  id: string;
  label: string;
  note?: string;
  kind: "info" | "issue" | "good" | "target";
  x?: number;
  y?: number;
  rect?: [number, number, number, number];
}

interface StudioComparisonSession {
  id: string;
  title: string;
  prompt?: string;
  stf: "auto" | "auto_unlinked" | "asis" | "view";
  rect: [number, number, number, number] | null;
  candidates: Array<{
    viewId: string;
    label: string;
    summary?: string;
    badge?: string;
    stf?: "auto" | "auto_unlinked" | "asis" | "view";
    width?: number;
    height?: number;
    exists: boolean;
  }>;
  createdAt: string;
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
});

function toRectTuple(rect: number[] | undefined): [number, number, number, number] | undefined {
  if (!rect) return undefined;
  return [rect[0]!, rect[1]!, rect[2]!, rect[3]!];
}

async function loadStudioHtml(): Promise<string> {
  const envOverride = process.env.BIFROST_STUDIO_HTML?.trim();
  const here = dirname(fileURLToPath(import.meta.url));
  const candidates = [
    ...(envOverride ? [resolve(envOverride)] : []),
    resolve(here, "../ui/studio.html"),
    resolve(here, "./ui/studio.html"),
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
    `Bifrost Studio UI bundle not found (${candidates.join(", ")}). Run 'npm run build' to generate build/ui/studio.html. ` +
      (lastErr instanceof Error ? lastErr.message : ""),
  );
}

/**
 * Registers the SEP-1865 MCP App UI resource (`ui://bifrost/studio.html`),
 * the interactive `open_studio` workbench tool (exposed in Antigravity aux_pane & global sidebar),
 * and the app-only `bifrost_app_render` preview fetcher backed by native C++20 `native.image.render`.
 */
export function registerStudioTools(server: McpServer, bifrost: BifrostPort): void {
  let latestComparison: StudioComparisonSession | null = null;
  let latestMedia: StudioMediaItem[] = [];
  const saveRoiCapture = registerRoiCaptureResource(server);

  if (typeof server.registerResource === "function") {
    server.registerResource(
      "Bifrost Studio",
      STUDIO_RESOURCE_URI,
      {
        title: "Bifrost Studio",
        description:
          "Interactive PixInsight astrophotography inspector, Before/After Split & Blink comparator, history scrubber, and native C++20 diagnostics.",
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
    bifrost,
    "open_studio",
    "Open or update the Bifrost Studio astrophotography darkroom workbench for PixInsight: primary single-image darkroom canvas " +
      "with instant Space-blink / Split Before/After inspection, live R/G/B/L channel & highlight/shadow clipping overlays, " +
      "AI visual teaching callout annotations (pass `annotations` to point at regions or features on the canvas while explaining concepts), " +
      "guided-learning vs compact-quantitative density modes, collaborative processing plan & review comments, unified Versions/History drawer, " +
      "native C++20 diagnostics (including 32-bit ROI measurement), and on-demand multi-candidate comparison when `candidates` are provided. " +
      "All parameters are optional.",
    {
      viewId: z.string().min(1).optional().describe("Optional initial primary PixInsight view ID to inspect in the darkroom"),
      compareViewId: z.string().min(1).optional().describe("Optional 'Before' reference view ID for instant Space-blink or Split comparison"),
      tab: z.enum(["viewer", "compare", "plan", "metrics", "history"]).optional()
        .describe("Initial Studio surface ('viewer' for primary darkroom, 'compare' for temporary multi-branch comparison; defaults to 'compare' only when candidates are provided, else 'viewer')"),
      drawer: z.enum(["none", "plan", "metrics", "versions", "views", "history"]).optional()
        .describe("Optional right-hand inspector drawer ('none', 'plan', 'metrics', or 'versions'; legacy 'views'/'history' map to 'versions')"),
      stf: stfModeSchema.default("auto").describe("Initial stretch transfer mode"),
      inspectMode: inspectModeSchema.optional()
        .describe("Optional darkroom inspection overlay ('rgb', 'r', 'g', 'b', 'l' luminance, or 'clipping' highlight/shadow mask)"),
      density: densityModeSchema.optional()
        .describe("Optional UI density: 'guided' (shows learning explanations & health badges) or 'pro' (compact quantitative readout)"),
      annotations: z.array(annotationItemSchema).max(16).optional()
        .describe("Optional AI visual teaching callouts (pins or rectangles with explanations) projected onto the primary darkroom canvas; pass [] to clear"),
      media: z.array(mediaItemSchema).max(12).optional()
        .describe("Optional non-host reference images, temporary renders, or teaching diagrams loaded from local paths and grouped separately from host views; pass [] to clear"),
      activeMediaId: z.string().min(1).max(80).optional()
        .describe("Optional media item ID (from `media`) to focus immediately in the darkroom even when the host engine is offline"),
      candidates: z.array(candidateItemSchema).min(2).max(6).optional()
        .describe("Present 2-6 PixInsight views in the on-demand synchronized comparison sub-view so the user can inspect and pick a primary direction"),
      comparisonTitle: z.string().max(240).optional()
        .describe("Heading for the temporary candidate comparison board (e.g. 'NGC 1499 Palette Branches')"),
      comparisonPrompt: z.string().max(2000).optional()
        .describe("Short guidance or question shown during candidate comparison"),
      rect: rectArraySchema.optional()
        .describe("Optional shared pixel crop [x0, y0, x1, y1] for 1:1 focus or comparison"),
      instanceId: z.number().int().positive().max(Number.MAX_SAFE_INTEGER).optional()
        .describe("PixInsight instance for this call only; omit to use the configured default"),
    },
    async ({ viewId, compareViewId, tab, drawer, stf, inspectMode, density, annotations, media, activeMediaId, candidates, comparisonTitle, comparisonPrompt, rect, instanceId }, source) => {
      if (media !== undefined) {
        try {
          latestMedia = media.length > 0 ? await loadLocalMediaItems(media) : [];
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
      const resolvedActiveMediaId = activeMediaId && latestMedia.some((m) => m.id === activeMediaId)
        ? activeMediaId
        : null;
      const normalizedAnnotations: StudioAnnotation[] | undefined = annotations
        ? annotations.map((a, idx) => ({
            id: a.id?.trim() || `ann_${idx + 1}`,
            label: a.label.trim(),
            ...(a.note?.trim() ? { note: a.note.trim() } : {}),
            kind: a.kind ?? "info",
            ...(typeof a.x === "number" && Number.isFinite(a.x) ? { x: a.x } : {}),
            ...(typeof a.y === "number" && Number.isFinite(a.y) ? { y: a.y } : {}),
            ...(a.rect ? { rect: toRectTuple(a.rect) } : {}),
          }))
        : undefined;

      const buildComparison = (
        images: z.infer<typeof imageListSchema>["images"],
      ): StudioComparisonSession | null => {
        const byId = new Map<string, { width: number; height: number }>();
        for (const img of images) {
          byId.set(img.id, { width: img.geometry.width, height: img.geometry.height });
          for (const v of img.views) {
            if (!byId.has(v.id)) byId.set(v.id, { width: img.geometry.width, height: img.geometry.height });
          }
        }
        if (candidates && candidates.length >= 2) {
          latestComparison = {
            id: `cmp_${randomUUID().slice(0, 8)}`,
            title: comparisonTitle?.trim() || "Visual Comparison",
            ...(comparisonPrompt?.trim() ? { prompt: comparisonPrompt.trim() } : {}),
            stf,
            rect: cropRect,
            candidates: candidates.map((c) => {
              const geom = byId.get(c.viewId);
              return {
                viewId: c.viewId,
                label: c.label?.trim() || c.viewId,
                ...(c.summary?.trim() ? { summary: c.summary.trim() } : {}),
                ...(c.badge?.trim() ? { badge: c.badge.trim() } : {}),
                ...(c.stf ? { stf: c.stf } : {}),
                ...(geom ? { width: geom.width, height: geom.height } : {}),
                exists: images.length === 0 ? true : byId.has(c.viewId),
              };
            }),
            createdAt: new Date().toISOString(),
          };
          return latestComparison;
        }
        if (latestComparison && images.length > 0) {
          latestComparison = {
            ...latestComparison,
            candidates: latestComparison.candidates.map((c) => {
              const geom = byId.get(c.viewId);
              return {
                ...c,
                ...(geom ? { width: geom.width, height: geom.height } : {}),
                exists: byId.has(c.viewId),
              };
            }),
          };
        }
        return latestComparison;
      };

      try {
        const target = source.bind ? await source.bind(instanceId) : source;
        const { images } = imageListSchema.parse(await target.request("image.list", {}));
        const comparison = buildComparison(images);
        const activeViewId = viewId ?? candidates?.[0]?.viewId ?? images[0]?.id ?? null;
        const effectiveCompareB = compareViewId ?? candidates?.[1]?.viewId ?? null;
        const annNote = normalizedAnnotations && normalizedAnnotations.length > 0
          ? `, ${normalizedAnnotations.length} teaching callout${normalizedAnnotations.length === 1 ? "" : "s"}`
          : "";
        const mediaNote = latestMedia.length > 0
          ? `, ${latestMedia.length} reference/temp image${latestMedia.length === 1 ? "" : "s"}`
          : "";
        const summary = candidates && candidates.length >= 2
          ? `Bifrost Studio comparison opened: "${comparison?.title}" (${candidates.map((c) => c.label ?? c.viewId).join(" vs ")}). Waiting for user inspection or selection.`
          : images.length === 0 && latestMedia.length === 0
            ? `Bifrost Studio ready — no images are currently open in ${PIXINSIGHT_HOST_INFO.displayName}.`
            : `Bifrost Studio darkroom opened (${images.length} host view${images.length === 1 ? "" : "s"}${activeViewId ? `, active: ${activeViewId}` : ""}${mediaNote}${annNote}).`;
        return {
          structuredContent: {
            data: {
              mode: "studio",
              host: PIXINSIGHT_HOST_INFO,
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
          content: [{ type: "text" as const, text: summary }],
        };
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        const comparison = buildComparison([]);
        return {
          structuredContent: {
            data: {
              mode: "studio",
              host: PIXINSIGHT_HOST_INFO,
              connected: false,
              error: message,
              images: [],
              media: latestMedia,
              ...(resolvedActiveMediaId ? { activeMediaId: resolvedActiveMediaId } : {}),
              activeViewId: viewId ?? candidates?.[0]?.viewId ?? null,
              compareViewId: compareViewId ?? candidates?.[1]?.viewId ?? null,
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
              runtime: null,
            },
          },
          content: [{ type: "text" as const, text: `Bifrost Studio opened (${PIXINSIGHT_HOST_INFO.displayName} disconnected: ${message}${latestMedia.length > 0 ? `; ${latestMedia.length} reference/temp image(s) available` : ""}).` }],
        };
      }
    },
    false,
    { title: "Bifrost Studio", _meta: STUDIO_ENTRYPOINT_META },
  );

  defineTool(
    server,
    bifrost,
    "bifrost_app_render",
    "App-only fast JPEG frame renderer for Bifrost Studio interactive STF switching, 1:1 ROI crops, A/B comparisons, and ROI context screenshot capture.",
    {
      viewId: z.string().min(1).describe("PixInsight view ID (or media label when clientDataUrl is provided)"),
      stf: z.enum(["auto", "auto_unlinked", "asis", "view"]).default("auto").describe("Stretch mode"),
      rect: rectArraySchema.optional().describe("Optional source crop [x0, y0, x1, y1] in pixels"),
      maxEdge: z.number().int().min(128).max(4096).default(1600).describe("Maximum output edge in pixels"),
      quality: z.number().int().min(40).max(100).default(90).describe("JPEG quality (40..100)"),
      saveCapture: z.boolean().optional().describe("Persist rendered crop as a readable bifrost://roi/{captureId} resource for attaching to model context"),
      clientDataUrl: z.string().min(32).max(14_000_000).optional().describe("Optional client-rendered base64 data URL (for channel/clipping overlays or external local media)"),
      captureLabel: z.string().min(1).max(120).optional().describe("Optional human-friendly label for the saved capture filename"),
      captureWidth: z.number().int().positive().max(16384).optional().describe("Optional pixel width of clientDataUrl"),
      captureHeight: z.number().int().positive().max(16384).optional().describe("Optional pixel height of clientDataUrl"),
      instanceId: z.number().int().positive().max(Number.MAX_SAFE_INTEGER).optional().describe("PixInsight instance for this call only; omit to use default"),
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
            content: [{
              type: "text" as const,
              text: JSON.stringify({ viewId, captureUri: saved.captureUri, captureFilePath: saved.captureFilePath, bytes: bytes.length, renderMs }),
            }],
          };
        } catch (error) {
          return jsonErrorContent(error);
        }
      }
      const targetPath = join(tmpdir(), `bifrost-app-${randomUUID()}.jpg`);
      try {
        const bound = target.bind ? await target.bind(instanceId) : target;
        const useNativeRender = Boolean(bound.identity?.operations?.includes("native.image.render"));
        let result: z.infer<typeof renderResultSchema>;
        if (useNativeRender) {
          const nativeArgs: Record<string, unknown> = {
            viewId,
            outputPath: targetPath,
            stf,
            maxEdge,
            quality,
          };
          if (rect !== undefined) nativeArgs.rect = [...rect];
          const raw = await bound.request("native.image.render", nativeArgs as never);
          result = renderResultSchema.parse(raw);
        } else {
          result = await execPjsrJson(
            bound,
            renderScript(viewId, targetPath, stf, toRectTuple(rect), undefined, quality, undefined, maxEdge),
            undefined,
            renderResultSchema,
          );
        }
        const info = await stat(targetPath);
        if (!info.isFile() || info.size === 0) throw new Error(`App render produced an empty file for ${viewId}`);
        const bytes = await readFile(targetPath);
        const dataUrl = `data:image/jpeg;base64,${bytes.toString("base64")}`;
        const renderMs = Date.now() - started;
        const rawRec = result as Record<string, unknown>;
        const sourceWidth = typeof rawRec.sourceWidth === "number" ? rawRec.sourceWidth : result.width;
        const sourceHeight = typeof rawRec.sourceHeight === "number" ? rawRec.sourceHeight : result.height;
        const cropRect = Array.isArray(rawRec.cropRect) && rawRec.cropRect.length === 4
          ? rawRec.cropRect
          : (rect ? [...rect] : [0, 0, sourceWidth, sourceHeight]);
        const stfMode = typeof rawRec.stfMode === "string" ? rawRec.stfMode : stf;
        const resolvedViewId = typeof rawRec.viewId === "string" ? rawRec.viewId : viewId;
        const saved = saveCapture
          ? await saveRoiCapture({
              bytes,
              mimeType: "image/jpeg",
              label: captureLabel ?? resolvedViewId,
              width: result.width,
              height: result.height,
              ...(cropRect.length === 4 ? { rect: [Number(cropRect[0]), Number(cropRect[1]), Number(cropRect[2]), Number(cropRect[3])] } : {}),
            })
          : null;
        return {
          structuredContent: {
            data: {
              viewId: resolvedViewId,
              dataUrl,
              mimeType: "image/jpeg",
              width: result.width,
              height: result.height,
              sourceWidth,
              sourceHeight,
              cropRect,
              stfMode,
              bytes: info.size,
              renderMs,
              warnings: result.warnings,
              ...(saved ?? {}),
            },
          },
          content: [{
            type: "text" as const,
            text: JSON.stringify({
              viewId: resolvedViewId,
              width: result.width,
              height: result.height,
              stfMode,
              bytes: info.size,
              renderMs,
              ...(saved ? { captureUri: saved.captureUri, captureFilePath: saved.captureFilePath } : {}),
            }),
          }],
        };
      } catch (error) {
        return jsonErrorContent(error);
      } finally {
        try { await unlink(targetPath); } catch {}
      }
    },
    false,
    { title: "Bifrost Studio Render", _meta: APP_ONLY_META },
  );
}
