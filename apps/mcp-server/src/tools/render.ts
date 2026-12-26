import { defineTool } from "./definition.js";
import { STUDIO_TOOL_META } from "./studio.js";
import { z } from "zod";
import { randomUUID } from "node:crypto";
import { readFile, stat, unlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { extname, join } from "node:path";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { BifrostPort } from "@bifrost/engine/bifrost/port";
import { generateCriticPack } from "@bifrost/engine/application/critic-pack";
import { execPjsrJson, jsonContent, jsonErrorContent } from "@bifrost/engine/pjsr/exec";
import { renderResultSchema } from "@bifrost/engine/pjsr/results";
import { renderScript } from "@bifrost/engine/pjsr/render";
import { renderCompareScript } from "@bifrost/engine/pjsr/advanced";
import { recordArtifact, withArtifactWrite } from "@bifrost/engine/application/artifacts";

// Keep the previous module export for direct callers during the migration.
export { generateCriticPack } from "@bifrost/engine/application/critic-pack";

// Use z.array(...).length(4) instead of z.tuple(...) to avoid exporting JSON Schema prefixItems/array items,
// which causes MCP clients such as Gemini/Antigravity to drop tool parameters as null.
const rectArraySchema = z.array(z.number()).length(4);
const displayFunctionSchema = z.array(z.array(z.number()).length(5)).length(4);

const compareResultSchema = z.object({
  viewIds: z.array(z.string()),
  path: z.string(),
  width: z.number(),
  height: z.number(),
  tileWidth: z.number(),
  tileHeight: z.number(),
  columns: z.number(),
  rows: z.number(),
  stfMode: z.string(),
  rect: z.array(z.number()).nullable(),
}).passthrough();

function toRectTuple(rect: number[] | undefined): [number, number, number, number] | undefined {
  if (!rect) return undefined;
  return [rect[0]!, rect[1]!, rect[2]!, rect[3]!];
}

/**
 * Rendering for QA: the render is the judge; metrics corroborate.
 * render_view supports both single-view inspection (viewId) and multi-view
 * native PixInsight side-by-side comparison plates (viewIds, 2-4 views).
 */
export function registerRenderTools(server: McpServer, bifrost: BifrostPort, options: { criticPack?: boolean; studio?: boolean } = {}): void {

  const INLINE_JPEG_QUALITY = 95;
  const FILE_JPEG_QUALITY = 100;
  const INLINE_MAX_BYTES = 20 * 1024 * 1024;
  const RENDER_EXTENSIONS = new Set([".jpg", ".jpeg"]);

  defineTool(server, bifrost,
    "render_view",
    "Render one open view (viewId) or a labeled 2-4 view side-by-side comparison plate (viewIds) to JPEG (JPEG ONLY). " +
      "stf: 'auto' (linked linear autostretch), 'auto_unlinked' (per-channel linear autostretch for narrowband/SHO), " +
      "'asis' (post-stretch), 'view' (GUI STF). Supports shared rect crop [x0,y0,x1,y1], shared displayFunction 4x5 matrix, " +
      "maxEdge / maxTileEdge scaling, and inline:true (returns MCP JPEG block in one step and auto-cleans temp file).",
    {
      viewId: z.string().min(1).optional()
        .describe("Single view ID to render (mutually exclusive with viewIds)"),
      viewIds: z.array(z.string().min(1)).min(2).max(4).optional()
        .describe("2 to 4 open view IDs OR absolute paths to local reference images (.jpg/.png/.tif — rendered as-is without double-stretching) as a labeled side-by-side comparison plate (mutually exclusive with viewId)"),
      labels: z.array(z.string().min(1)).max(4).optional()
        .describe("For viewIds comparison: optional custom titles per tile (defaults to viewIds)"),
      columns: z.number().int().min(1).max(4).optional()
        .describe("For viewIds comparison: grid columns (default min(viewIds.length, 2))"),
      outputPath: z.string().optional()
        .describe("Absolute output path ending in .jpg or .jpeg (JPEG-only). Omit with inline:true (or with viewIds) to use an auto-cleaned temp .jpg"),
      stf: z.enum(["auto", "auto_unlinked", "asis", "view"]).optional()
        .describe("Stretch mode (defaults to 'auto' for single viewId, 'asis' for viewIds comparison)"),
      displayFunction: displayFunctionSchema.optional()
        .describe("Explicit 4x5 STF matrix [[m,c0,c1,r0,r1], ...]; overrides stf. Reuse the same matrix for apples-to-apples comparisons."),
      rect: rectArraySchema.optional()
        .describe("Source crop [x0,y0,x1,y1] in image pixels"),
      downsample: z.number().int().min(1).max(16).optional()
        .describe("For single viewId: integer downsample factor"),
      maxEdge: z.number().int().min(128).max(8192).optional()
        .describe("Auto-scale longest edge (or per-tile edge for viewIds, default 900 in compare mode) to at most N pixels"),
      quality: z.number().int().min(10).max(100).optional()
        .describe(`JPEG quality. Inline defaults to ${INLINE_JPEG_QUALITY} (93 for compare); files default to ${FILE_JPEG_QUALITY}`),
      inline: z.boolean().optional()
        .describe("PREFERRED: return the render as an MCP JPEG image block in one step (defaults to true for viewIds when outputPath is omitted)"),
    },
    async ({ viewId, viewIds, labels, columns, outputPath, stf, rect, downsample, maxEdge, quality, inline, displayFunction }, bifrost) => {
      try {
        if ((viewId && viewIds) || (!viewId && !viewIds)) {
          throw new Error("Provide either viewId (single render) or viewIds (2-4 views comparison), not both or neither.");
        }

        // Multi-view native side-by-side comparison mode
        if (viewIds) {
          const useInline = inline ?? (outputPath === undefined);
          const isTemp = outputPath === undefined;
          const target = outputPath ?? join(tmpdir(), `pixinsight-compare-${randomUUID()}.jpg`);
          const extension = extname(target).toLowerCase();
          if (!RENDER_EXTENSIONS.has(extension)) {
            throw new Error(`Unsupported render extension '${extension || "(none)"}': render_view is JPEG-only.`);
          }
          const effectiveStf = stf ?? "asis";
          const effectiveQuality = quality ?? (useInline ? 93 : FILE_JPEG_QUALITY);
          const effectiveTileEdge = Math.min(2048, maxEdge ?? 900);
          const bound = bifrost.bind ? await bifrost.bind() : bifrost;
          return await withArtifactWrite(target, async () => {
            let keepFile = !isTemp;
            try {
              const result = await execPjsrJson(
                bound,
                renderCompareScript({
                  viewIds,
                  outputPath: target,
                  ...(labels !== undefined ? { labels } : {}),
                  stf: effectiveStf,
                  ...(rect !== undefined ? { rect: toRectTuple(rect)! } : {}),
                  maxTileEdge: effectiveTileEdge,
                  ...(columns !== undefined ? { columns } : {}),
                  quality: effectiveQuality,
                  ...(displayFunction !== undefined ? { displayFunction } : {}),
                }),
                undefined,
                compareResultSchema,
              );
              if (!useInline) return jsonContent(result);
              const info = await stat(target);
              if (!info.isFile() || info.size === 0) throw new Error(`Comparison render did not produce a file: ${target}`);
              if (info.size > INLINE_MAX_BYTES) {
                keepFile = true;
                return {
                  content: [{
                    type: "text" as const,
                    text: `Comparison image is ${(info.size / 1048576).toFixed(1)} MB, over the ${INLINE_MAX_BYTES / 1048576} MB inline limit. Saved at ${target}. Re-run with a smaller maxEdge.`,
                  }],
                  isError: true,
                };
              }
              const bytes = await readFile(target);
              const mimeType = "image/jpeg";
              return {
                structuredContent: { data: { ...result, bytes: info.size, mimeType, quality: effectiveQuality } },
                content: [
                  { type: "text" as const, text: JSON.stringify({ ...result, bytes: info.size, mimeType, quality: effectiveQuality }) },
                  { type: "image" as const, data: bytes.toString("base64"), mimeType },
                ],
              };
            } finally {
              if (!keepFile) {
                try { await unlink(target); } catch {}
              }
            }
          });
        }

        // Single-view render mode (preserves 100% backward-compatible behavior)
        const singleId = viewId!;
        const effectiveStf = stf ?? "auto";
        const isTemp = outputPath === undefined;
        const target = outputPath ?? (inline ? join(tmpdir(), `pixinsight-render-${randomUUID()}.jpg`) : undefined);
        if (!target) throw new Error("outputPath is required unless inline:true");
        const extension = extname(target).toLowerCase();
        if (!RENDER_EXTENSIONS.has(extension))
          throw new Error(
            `Unsupported render extension '${extension || "(none)"}': render_view is JPEG-only. ` +
              `Use a .jpg/.jpeg path, omit outputPath (temp .jpg), or use inline:true.`
          );
        const effectiveQuality = quality ?? (inline ? INLINE_JPEG_QUALITY : FILE_JPEG_QUALITY);
        const bound = bifrost.bind ? await bifrost.bind() : bifrost;
        return await withArtifactWrite(target, async () => {
          let keepFile = !isTemp;
          try {
            const useNativeRender = Boolean(bound.identity?.operations?.includes("native.image.render"));
            let result: z.infer<typeof renderResultSchema>;
            if (useNativeRender) {
              const nativeArgs: Record<string, unknown> = {
                viewId: singleId,
                outputPath: target,
                stf: effectiveStf,
                quality: effectiveQuality,
              };
              if (rect !== undefined) nativeArgs.rect = [...rect];
              if (downsample !== undefined) nativeArgs.downsample = downsample;
              if (maxEdge !== undefined) nativeArgs.maxEdge = maxEdge;
              if (displayFunction !== undefined) nativeArgs.displayFunction = displayFunction;
              const raw = await bound.request("native.image.render", nativeArgs as never);
              result = renderResultSchema.parse(raw);
            } else {
              result = await execPjsrJson(
                bound, renderScript(singleId, target, effectiveStf, toRectTuple(rect), downsample, effectiveQuality, displayFunction, maxEdge),
                undefined, renderResultSchema
              );
            }
            const artifact = await recordArtifact(
              target,
              { runtime: bound.identity ?? null, view: result.source ?? { viewId: result.viewId ?? singleId } },
              { kind: "render", persist: !isTemp },
            );
            if (!inline) {
              return jsonContent({
                ...result,
                artifact,
                note: "This is a file path only — the render is NOT visible to the model until you read it, " +
                  `and reading a full-size image back is a separate, costly step. Prefer re-running with ` +
                  `inline:true (one step, quality ${effectiveQuality}).`,
              });
            }
            const info = await stat(target);
            if (!info.isFile() || info.size === 0) throw new Error(`Render did not produce a usable file: ${target}`);
            if (info.size > INLINE_MAX_BYTES) {
              keepFile = true;
              return {
                content: [{
                  type: "text" as const,
                  text: `Rendered image is ${(info.size / 1048576).toFixed(1)} MB, over the ${INLINE_MAX_BYTES / 1048576} MB inline limit. ` +
                    `The file is still at ${target}. Re-run with maxEdge, a downsample factor, a rect crop, or outputPath and read it from disk.`,
                }],
                isError: true,
              };
            }
            const bytes = await readFile(target);
            const mimeType = "image/jpeg";
            const compactMeta = {
              viewId: result.viewId ?? singleId,
              path: target,
              width: result.width,
              height: result.height,
              stfMode: result.stfMode,
              bytes: info.size,
              mimeType,
              quality: effectiveQuality,
              warnings: result.warnings,
            };
            return {
              structuredContent: { data: { ...result, artifact, bytes: info.size, mimeType, quality: effectiveQuality } },
              content: [
                { type: "text" as const, text: JSON.stringify(compactMeta) },
                { type: "image" as const, data: bytes.toString("base64"), mimeType },
              ],
            };
          } finally {
            if (!keepFile) {
              try { await unlink(target); } catch {}
            }
          }
        });
      } catch (err) {
        return jsonErrorContent(err);
      }
    },
    true,
    options.studio ? { title: "Render PixInsight View", _meta: STUDIO_TOOL_META } : { title: "Render PixInsight View" },
  );

  if (!options.criticPack) return;
  defineTool(server, bifrost,
    "render_critic_pack",
    "Generate the standard critic pack for a view into outputDir (JPEG-only): full.jpg (downsampled), " +
      "corner-{tl,tr,bl,br}.jpg + core.jpg (1:1), stars.jpg (1:1 at the brightest star), and " +
      "metrics.json (noise, gradient, neutrality, star metrics + render manifest). " +
      "phase:'linear' renders with autostretch; 'poststretch'/'final' render as-is. " +
      "Feed the pack directory to a blind reviewer (no transcript).",
    {
      viewId: z.string().describe("View ID to pack"),
      outputDir: z.string().describe("Absolute directory for the pack (created if missing)"),
      phase: z.enum(["linear", "poststretch", "final"])
        .describe("Processing phase, controls stretch mode and which neutrality metric applies"),
      signalChannel: z.enum(["R", "G", "B"]).default("R").describe("Signal channel for poststretch neutrality"),
      faintRect: rectArraySchema.optional()
        .describe("Optional 1:1 crop [x0,y0,x1,y1] of a known faint-signal region → faint.jpg"),
      starsRect: rectArraySchema.optional()
        .describe("Override the stars.jpg crop [x0,y0,x1,y1] (default: auto at the brightest star). " +
          "REQUIRED for pairwise packs: both packs must crop the same region"),
    },
    async ({ viewId, outputDir, phase, faintRect, starsRect, signalChannel }, bifrost) => {
      try {
        const pack = await generateCriticPack(
          bifrost, viewId, outputDir, phase, toRectTuple(faintRect), toRectTuple(starsRect), signalChannel
        );
        return jsonContent({
          ...pack,
          note: "Pack files exist on disk only — nothing is visible to the model yet. " +
            "Read full.jpg, corner-*.jpg, core.jpg and stars.jpg to actually review the image, then corroborate with metrics.json.",
        });
      } catch (err) {
        return jsonErrorContent(err);
      }
    }
  );
}
