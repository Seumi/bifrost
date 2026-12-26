import { defineTool } from "./definition.js";
import { extname } from "node:path";
import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { BifrostPort } from "@bifrost/engine/bifrost/port";
import { execPjsrJson, jsonContent, jsonErrorContent } from "@bifrost/engine/pjsr/exec";
import { recordArtifact, withArtifactWrite } from "@bifrost/engine/application/artifacts";
import { cloneImageScript, manageWindowsScript, setMaskScript } from "@bifrost/engine/pjsr/workspace";
import { cropPadWcsScript, exportDeliverableScript, manageMetadataScript, managePreviewsScript } from "@bifrost/engine/pjsr/advanced";

const intRectArraySchema = z.array(z.number().int()).length(4);
const numRectArraySchema = z.array(z.number()).length(4);
const point2ArraySchema = z.array(z.number()).length(2);
const rgb3ArraySchema = z.array(z.number().min(0).max(1)).length(3);
const displayFunctionSchema = z.array(z.array(z.number()).length(5)).length(4);

function toRectTuple(rect: number[] | undefined): [number, number, number, number] | undefined {
  if (!rect) return undefined;
  return [rect[0]!, rect[1]!, rect[2]!, rect[3]!];
}

const imageSchema = z.object({
  id: z.string(),
  filePath: z.union([z.string(), z.null()]),
  geometry: z.object({ width: z.number().int(), height: z.number().int(), channels: z.number().int() }),
  sample: z.object({ bits: z.number().int(), floatingPoint: z.boolean(), color: z.boolean() }),
  astrometry: z.object({ hasSolution: z.boolean() }),
  views: z.array(z.object({ id: z.string(), kind: z.enum(["main", "preview"]) }).passthrough()),
}).passthrough();
const imageListSchema = z.object({ images: z.array(imageSchema) });
const imageOpenSchema = z.object({ images: z.array(imageSchema).min(1) });
const imageSaveSchema = z.object({ imageId: z.string(), path: z.string(), saved: z.literal(true), formatHints: z.string() }).passthrough();
const exportResultSchema = z.object({ viewId: z.string(), outputPath: z.string(), width: z.number(), height: z.number() }).passthrough();
const cloneResultSchema = z.object({ sourceViewId: z.string(), newId: z.string(), width: z.number(), height: z.number() }).passthrough();
const maskResultSchema = z.object({ viewId: z.string(), hasMask: z.boolean(), maskId: z.string().nullable(), enabled: z.boolean(), inverted: z.boolean(), showMask: z.boolean() }).passthrough();
const arrangeIconsSchema = z.object({
  edge: z.enum(["left", "right", "bottom"]).default("left").describe("Desktop edge to align iconized windows along"),
  startX: z.number().int().min(0).max(8000).optional().describe("Optional starting X coordinate in desktop pixels"),
  startY: z.number().int().min(0).max(8000).optional().describe("Optional starting Y coordinate in desktop pixels"),
  spacingX: z.number().int().min(60).max(1000).optional().describe("Horizontal grid step between icon columns (default 260)"),
  spacingY: z.number().int().min(24).max(400).optional().describe("Vertical grid step between icon rows (default 40)"),
  maxRows: z.number().int().min(1).max(64).optional().describe("Icons per column (or row for edge='bottom'; default 16)"),
  onlyIconic: z.boolean().default(true).describe("If true (default), arrange only already-iconized windows; if false, iconize all open windows first"),
}).strict();

const quitHostSchema = z.object({
  confirm: z.literal(true).describe("Must be true to confirm graceful PixInsight shutdown (closes all windows non-blockingly first)"),
  discardUnsavedChanges: z.boolean().default(false).describe("If false (default), aborts quit cleanly if any open window has unsaved edits"),
}).strict();

const manageResultSchema = z.object({
  closed: z.array(z.string()),
  skippedUnsaved: z.array(z.string()).default([]),
  iconized: z.array(z.string()),
  shown: z.array(z.string()),
  arrangedIcons: z.array(z.object({ id: z.string(), x: z.number(), y: z.number() }).passthrough()).default([]),
  stfUpdated: z.array(z.string()).default([]),
  missing: z.array(z.string()),
  quit: z.record(z.unknown()).optional(),
}).passthrough();
const previewResultSchema = z.object({ viewId: z.string(), previews: z.array(z.unknown()) }).passthrough();
const metadataResultSchema = z.object({ viewId: z.string() }).passthrough();

export function registerImageManagementTools(server: McpServer, bifrost: BifrostPort): void {
  defineTool(server, bifrost, "inspect_image", "Inspect image identity, history position, modification and display state, astrometry and property identifiers. Request specific property values by id.", {
    imageId: z.string().min(1), propertyIds: z.array(z.string().min(1)).max(100).default([]),
  }, async ({ imageId, propertyIds }, target) => {
    try { return jsonContent(await target.request("image.describe", { imageId, propertyIds })); }
    catch (error) { return jsonErrorContent(error); }
  });

  defineTool(server, bifrost, "list_open_images",
    "List open PixInsight images and view identifiers. Defaults to a compact summary (id, size, channels, WCS, iconic/previews) to keep context lean; pass verbose:true for full metadata and runtime details.",
    {
      verbose: z.boolean().default(false).describe("Include full file paths, detailed sample metadata, and full runtime identity (default false)"),
    },
    async ({ verbose }, target) => {
      try {
        const { images } = imageListSchema.parse(await target.request("image.list", {}));
        const compactRuntime = target.identity
          ? { instanceId: target.identity.instanceId, sessionId: target.identity.sessionId }
          : null;
        if (images.length === 0)
          return {
            structuredContent: { data: { images: [], runtime: verbose ? (target.identity ?? null) : compactRuntime } },
            content: [{ type: "text" as const, text: "No images are currently open in PixInsight." }],
          };
        const outImages = verbose
          ? images
          : images.map((img) => ({
              id: img.id,
              size: `${img.geometry.width}x${img.geometry.height}`,
              geometry: img.geometry,
              channels: img.geometry.channels,
              bits: `${img.sample.bits}${img.sample.floatingPoint ? "f" : "i"}`,
              hasWcs: img.astrometry.hasSolution,
              ...(typeof img.iconic === "boolean" ? { iconic: img.iconic } : {}),
              ...(img.views.length > 1 ? { previews: img.views.filter((v) => v.kind === "preview").map((v) => v.id) } : {}),
            }));
        const lines = images.map((image) =>
          `- **${image.id}**: ${image.geometry.width}x${image.geometry.height}, ${image.geometry.channels}ch, ` +
          `${image.sample.color ? "color" : "mono"}, ${image.sample.bits}${image.sample.floatingPoint ? "f" : "i"}` +
          `${image.astrometry.hasSolution ? ", WCS" : ""}` +
          `${image.iconic === true ? ", iconic" : ""}` +
          `${verbose && image.filePath ? ` (${image.filePath})` : ""}` +
          `${image.views.length > 1 ? `; previews: ${image.views.filter((v) => v.kind === "preview").map((v) => v.id).join(", ")}` : ""}`,
        );
        return {
          structuredContent: { data: { images: outImages, runtime: verbose ? (target.identity ?? null) : compactRuntime } },
          content: [{ type: "text" as const, text: `Open images (${images.length}):\n${lines.join("\n")}` }],
        };
      } catch (error) {
        return jsonErrorContent(error);
      }
    });

  defineTool(server, bifrost,
    "open_image",
    "Open an image file in PixInsight. One file may produce multiple image windows.",
    {
      filePath: z.string().describe("Absolute input path"),
      imageId: z.string().optional().describe("Requested image id"),
      formatHints: z.string().optional().describe("Raw PixInsight input format hints"),
      copy: z.boolean().default(false).describe("Open as a copy"),
      visible: z.boolean().default(true).describe("Show opened windows"),
    },
    async ({ filePath, imageId, formatHints, copy, visible }, target) => {
      try {
        const args: Record<string, string | boolean> = { path: filePath, copy, visible };
        if (imageId !== undefined) args.imageId = imageId;
        if (formatHints !== undefined) args.formatHints = formatHints;
        const { images } = imageOpenSchema.parse(await target.request("image.open", args));
        const lines = images.map((image) =>
          `- **${image.id}** (${image.geometry.width}x${image.geometry.height}, ${image.geometry.channels}ch)`,
        );
        return { structuredContent: { data: { images } }, content: [{ type: "text" as const, text: `Opened ${images.length} image(s):\n${lines.join("\n")}` }] };
      } catch (error) {
        return jsonErrorContent(error);
      }
    },
  );

  const deliverableItemSchema = z.object({
    filePath: z.string().min(1).describe("Absolute output path (.xisf, .fits, .tif, .png, .jpg)"),
    bitDepth: z.enum(["8", "16", "32f"]).optional(),
    iccProfile: z.string().min(1).optional().describe("ICC profile name (e.g. 'sRGB' or 'sRGB IEC61966-2.1')"),
    maxEdge: z.number().int().min(128).max(16384).optional(),
    quality: z.number().int().min(10).max(100).optional(),
    compression: z.enum(["zlib+sh", "zstd+sh", "lz4+sh", "lz4hc+sh", "zlib", "zstd", "lz4", "lz4hc", "none"]).optional(),
    formatHints: z.string().optional(),
  }).strict();

  defineTool(server, bifrost,
    "save_image",
    "Save a complete image window (XISF defaults to lossless zlib+sh compression) OR non-destructively export one or more " +
      "finished deliverables (.xisf/.tif/.png/.jpg) via `deliverables` or single-file options (`bitDepth`, `iccProfile`, `maxEdge`, `quality`) " +
      "with real sRGB ICC conversion/embedding. Receipts are recorded cleanly under ~/.bifrost/ledgers/ (never polluting export folders).",
    {
      viewId: z.string().describe("Main image id to save or export"),
      filePath: z.string().optional().describe("Absolute output path (.xisf, .fits, .tif, .png, .jpg); omit when using `deliverables`"),
      deliverables: z.array(deliverableItemSchema).min(1).max(8).optional()
        .describe("Batch export multiple formats/resolutions from one view in a single call (e.g. 32f XISF + 16-bit TIFF + full sRGB JPG + 3200px social JPG)"),
      overwrite: z.boolean().default(false).describe("Allow overwriting existing file(s)"),
      strict: z.boolean().default(true).describe("Strict mode for direct image.save"),
      compression: z.enum(["zlib+sh", "zstd+sh", "lz4+sh", "lz4hc+sh", "zlib", "zstd", "lz4", "lz4hc", "none"])
        .default("zlib+sh").describe("XISF compression codec"),
      formatHints: z.string().optional().describe("Raw output format hints for direct save; overrides compression"),
      bitDepth: z.enum(["8", "16", "32f"]).optional()
        .describe("Deliverable export: non-destructively convert output bit depth (8, 16, or 32f)"),
      iccProfile: z.string().min(1).optional()
        .describe("Deliverable export: target ICC profile ('sRGB' or 'sRGB IEC61966-2.1'); converts if source has ICC or assigns if unassigned"),
      maxEdge: z.number().int().min(128).max(16384).optional()
        .describe("Deliverable export: non-destructively downsample longest edge to at most N pixels"),
      quality: z.number().int().min(10).max(100).optional()
        .describe("Deliverable export: JPEG quality 10..100"),
    },
    async ({ viewId, filePath, deliverables, overwrite, strict, compression, formatHints, bitDepth, iccProfile, maxEdge, quality }, target) => {
      try {
        const bound = target.bind ? await target.bind() : target;
        const saveOne = async (spec: {
          filePath: string;
          bitDepth?: "8" | "16" | "32f";
          iccProfile?: string;
          maxEdge?: number;
          quality?: number;
          compression: string;
          formatHints?: string;
        }) => {
          const isDeliverable =
            spec.bitDepth !== undefined || spec.iccProfile !== undefined || spec.maxEdge !== undefined || spec.quality !== undefined;
          if (isDeliverable) {
            return await withArtifactWrite(spec.filePath, async () => {
              const exported = await execPjsrJson(
                bound,
                exportDeliverableScript({
                  viewId,
                  outputPath: spec.filePath,
                  ...(spec.bitDepth !== undefined ? { bitDepth: spec.bitDepth } : {}),
                  ...(spec.iccProfile !== undefined ? { iccProfile: spec.iccProfile } : {}),
                  ...(spec.quality !== undefined ? { quality: spec.quality } : {}),
                  overwrite,
                  compression: spec.compression,
                  ...(spec.maxEdge !== undefined ? { maxEdge: spec.maxEdge } : {}),
                }),
                undefined,
                exportResultSchema,
              );
              const artifact = await recordArtifact(exported.outputPath, null, { kind: "image" });
              return { ...exported, artifact, exported: true };
            });
          }
          const xisf = extname(spec.filePath).toLowerCase() === ".xisf";
          const hints = spec.formatHints ?? (xisf ? `compression-codec ${spec.compression}` : "");
          return await withArtifactWrite(spec.filePath, async () => {
            const saved = imageSaveSchema.parse(await bound.request("image.save", {
              imageId: viewId, path: spec.filePath, overwrite, strict, formatHints: hints,
            }));
            const artifact = await recordArtifact(saved.path, saved.source ?? null, { kind: "image" });
            return { ...saved, artifact };
          });
        };

        if (deliverables && deliverables.length > 0) {
          const results = [];
          const lines: string[] = [];
          for (const item of deliverables) {
            const out = await saveOne({
              filePath: item.filePath,
              ...(item.bitDepth !== undefined ? { bitDepth: item.bitDepth } : {}),
              ...(item.iccProfile !== undefined ? { iccProfile: item.iccProfile } : {}),
              ...(item.maxEdge !== undefined ? { maxEdge: item.maxEdge } : {}),
              ...(item.quality !== undefined ? { quality: item.quality } : {}),
              compression: item.compression ?? compression,
              ...(item.formatHints !== undefined ? { formatHints: item.formatHints } : {}),
            });
            results.push(out);
            const art = out.artifact as { bytes?: number } | undefined;
            const sizeMb = typeof art?.bytes === "number" ? ` (${(art.bytes / 1048576).toFixed(1)} MB)` : "";
            lines.push(`- ${item.filePath}${sizeMb}`);
          }
          return {
            structuredContent: { data: { viewId, deliverables: results, count: results.length } },
            content: [{ type: "text" as const, text: `Exported ${results.length} deliverable(s) from **${viewId}**:\n${lines.join("\n")}` }],
          };
        }

        if (!filePath) return jsonErrorContent(new Error("filePath or deliverables is required for save_image"));
        const single = await saveOne({
          filePath,
          ...(bitDepth !== undefined ? { bitDepth } : {}),
          ...(iccProfile !== undefined ? { iccProfile } : {}),
          ...(maxEdge !== undefined ? { maxEdge } : {}),
          ...(quality !== undefined ? { quality } : {}),
          compression,
          ...(formatHints !== undefined ? { formatHints } : {}),
        }) as Record<string, unknown>;
        const art = single.artifact as { bytes?: number } | undefined;
        const sizeMb = typeof art?.bytes === "number" ? ` (${(art.bytes / 1048576).toFixed(1)} MB)` : "";
        const labelPath = String(single.outputPath ?? single.path ?? filePath);
        const text = single.exported
          ? `Exported **${String(single.viewId ?? viewId)}** -> ${labelPath}${sizeMb} (${String(single.width)}x${String(single.height)}, ${String(single.bitDepth ?? "auto")}-bit${single.iccProfile ? `, ICC=${String(single.iccProfile)}` : ""}).`
          : `Saved **${String(single.imageId ?? viewId)}** to ${labelPath}${sizeMb}${single.formatHints ? ` [${String(single.formatHints)}]` : ""}.`;
        return { structuredContent: { data: single }, content: [{ type: "text" as const, text }] };
      } catch (error) {
        return jsonErrorContent(error);
      }
    },
  );

  registerPixInsightExclusiveImageTools(server, bifrost);
}

/** PixInsight-only window/mask/preview/metadata tools, reusable by both standalone PI and Unified Bifrost servers. */
export function registerPixInsightExclusiveImageTools(
  server: McpServer,
  bifrost: BifrostPort,
  options: { includeWindowMaskTools?: boolean } = {},
): void {
  const includeWindowMaskTools = options.includeWindowMaskTools !== false;
  if (includeWindowMaskTools) {
  defineTool(server, bifrost,
    "clone_image",
    "Duplicate an open image window into a new view ID, preserving sample format, FITS keywords, and astrometric solution (WCS).",
    {
      viewId: z.string().min(1).describe("Source view ID to clone"),
      newId: z.string().min(1).describe("Destination image window ID"),
      visible: z.boolean().default(true).describe("Show the cloned window (default true)"),
      iconic: z.boolean().default(false).describe("Iconize the cloned window after creation"),
      overwrite: z.boolean().default(false).describe("Force-close existing window with newId if present"),
    },
    async ({ viewId, newId, visible, iconic, overwrite }, target) => {
      try {
        const data = await execPjsrJson(target, cloneImageScript(viewId, newId, { visible, iconic, overwrite }), undefined, cloneResultSchema);
        return {
          structuredContent: { data },
          content: [{ type: "text" as const, text: `Cloned **${data.sourceViewId}** -> **${data.newId}** (${data.width}x${data.height}).` }],
        };
      } catch (error) {
        return jsonErrorContent(error);
      }
    },
  );

  defineTool(server, bifrost,
    "set_mask",
    "Attach, invert, enable/disable, hide/show, or remove a mask on an open PixInsight image window.",
    {
      viewId: z.string().min(1).describe("Target image window ID"),
      maskViewId: z.string().min(1).optional().describe("Mask image window ID to attach"),
      remove: z.boolean().default(false).describe("Set true to remove the current mask"),
      enabled: z.boolean().optional().describe("Enable or disable mask protection"),
      inverted: z.boolean().optional().describe("Invert mask"),
      showMask: z.boolean().optional().describe("Show or hide red mask overlay"),
    },
    async ({ viewId, maskViewId, remove, enabled, inverted, showMask }, target) => {
      try {
        const data = await execPjsrJson(target, setMaskScript(viewId, { maskViewId, remove, enabled, inverted, showMask }), undefined, maskResultSchema);
        const text = data.hasMask
          ? `Mask on **${data.viewId}**: **${data.maskId}** (enabled=${data.enabled}, inverted=${data.inverted}, showMask=${data.showMask}).`
          : `Mask removed from **${data.viewId}**.`;
        return { structuredContent: { data }, content: [{ type: "text" as const, text }] };
      } catch (error) {
        return jsonErrorContent(error);
      }
    },
  );

  defineTool(server, bifrost,
    "manage_windows",
    "Close (specific closeIds, closeMatching glob wildcards like 'tmp_*' with keepIds whitelist, or closeAllExcept), iconize, " +
      "show/restore, arrange iconized windows into a neat desktop grid (arrangeIcons), update GUI STF, or gracefully quit " +
      "PixInsight (quitHost) without ever opening blocking modal save dialogs.",
    {
      closeIds: z.array(z.string().min(1)).max(64).default([]).describe("Window IDs to close"),
      closeAllExcept: z.array(z.string().min(1)).max(64).optional()
        .describe("Close every open image window EXCEPT these window IDs (non-blocking)"),
      closeMatching: z.array(z.string().min(1)).max(32).optional()
        .describe("Close open windows matching glob patterns (e.g. ['tmp_*', '*_trial']), respecting keepIds"),
      keepIds: z.array(z.string().min(1)).max(64).optional()
        .describe("Whitelist of window IDs never closed by closeMatching"),
      discardUnsavedChanges: z.boolean().default(true)
        .describe("Force-close target windows without prompting (default true). Pass false to skip unsaved windows cleanly."),
      iconizeIds: z.array(z.string().min(1)).max(64).default([]).describe("Window IDs to minimize to desktop icons"),
      showIds: z.array(z.string().min(1)).max(64).default([]).describe("Window IDs to show/restore"),
      arrangeIcons: arrangeIconsSchema.optional()
        .describe("Neatly arrange iconized windows into a grid along the left, right, or bottom desktop edge"),
      stfIds: z.array(z.string().min(1)).max(64).default([]).describe("View IDs whose live GUI STF should be updated (does not alter pixel data)"),
      stfMode: z.enum(["auto", "auto_unlinked", "reset", "explicit"]).default("auto")
        .describe("STF mode for stfIds: 'auto' (linked), 'auto_unlinked' (unlinked RGB), 'reset' (linear), or 'explicit'"),
      shadowsClipping: z.number().min(-10).max(-0.1).optional().describe("Shadow clipping sigma for auto/auto_unlinked STF (default -2.8)"),
      targetBackground: z.number().min(0.01).max(0.95).optional().describe("Target background median for auto/auto_unlinked STF (default 0.25)"),
      displayFunction: displayFunctionSchema.optional().describe("Explicit 4x5 STF matrix required when stfMode='explicit'"),
      quitHost: quitHostSchema.optional()
        .describe("Explicitly request graceful PixInsight exit after closing open windows (requires confirm:true)"),
    },
    async ({ closeIds, closeAllExcept, closeMatching, keepIds, discardUnsavedChanges, iconizeIds, showIds, arrangeIcons, stfIds, stfMode, shadowsClipping, targetBackground, displayFunction, quitHost }, target) => {
      try {
        const data = await execPjsrJson(target, manageWindowsScript({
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
        }), undefined, manageResultSchema);
        const parts: string[] = [];
        if (data.closed.length) parts.push(`closed: ${data.closed.join(", ")}`);
        if (data.skippedUnsaved && data.skippedUnsaved.length) parts.push(`skippedUnsaved: ${data.skippedUnsaved.join(", ")}`);
        if (data.iconized.length) parts.push(`iconized: ${data.iconized.join(", ")}`);
        if (data.shown.length) parts.push(`shown: ${data.shown.join(", ")}`);
        if (data.arrangedIcons && data.arrangedIcons.length) parts.push(`arrangedIcons: ${data.arrangedIcons.length}`);
        if (data.stfUpdated && data.stfUpdated.length) parts.push(`stf(${stfMode}): ${data.stfUpdated.join(", ")}`);
        if (data.missing.length) parts.push(`missing: ${data.missing.join(", ")}`);
        if (data.quit) parts.push(`quit: ${JSON.stringify(data.quit)}`);
        return {
          structuredContent: { data },
          content: [{ type: "text" as const, text: parts.length ? `Windows updated (${parts.join("; ")}).` : "No window changes requested." }],
        };
      } catch (error) {
        return jsonErrorContent(error);
      }
    },
  );
  }

  defineTool(server, bifrost,
    "manage_previews",
    "Create, modify, list, or delete PixInsight ROI Previews on an image window. Target a created preview directly via " +
      "viewId='WindowId->PreviewId' in run_process, render_view, or measure_image for fast 1:1 parameter trials.",
    {
      viewId: z.string().min(1).describe("Parent image window or main view ID"),
      action: z.enum(["list", "create", "modify", "delete", "delete_all"]).describe("Preview management action"),
      previewId: z.string().min(1).optional().describe("Preview ID (optional custom name for create; required for modify/delete)"),
      newId: z.string().min(1).optional().describe("Optional new preview ID for modify"),
      rect: intRectArraySchema.optional().describe("Preview rectangle [x0, y0, x1, y1] in pixels (required for create/modify)"),
    },
    async ({ viewId, action, previewId, newId, rect }, target) => {
      try {
        const result = await execPjsrJson(
          target,
          managePreviewsScript(viewId, {
            action,
            ...(previewId !== undefined ? { previewId } : {}),
            ...(newId !== undefined ? { newId } : {}),
            ...(rect !== undefined ? { rect: toRectTuple(rect)! } : {}),
          }),
          undefined,
          previewResultSchema,
        );
        return jsonContent(result);
      } catch (error) {
        return jsonErrorContent(error);
      }
    },
  );

  defineTool(server, bifrost,
    "manage_metadata",
    "Read/write FITS header keywords, inspect WCS & XISF property IDs, copy FITS keywords + WCS astrometric solution + RGBWorkingSpace " +
      "from a source window onto a derived/PixelMath window, OR perform WCS-preserving Crop / Pad / DynamicCrop (with optional rotation " +
      "and non-destructive clone to newId) via action='crop_pad_wcs'.",
    {
      action: z.enum(["get", "set_keywords", "copy", "crop_pad_wcs"]).describe("Metadata or WCS-preserving geometry operation"),
      viewId: z.string().min(1).describe("Target image window or view ID"),
      sourceViewId: z.string().min(1).optional().describe("Source window ID to copy metadata/WCS from (required for action='copy'; optional WCS donor for action='crop_pad_wcs')"),
      copyKeywords: z.boolean().optional().describe("For copy: copy FITS keywords (default true)"),
      copyWcs: z.boolean().optional().describe("For copy: copy astrometric WCS solution (default true)"),
      copyRgbWorkingSpace: z.boolean().optional().describe("For copy: copy RGBWorkingSpace (default true)"),
      keywords: z.array(z.object({
        name: z.string().min(1).max(64),
        value: z.string(),
        comment: z.string().optional(),
      }).strict()).max(128).optional().describe("FITS keywords to insert or update (required when action='set_keywords')"),
      mode: z.enum(["crop", "pad", "dynamic_crop"]).optional().describe("For action='crop_pad_wcs': 'crop' (rect), 'pad' (margins), or 'dynamic_crop' (center/width/height/angleDeg)"),
      newId: z.string().min(1).optional().describe("For action='crop_pad_wcs': optional destination view ID to leave source untouched"),
      overwrite: z.boolean().optional().describe("For action='crop_pad_wcs' with newId: overwrite existing window if present (default false)"),
      rect: numRectArraySchema.optional().describe("For action='crop_pad_wcs' mode='crop': pixel rectangle [x0, y0, x1, y1]"),
      margins: numRectArraySchema.optional().describe("For action='crop_pad_wcs' mode='pad': pixel margins [left, top, right, bottom] (e.g. [250,250,250,250] for matte border)"),
      center: point2ArraySchema.optional().describe("For action='crop_pad_wcs' mode='dynamic_crop': crop center [cx, cy] in pixels (or 0..1 normalized)"),
      width: z.number().positive().optional().describe("For action='crop_pad_wcs' mode='dynamic_crop': output width in pixels"),
      height: z.number().positive().optional().describe("For action='crop_pad_wcs' mode='dynamic_crop': output height in pixels"),
      angleDeg: z.number().min(-180).max(180).optional().describe("For action='crop_pad_wcs' mode='dynamic_crop': rotation angle in degrees (e.g. 25)"),
      fillColor: rgb3ArraySchema.optional().describe("For action='crop_pad_wcs': fill RGB [r, g, b] in 0..1 for padded/rotated borders (default [0,0,0])"),
      visible: z.boolean().optional().describe("For action='crop_pad_wcs' with newId: show created window (default true)"),
    },
    async ({
      action, viewId, sourceViewId, copyKeywords, copyWcs, copyRgbWorkingSpace, keywords,
      mode, newId, overwrite, rect, margins, center, width, height, angleDeg, fillColor, visible,
    }, target) => {
      try {
        if (action === "crop_pad_wcs") {
          if (!mode) throw new Error("mode ('crop' | 'pad' | 'dynamic_crop') is required for action='crop_pad_wcs'");
          const result = await execPjsrJson(
            target,
            cropPadWcsScript({
              viewId,
              mode,
              ...(newId !== undefined ? { newId } : {}),
              ...(overwrite !== undefined ? { overwrite } : {}),
              ...(sourceViewId !== undefined ? { sourceWcsViewId: sourceViewId } : {}),
              ...(rect !== undefined ? { rect: [rect[0]!, rect[1]!, rect[2]!, rect[3]!] } : {}),
              ...(margins !== undefined ? { margins: [margins[0]!, margins[1]!, margins[2]!, margins[3]!] } : {}),
              ...(center !== undefined ? { center: [center[0]!, center[1]!] } : {}),
              ...(width !== undefined ? { width } : {}),
              ...(height !== undefined ? { height } : {}),
              ...(angleDeg !== undefined ? { angleDeg } : {}),
              ...(fillColor !== undefined ? { fillColor: [fillColor[0]!, fillColor[1]!, fillColor[2]!] } : {}),
              ...(visible !== undefined ? { visible } : {}),
            }),
            undefined,
            metadataResultSchema,
          );
          return jsonContent(result);
        }
        const result = await execPjsrJson(
          target,
          manageMetadataScript({
            action,
            viewId,
            ...(sourceViewId !== undefined ? { sourceViewId } : {}),
            ...(copyKeywords !== undefined ? { copyKeywords } : {}),
            ...(copyWcs !== undefined ? { copyWcs } : {}),
            ...(copyRgbWorkingSpace !== undefined ? { copyRgbWorkingSpace } : {}),
            ...(keywords !== undefined ? { keywords } : {}),
          }),
          undefined,
          metadataResultSchema,
        );
        return jsonContent(result);
      } catch (error) {
        return jsonErrorContent(error);
      }
    },
  );
}
