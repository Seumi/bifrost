import { defineTool } from "./definition.js";
import { z } from "zod";
import { randomUUID } from "node:crypto";
import { readFile, stat, unlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { extname, join, resolve } from "node:path";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { BifrostPort } from "@bifrost/engine/bifrost/port";
import { execPjsrJson, jsonContent, jsonErrorContent } from "@bifrost/engine/pjsr/exec";
import { queryFieldObjectsScript } from "@bifrost/engine/pjsr/catalogs";

const catalogResultSchema = z.object({}).passthrough();

export function registerCatalogTools(server: McpServer, bifrost: BifrostPort): void {
  defineTool(
    server,
    bifrost,
    "query_field_objects",
    "Query PixInsight's built-in offline astronomical catalogs (40 .xesd databases via ExtendedSources: Sh2, LDN, LBN, Barnard, " +
      "vdB, OpenNGC-Outlines, Nebula-Outlines, Open-Clusters, PN-SEC, SNR-Green, RN-Magakian, Arp, Ced, PGC, BSC5, HD-HIP, WDS, " +
      "GCVS, etc., plus built-in Messier.csv & NGC-IC.csv) against a WCS-solved image. Returns exact pixel (x, y) coordinates, " +
      "angular diameters, magnitudes, and frame overlap, and can optionally render a clean annotated JPEG overlay without modifying the view. " +
      "Pass listCatalogs:true to discover all available offline catalogs.",
    {
      viewId: z.string().min(1).optional()
        .describe("WCS-solved PixInsight view ID (required unless listCatalogs:true)"),
      listCatalogs: z.boolean().default(false)
        .describe("When true, list all installed offline .xesd and CSV catalogs with object counts and size ranges"),
      catalogs: z.array(z.string().min(1)).max(42).optional()
        .describe("Catalog IDs to query (case-insensitive, e.g. ['Messier','NGC-IC','Sh2','LDN','vdB','Barnard','Open-Clusters']). Defaults to curated deep-sky set."),
      includeStars: z.boolean().default(false)
        .describe("When catalogs is omitted, also include bright stars from BSC5 (default false)"),
      maxMagnitude: z.number().min(-5).max(30).optional()
        .describe("Optional faint magnitude cutoff (e.g. 14)"),
      minDiameterArcmin: z.number().min(0).max(3600).optional()
        .describe("Optional minimum angular diameter in arcminutes"),
      maxObjects: z.number().int().min(1).max(500).default(80)
        .describe("Maximum number of objects to return (default 80, sorted by catalog priority & size)"),
      includeOutsideMarginPx: z.number().min(0).max(5000).default(0)
        .describe("Optional pixel margin outside frame edges to still count as inFrame (default 0)"),
      renderAnnotatedPath: z.string().min(1).optional()
        .describe("Optional absolute .jpg/.jpeg path to save a clean labeled annotation overlay render"),
      annotateInline: z.boolean().default(false)
        .describe("Render and return a clean labeled annotation JPEG overlay inline in the MCP response (auto-cleans temp file if renderAnnotatedPath is omitted)"),
      stf: z.enum(["auto", "auto_unlinked", "asis", "view"]).default("auto")
        .describe("Stretch mode for optional annotated overlay ('auto' auto-detects linear vs stretched)"),
      maxEdge: z.number().int().min(256).max(4096).default(2000)
        .describe("Max longest edge in pixels for optional annotated overlay (default 2000)"),
      quality: z.number().int().min(40).max(100).default(93)
        .describe("JPEG quality for optional annotated overlay (default 93)"),
    },
    async ({
      viewId, listCatalogs, catalogs, includeStars, maxMagnitude, minDiameterArcmin,
      maxObjects, includeOutsideMarginPx, renderAnnotatedPath, annotateInline, stf, maxEdge, quality,
    }, target) => {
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
        const result = await execPjsrJson(
          target,
          queryFieldObjectsScript({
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
          }),
          undefined,
          catalogResultSchema,
        );
        if (wantOverlay && outPath && (annotateInline || !keepFile)) {
          const info = await stat(outPath);
          if (info.isFile() && info.size > 0) {
            const bytes = await readFile(outPath);
            return {
              structuredContent: { data: result },
              content: [
                { type: "text" as const, text: JSON.stringify(result) },
                { type: "image" as const, data: bytes.toString("base64"), mimeType: "image/jpeg" },
              ],
            };
          }
        }
        return jsonContent(result);
      } catch (error) {
        return jsonErrorContent(error);
      } finally {
        if (outPath && !keepFile) {
          try { await unlink(outPath); } catch {}
        }
      }
    },
    true,
  );
}
