import { defineTool } from "./definition.js";
import { extname } from "node:path";
import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { BifrostPort } from "@bifrost/engine/bifrost/port";
import { execPjsrJson, jsonContent, jsonErrorContent } from "@bifrost/engine/pjsr/exec";
import { recordArtifact, withArtifactWrite } from "@bifrost/engine/application/artifacts";
import { cloneImageScript, manageWindowsScript, setMaskScript } from "@bifrost/engine/pjsr/workspace";
import { exportDeliverableScript, manageMetadataScript, managePreviewsScript } from "@bifrost/engine/pjsr/advanced";

const intRectArraySchema = z.array(z.number().int()).length(4);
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
const manageResultSchema = z.object({
  closed: z.array(z.string()),
  skippedUnsaved: z.array(z.string()).default([]),
  iconized: z.array(z.string()),
  shown: z.array(z.string()),
  stfUpdated: z.array(z.string()).default([]),
  missing: z.array(z.string()),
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

  defineTool(server, bifrost, "list_open_images", "List every open PixInsight image and its explicit view identifiers.", {}, async (_args, target) => {
    try {
      const { images } = imageListSchema.parse(await target.request("image.list", {}));
      if (images.length === 0)
        return { structuredContent: { data: { images, runtime: target.identity ?? null } }, content: [{ type: "text" as const, text: "No images are currently open in PixInsight." }] };
      const lines = images.map((image) =>
        `- **${image.id}**: ${image.geometry.width}x${image.geometry.height}, ${image.geometry.channels}ch, ` +
        `${image.sample.color ? "color" : "mono"}, ${image.sample.bits}bit${image.sample.floatingPoint ? " float" : " integer"}` +
        `${image.astrometry.hasSolution ? ", WCS" : ""}${image.filePath ? ` (${image.filePath})` : ""}` +
        `${image.views.length > 1 ? `; views: ${image.views.map((view) => view.id).join(", ")}` : ""}`,
      );
      return { structuredContent: { data: { images, runtime: target.identity ?? null } }, content: [{ type: "text" as const, text: `Open images (${images.length}):\n${lines.join("\n")}` }] };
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

  defineTool(server, bifrost,
    "save_image",
    "Save a complete image window (XISF defaults to lossless zlib+sh compression) OR non-destructively export a " +
      "finished deliverable (.tif/.png/.jpg/.xisf) when bitDepth, iccProfile, maxEdge, or quality is specified " +
      "(clones to a temporary window, applies Resample/ICCProfileTransformation/bit-depth conversion, saves, and closes the temp without touching the working view).",
    {
      viewId: z.string().describe("Main image id to save or export"),
      filePath: z.string().describe("Absolute output path (.xisf, .fits, .tif, .png, .jpg)"),
      overwrite: z.boolean().default(false).describe("Allow overwriting existing file at filePath"),
      strict: z.boolean().default(true).describe("Strict mode for direct image.save"),
      compression: z.enum(["zlib+sh", "zstd+sh", "lz4+sh", "lz4hc+sh", "zlib", "zstd", "lz4", "lz4hc", "none"])
        .default("zlib+sh").describe("XISF compression codec"),
      formatHints: z.string().optional().describe("Raw output format hints for direct save; overrides compression"),
      bitDepth: z.enum(["8", "16", "32f"]).optional()
        .describe("Deliverable export: non-destructively convert output bit depth (8, 16, or 32f)"),
      iccProfile: z.string().min(1).optional()
        .describe("Deliverable export: target ICC profile name for ICCProfileTransformation (e.g. 'sRGB IEC61966-2.1')"),
      maxEdge: z.number().int().min(128).max(16384).optional()
        .describe("Deliverable export: non-destructively downsample longest edge to at most N pixels"),
      quality: z.number().int().min(10).max(100).optional()
        .describe("Deliverable export: JPEG quality 10..100"),
    },
    async ({ viewId, filePath, overwrite, strict, compression, formatHints, bitDepth, iccProfile, maxEdge, quality }, target) => {
      try {
        const isDeliverable = bitDepth !== undefined || iccProfile !== undefined || maxEdge !== undefined || quality !== undefined;
        const bound = target.bind ? await target.bind() : target;
        if (isDeliverable) {
          return await withArtifactWrite(filePath, async () => {
            const exported = await execPjsrJson(
              bound,
              exportDeliverableScript({
                viewId,
                outputPath: filePath,
                ...(bitDepth !== undefined ? { bitDepth } : {}),
                ...(iccProfile !== undefined ? { iccProfile } : {}),
                ...(quality !== undefined ? { quality } : {}),
                overwrite,
                compression,
                ...(maxEdge !== undefined ? { maxEdge } : {}),
              }),
              undefined,
              exportResultSchema,
            );
            const artifact = await recordArtifact(exported.outputPath, null, { kind: "image" });
            const sizeMb = "bytes" in artifact && typeof artifact.bytes === "number" ? ` (${(artifact.bytes / 1048576).toFixed(1)} MB)` : "";
            return {
              structuredContent: { data: { ...exported, artifact, exported: true } },
              content: [{
                type: "text" as const,
                text: `Exported **${exported.viewId}** -> ${exported.outputPath}${sizeMb} (${exported.width}x${exported.height}, ${exported.bitDepth ?? "auto"}-bit${exported.iccProfile ? `, ICC=${exported.iccProfile}` : ""}).`,
              }],
            };
          });
        }
        const xisf = extname(filePath).toLowerCase() === ".xisf";
        const hints = formatHints ?? (xisf ? `compression-codec ${compression}` : "");
        return await withArtifactWrite(filePath, async () => {
          const saved = imageSaveSchema.parse(await bound.request("image.save", {
            imageId: viewId, path: filePath, overwrite, strict, formatHints: hints,
          }));
          const artifact = await recordArtifact(saved.path, saved.source ?? null, { kind: "image" });
          const sizeMb = "bytes" in artifact && typeof artifact.bytes === "number" ? ` (${(artifact.bytes / 1048576).toFixed(1)} MB)` : "";
          return {
            structuredContent: { data: { ...saved, artifact } },
            content: [{ type: "text" as const, text: `Saved **${saved.imageId}** to ${saved.path}${sizeMb}${saved.formatHints ? ` [${saved.formatHints}]` : ""}.` }],
          };
        });
      } catch (error) {
        return jsonErrorContent(error);
      }
    },
  );

  registerPixInsightExclusiveImageTools(server, bifrost);
}

/** PixInsight-only window/mask/preview/metadata tools, reusable by both standalone PI and Unified Bifrost servers. */
export function registerPixInsightExclusiveImageTools(server: McpServer, bifrost: BifrostPort): void {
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
    "Close (specific closeIds or closeAllExcept), iconize, show/restore, or update GUI ScreenTransferFunction (STF) on one or more PixInsight image windows in a single non-blocking call (never opens modal close dialogs).",
    {
      closeIds: z.array(z.string().min(1)).max(64).default([]).describe("Window IDs to close"),
      closeAllExcept: z.array(z.string().min(1)).max(64).optional()
        .describe("Close every open image window EXCEPT these window IDs (non-blocking; ideal for cleaning up dozens of temporary views in one call)"),
      discardUnsavedChanges: z.boolean().default(true)
        .describe("Force-close target windows without prompting (default true). Pass false to skip windows with unsaved pixel edits (reported in skippedUnsaved) while still force-closing saved unmodified windows—never opens a blocking GUI confirmation dialog."),
      iconizeIds: z.array(z.string().min(1)).max(64).default([]).describe("Window IDs to minimize to desktop icons"),
      showIds: z.array(z.string().min(1)).max(64).default([]).describe("Window IDs to show/restore"),
      stfIds: z.array(z.string().min(1)).max(64).default([]).describe("View IDs whose live GUI STF should be updated (does not alter pixel data)"),
      stfMode: z.enum(["auto", "auto_unlinked", "reset", "explicit"]).default("auto")
        .describe("STF mode for stfIds: 'auto' (linked), 'auto_unlinked' (unlinked RGB), 'reset' (linear), or 'explicit'"),
      shadowsClipping: z.number().min(-10).max(-0.1).optional().describe("Shadow clipping sigma for auto/auto_unlinked STF (default -2.8)"),
      targetBackground: z.number().min(0.01).max(0.95).optional().describe("Target background median for auto/auto_unlinked STF (default 0.25)"),
      displayFunction: displayFunctionSchema.optional().describe("Explicit 4x5 STF matrix required when stfMode='explicit'"),
    },
    async ({ closeIds, closeAllExcept, discardUnsavedChanges, iconizeIds, showIds, stfIds, stfMode, shadowsClipping, targetBackground, displayFunction }, target) => {
      try {
        const data = await execPjsrJson(target, manageWindowsScript({
          closeIds,
          ...(closeAllExcept !== undefined ? { closeAllExcept } : {}),
          discardUnsavedChanges,
          iconizeIds,
          showIds,
          stfIds,
          stfMode,
          ...(shadowsClipping !== undefined ? { shadowsClipping } : {}),
          ...(targetBackground !== undefined ? { targetBackground } : {}),
          ...(displayFunction !== undefined ? { displayFunction } : {}),
        }), undefined, manageResultSchema);
        const parts: string[] = [];
        if (data.closed.length) parts.push(`closed: ${data.closed.join(", ")}`);
        if (data.skippedUnsaved && data.skippedUnsaved.length) parts.push(`skippedUnsaved: ${data.skippedUnsaved.join(", ")}`);
        if (data.iconized.length) parts.push(`iconized: ${data.iconized.join(", ")}`);
        if (data.shown.length) parts.push(`shown: ${data.shown.join(", ")}`);
        if (data.stfUpdated && data.stfUpdated.length) parts.push(`stf(${stfMode}): ${data.stfUpdated.join(", ")}`);
        if (data.missing.length) parts.push(`missing: ${data.missing.join(", ")}`);
        return {
          structuredContent: { data },
          content: [{ type: "text" as const, text: parts.length ? `Windows updated (${parts.join("; ")}).` : "No window changes requested." }],
        };
      } catch (error) {
        return jsonErrorContent(error);
      }
    },
  );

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
    "Read/write FITS header keywords, inspect WCS & XISF property IDs, or copy FITS keywords, WCS astrometric solution, " +
      "and RGBWorkingSpace from a source window onto a derived/PixelMath window.",
    {
      action: z.enum(["get", "set_keywords", "copy"]).describe("Metadata operation"),
      viewId: z.string().min(1).describe("Target image window or view ID"),
      sourceViewId: z.string().min(1).optional().describe("Source window ID to copy metadata from (required when action='copy')"),
      copyKeywords: z.boolean().optional().describe("For copy: copy FITS keywords (default true)"),
      copyWcs: z.boolean().optional().describe("For copy: copy astrometric WCS solution (default true)"),
      copyRgbWorkingSpace: z.boolean().optional().describe("For copy: copy RGBWorkingSpace (default true)"),
      keywords: z.array(z.object({
        name: z.string().min(1).max(64),
        value: z.string(),
        comment: z.string().optional(),
      }).strict()).max(128).optional().describe("FITS keywords to insert or update (required when action='set_keywords')"),
    },
    async ({ action, viewId, sourceViewId, copyKeywords, copyWcs, copyRgbWorkingSpace, keywords }, target) => {
      try {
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
