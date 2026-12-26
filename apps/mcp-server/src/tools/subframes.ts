import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { BifrostPort } from "@bifrost/engine/bifrost/port";
import { inspectSubframes } from "@bifrost/engine/application/subframe-inspector";
import { jsonErrorContent } from "@bifrost/engine/pjsr/exec";
import { defineTool } from "./definition.js";

export function registerSubframeTools(server: McpServer, port: BifrostPort): void {
  defineTool(
    server,
    port,
    "inspect_subframes",
    "Engine-agnostic batch subframe inspector and quality culler for FITS (.fit/.fits/.fts) and XISF (.xisf, including zlib/zlib+sh/zstd/zstd+sh) directories on disk — runs directly without needing PixInsight, Siril, or SASpro open! " +
      "Measures per-frame FWHM, eccentricity/roundness, trailing angle, star count, sky background/MAD noise (auto-handling CFA Bayer green sub-grids), groups metrics by FILTER so narrowband/broadband sessions are evaluated fairly, " +
      "flags clouds/haze/defocus/guiding-trailing/low-stars, computes SubframeSelector-style integration weights (0..1), and optionally quarantines rejected frames non-destructively (requires moveRejectedTo + applyQuarantine:true).",
    {
      directory: z.string().min(1).describe("Absolute path to folder containing light FITS/XISF subframes"),
      recursive: z.boolean().default(false).describe("Scan subdirectories recursively (default false)"),
      filePattern: z.string().min(1).optional().describe("Optional filename glob filter (e.g. '*Ha*.fits' or 'Light_*.xisf')"),
      maxFiles: z.number().int().min(1).max(2000).default(500).describe("Maximum files to scan (default 500)"),
      excludeCalibration: z.boolean().default(true).describe("Skip DARK/BIAS/FLAT/MASTER frames automatically (default true)"),
      maxStarsPerFrame: z.number().int().min(20).max(1000).default(200).describe("Max stars measured for PSF per frame (default 200)"),
      maxFwhmPx: z.number().min(1).max(30).optional().describe("Optional hard FWHM upper cap in pixels (in addition to adaptive per-filter sigma rejection)"),
      maxEccentricity: z.number().min(0.2).max(0.95).default(0.58).describe("Hard eccentricity ceiling above which a frame is flagged 'trailing' (default 0.58)"),
      minStars: z.number().int().min(1).max(500).default(10).describe("Minimum detected stars floor (default 10)"),
      minStarRatio: z.number().min(0.1).max(0.95).default(0.55).describe("Reject frames with starCount below this fraction of the per-filter session median (default 0.55)"),
      fwhmSigmaThreshold: z.number().min(1).max(10).default(3.0).describe("Adaptive per-filter MAD sigma threshold for 'high_fwhm' flagging (default 3.0)"),
      bgSigmaThreshold: z.number().min(1).max(15).default(4.0).describe("Adaptive per-filter MAD sigma threshold for 'cloud_or_haze' sky background jumps (default 4.0)"),
      moveRejectedTo: z.string().min(1).optional().describe("Optional quarantine folder for rejected frames (dry-run unless applyQuarantine:true)"),
      applyQuarantine: z.boolean().default(false).describe("Set true together with moveRejectedTo to move rejected frames non-destructively into quarantine"),
      includeAllFrames: z.boolean().default(false).describe("Include the full per-frame table in the text summary (always present in structuredContent.data.frames)"),
    },
    async ({
      directory, recursive, filePattern, maxFiles, excludeCalibration, maxStarsPerFrame,
      maxFwhmPx, maxEccentricity, minStars, minStarRatio, fwhmSigmaThreshold, bgSigmaThreshold,
      moveRejectedTo, applyQuarantine, includeAllFrames,
    }) => {
      try {
        const report = await inspectSubframes({
          directory,
          recursive,
          ...(filePattern !== undefined ? { filePattern } : {}),
          maxFiles,
          excludeCalibration,
          maxStarsPerFrame,
          ...(maxFwhmPx !== undefined ? { maxFwhmPx } : {}),
          maxEccentricity,
          minStars,
          minStarRatio,
          fwhmSigmaThreshold,
          bgSigmaThreshold,
          ...(moveRejectedTo !== undefined ? { moveRejectedTo } : {}),
          applyQuarantine,
        });

        const filterLines = report.byFilter.map((g) =>
          `- **${g.filter}**: ${g.acceptedFrames}/${g.totalFrames} accepted (${Math.round(g.acceptedExposureSec / 60)}m / ${Math.round(g.totalExposureSec / 60)}m), ` +
          `FWHM=${g.fwhmMedianPx ?? "?"}px, ecc=${g.eccentricityMedian ?? "?"}, stars=${g.starCountMedian ?? "?"}, bg=${g.backgroundMedian ?? "?"}`,
        );
        const rejLines = report.rejected.slice(0, 25).map((r) =>
          `  - \`${r.relativePath}\` [${r.filter}] — **${r.reasons.join(", ")}** (FWHM=${r.fwhmMedianPx ?? "?"}, ecc=${r.eccentricityMedian ?? "?"}, stars=${r.starCount ?? "?"}, bg=${r.backgroundMedian ?? "?"})`,
        );
        const extraRej = report.rejected.length > 25 ? `\n  ... (+${report.rejected.length - 25} more rejected in structuredContent.data.rejected)` : "";
        const qLine = report.quarantine
          ? `\nQuarantine (${report.quarantine.applied ? "APPLIED" : "DRY-RUN"}): ${report.quarantine.applied ? report.quarantine.movedCount : report.quarantine.wouldMoveCount} frame(s) -> \`${report.quarantine.targetDirectory}\``
          : "";
        const summaryText = [
          `Subframe inspection complete (${report.analyzedFrames} analyzed, ${report.acceptedFrames} accepted, ${report.rejectedFrames} rejected in ${report.elapsedMs}ms):`,
          ...filterLines,
          ...(rejLines.length > 0 ? ["Rejected frames:", ...rejLines] : ["No rejected frames."]),
        ].join("\n") + extraRej + qLine;

        const compactData = includeAllFrames
          ? report
          : {
              ...report,
              frames: report.frames.slice(0, 200),
              framesTruncated: report.frames.length > 200 ? report.frames.length - 200 : 0,
            };

        return {
          structuredContent: { data: compactData },
          content: [{ type: "text" as const, text: includeAllFrames ? JSON.stringify(report) : summaryText }],
        };
      } catch (err) {
        return jsonErrorContent(err);
      }
    },
    false,
  );
}
