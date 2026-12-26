import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { SirilSessionManager } from "@bifrost/engine/bifrost/siril-session";
import { jsonContent, jsonErrorContent } from "@bifrost/engine/pjsr/exec";
import { defineTool } from "../tools/definition.js";

const rectSchema = z.array(z.number()).length(4);

/**
 * Siril-exclusive tools (no name collisions with PixInsight), shared cleanly by both
 * standalone `bifrost-siril` and the Unified `bifrost` MCP server.
 */
export function registerSirilExclusiveTools(
  server: McpServer,
  session: SirilSessionManager,
  options: { includeSnapshots?: boolean } = {},
): void {
  const includeSnapshots = options.includeSnapshots !== false;
  if (includeSnapshots) {
  defineTool(
    server,
    session,
    "manage_snapshots",
    "Create, list, restore, or delete lossless 32-bit FITS snapshots of Siril's active canvas without disrupting Siril's workflow, enabling instant A/B rendering, quantitative deltas, and safe rollbacks.",
    {
      action: z.enum(["list", "create", "restore", "delete"]).describe("Snapshot operation"),
      name: z.string().min(1).max(120).optional().describe("Snapshot name/ID (required for restore/delete; optional auto-name for create)"),
      note: z.string().max(600).optional().describe("Optional short note describing the processing stage when creating a snapshot"),
    },
    async ({ action, name, note }, target) => {
      const op = `snapshot.${action}`;
      const data = await target.request(op, {
        ...(name ? { name } : {}),
        ...(note ? { note } : {}),
      });
      return jsonContent({ ...(data as Record<string, unknown>), runtime: target.identity ?? null });
    },
  );
  }

  defineTool(
    server,
    session,
    "run_siril_command",
    "Execute any native Siril 1.4 command (e.g. 'subsky', 'bgextract', 'spcc', 'pcc', 'rmgreen', 'ght', 'asinh', 'mtf', 'autostretch', 'starnet', 'deconv', 'denoise', 'platesolve', 'pm', 'crop', 'calibrate', 'register', 'stack'). Automatically saves an undo state and returns Siril's diagnostic log output.",
    {
      command: z.string().min(1).describe("Siril command name or full command line (e.g. 'subsky -rbf -smooth=0.5' or 'ght')"),
      args: z.array(z.string()).optional().describe("Optional separate command argument tokens"),
      saveUndo: z.boolean().default(true).describe("Save a Siril undo checkpoint before modifying the active image"),
      undoLabel: z.string().max(68).optional().describe("Optional custom label stored in Siril's undo history"),
    },
    async ({ command, args, saveUndo, undoLabel }, target) => {
      const data = await target.request("siril.command", {
        command,
        ...(args ? { args } : {}),
        saveUndo,
        ...(undoLabel ? { undoLabel } : {}),
      });
      return jsonContent({ ...(data as Record<string, unknown>), runtime: target.identity ?? null });
    },
  );

  defineTool(
    server,
    session,
    "run_siril_pipeline",
    "Execute an ordered sequence of Siril commands atomically with optional automatic 32-bit snapshots before and after for safe rollback and A/B verification.",
    {
      steps: z.array(z.union([
        z.string().min(1),
        z.object({
          command: z.string().min(1),
          args: z.array(z.string()).optional(),
          saveUndo: z.boolean().optional(),
          undoLabel: z.string().max(68).optional(),
        }).strict(),
      ])).min(1).max(32).describe("Ordered list of Siril commands to execute"),
      snapshotBefore: z.string().min(1).max(120).optional().describe("Optional snapshot name to capture before step 1"),
      snapshotAfter: z.string().min(1).max(120).optional().describe("Optional snapshot name to capture after the final step"),
    },
    async ({ steps, snapshotBefore, snapshotAfter }, target) => {
      const data = await target.request("siril.pipeline", {
        steps: steps as never,
        ...(snapshotBefore ? { snapshotBefore } : {}),
        ...(snapshotAfter ? { snapshotAfter } : {}),
      });
      return jsonContent({ ...(data as Record<string, unknown>), runtime: target.identity ?? null });
    },
  );

  defineTool(
    server,
    session,
    "run_siril_python",
    "Execute custom Python/NumPy pixel processing inside Siril's embedded Python environment with live `siril` (SirilInterface) and `np` (NumPy) bindings. Assign a JSON-serializable value to `result` to return structured data. Remember to use `with siril.image_lock():` when writing pixels via `siril.set_image_pixeldata()`.",
    {
      code: z.string().min(1).describe("Python source code executed with `siril`, `np`, and `result` in scope"),
      saveUndo: z.boolean().default(true).describe("Save a Siril undo checkpoint before execution"),
    },
    async ({ code, saveUndo }, target) => {
      const data = await target.request("siril.python", { code, saveUndo });
      return jsonContent({ ...(data as Record<string, unknown>), runtime: target.identity ?? null });
    },
  );

  defineTool(
    server,
    session,
    "set_working_directory",
    "Query or change Siril's working directory (`cd`) and list FITS/XISF/TIFF/sequence files in it.",
    {
      directory: z.string().min(1).optional().describe("Directory to switch to; omit to inspect current working directory"),
    },
    async ({ directory }, target) => {
      const data = await target.request("siril.cd", directory ? { directory } : {});
      return jsonContent({ ...(data as Record<string, unknown>), runtime: target.identity ?? null });
    },
  );

  defineTool(
    server,
    session,
    "manage_display",
    "Get/set/clear Siril's live ROI selection rectangle and sync Siril GUI's screen transfer display mode (linear, linked autostretch, unlinked autostretch).",
    {
      action: z.enum(["get_roi", "set_roi", "clear_roi", "sync_stf"]).describe("Display or ROI operation"),
      rect: rectSchema.optional().describe("For 'set_roi': pixel rectangle [x0, y0, x1, y1]"),
      stfMode: z.enum(["auto", "auto_unlinked", "asis", "view"]).optional().describe("For 'sync_stf': display stretch mode to apply in Siril GUI"),
    },
    async ({ action, rect, stfMode }, target) => {
      if (action === "get_roi") {
        const data = await target.request("roi.get", {});
        return jsonContent({ ...(data as Record<string, unknown>), runtime: target.identity ?? null });
      }
      if (action === "clear_roi") {
        const data = await target.request("roi.set", { rect: null });
        return jsonContent({ ...(data as Record<string, unknown>), runtime: target.identity ?? null });
      }
      if (action === "set_roi") {
        if (!rect) return jsonErrorContent(new Error("rect [x0, y0, x1, y1] is required for set_roi"));
        const data = await target.request("roi.set", { rect: [...rect] });
        return jsonContent({ ...(data as Record<string, unknown>), runtime: target.identity ?? null });
      }
      const data = await target.request("display.sync_stf", { stfMode: stfMode ?? "auto" });
      return jsonContent({ ...(data as Record<string, unknown>), runtime: target.identity ?? null });
    },
  );

  defineTool(
    server,
    session,
    "inspect_sequence",
    "Inspect a loaded Siril subframe sequence (.seq) — per-frame FWHM, weighted FWHM, roundness, background level, star counts, and summary statistics for subframe culling before stacking.",
    {
      seqName: z.string().min(1).optional().describe("Optional sequence name to load via `load_seq` before inspecting"),
      channel: z.number().int().min(0).max(2).optional().describe("Channel index for registration stats (defaults to 1/Green for RGB or 0 for mono)"),
      maxFrames: z.number().int().min(1).max(500).default(200).describe("Maximum number of frames to return"),
    },
    async ({ seqName, channel, maxFrames }, target) => {
      const data = await target.request("sequence.inspect", {
        ...(seqName ? { seqName } : {}),
        ...(channel !== undefined ? { channel } : {}),
        maxFrames,
      });
      return jsonContent({ ...(data as Record<string, unknown>), runtime: target.identity ?? null });
    },
  );

  defineTool(
    server,
    session,
    "filter_sequence",
    "Include or exclude subframes in the loaded Siril sequence explicitly by 0-based index or automatically by FWHM / roundness / background thresholds before stacking.",
    {
      includeIndices: z.array(z.number().int().nonnegative()).optional().describe("0-based frame indices to mark as included"),
      excludeIndices: z.array(z.number().int().nonnegative()).optional().describe("0-based frame indices to exclude"),
      maxFwhm: z.number().positive().optional().describe("Exclude frames whose FWHM exceeds this threshold (px)"),
      minRoundness: z.number().min(0).max(1).optional().describe("Exclude frames whose star roundness is below this threshold"),
      maxBackground: z.number().nonnegative().optional().describe("Exclude frames whose sky background exceeds this threshold"),
    },
    async ({ includeIndices, excludeIndices, maxFwhm, minRoundness, maxBackground }, target) => {
      const data = await target.request("sequence.filter", {
        ...(includeIndices ? { includeIndices } : {}),
        ...(excludeIndices ? { excludeIndices } : {}),
        ...(maxFwhm !== undefined ? { maxFwhm } : {}),
        ...(minRoundness !== undefined ? { minRoundness } : {}),
        ...(maxBackground !== undefined ? { maxBackground } : {}),
      });
      return jsonContent({ ...(data as Record<string, unknown>), runtime: target.identity ?? null });
    },
  );
}

/**
 * Registers the full Siril core tool surface for standalone `bifrost-siril`.
 */
export function registerSirilCoreTools(server: McpServer, session: SirilSessionManager): void {
  defineTool(
    server,
    session,
    "list_open_images",
    "List the active image currently loaded in Siril and all 32-bit virtual snapshots. Defaults to a compact summary (pass verbose:true for full paths and runtime operations).",
    {
      verbose: z.boolean().default(false).describe("Include full file paths, working directory, sequence details, and full runtime identity (default false)"),
    },
    async ({ verbose }, target) => {
      const raw = await target.request("image.list", {}) as Record<string, unknown>;
      if (verbose) return jsonContent({ ...raw, runtime: target.identity ?? null });
      const rawImages = Array.isArray(raw.images) ? raw.images as Array<Record<string, unknown>> : [];
      const compactImages = rawImages.map((img) => {
        const g = (img.geometry ?? {}) as { width?: number; height?: number; channels?: number };
        const s = (img.sample ?? {}) as { bits?: number; floatingPoint?: boolean };
        const a = (img.astrometry ?? {}) as { hasSolution?: boolean };
        return {
          id: String(img.id ?? ""),
          size: `${g.width ?? 0}x${g.height ?? 0}`,
          geometry: g,
          channels: g.channels ?? 0,
          bits: `${s.bits ?? 32}${s.floatingPoint ? "f" : "i"}`,
          hasWcs: Boolean(a.hasSolution),
          ...(img.isSnapshot === true ? { isSnapshot: true } : {}),
          ...(img.isCurrent === true ? { isCurrent: true } : {}),
        };
      });
      const lines = compactImages.map((im) =>
        `- **${im.id}**: ${im.size}, ${im.channels}ch, ${im.bits}${im.hasWcs ? ", WCS" : ""}${im.isSnapshot ? ", snapshot" : ""}`,
      );
      return {
        structuredContent: { data: { images: compactImages, workingDirectory: raw.workingDirectory, sequenceLoaded: raw.sequenceLoaded } },
        content: [{ type: "text" as const, text: compactImages.length ? `Siril images (${compactImages.length}):\n${lines.join("\n")}` : "No image loaded in Siril." }],
      };
    },
  );

  defineTool(
    server,
    session,
    "inspect_image",
    "Inspect full metadata for the active Siril image or a saved snapshot: geometry, bit depth, per-channel statistics, WCS astrometry, FITS keywords, and FITS history.",
    {
      viewId: z.string().min(1).optional().describe("Target view or snapshot ID (omit or 'current' for the active Siril image)"),
      includeKeywords: z.boolean().default(true).describe("Include parsed FITS header keywords"),
    },
    async ({ viewId, includeKeywords }, target) => {
      const data = await target.request("image.describe", {
        ...(viewId ? { viewId } : {}),
        includeKeywords,
      });
      return jsonContent({ ...(data as Record<string, unknown>), runtime: target.identity ?? null });
    },
  );

  defineTool(
    server,
    session,
    "open_image",
    "Load an astronomical image (FITS, XISF, TIFF, DSLR RAW, PNG, JPEG, etc.) into Siril's active canvas.",
    {
      filePath: z.string().min(1).describe("Absolute or relative filesystem path to the image"),
      setWorkingDir: z.boolean().default(false).describe("Also change Siril's working directory to the image's parent folder"),
    },
    async ({ filePath, setWorkingDir }, target) => {
      const data = await target.request("image.open", { filePath, setWorkingDir });
      return jsonContent({ ...(data as Record<string, unknown>), runtime: target.identity ?? null });
    },
  );

  defineTool(
    server,
    session,
    "save_image",
    "Save the active Siril image to FITS (.fit/.fits), TIFF (.tif/.tiff), PNG (.png), or JPEG (.jpg).",
    {
      filePath: z.string().min(1).describe("Destination path including extension"),
      bits: z.number().int().optional().describe("For TIFF output: 8, 16 (default), or 32"),
      quality: z.number().int().min(1).max(100).optional().describe("For JPEG output: 1..100 (default 95)"),
    },
    async ({ filePath, bits, quality }, target) => {
      const data = await target.request("image.save", {
        filePath,
        ...(bits !== undefined ? { bits } : {}),
        ...(quality !== undefined ? { quality } : {}),
      });
      return jsonContent({ ...(data as Record<string, unknown>), runtime: target.identity ?? null });
    },
  );

  registerSirilExclusiveTools(server, session);

  defineTool(
    server,
    session,
    "get_history",
    "Inspect FITS processing history and undo/redo availability for the active Siril image.",
    {
      viewId: z.string().min(1).optional().describe("Optional view ID label"),
    },
    async ({ viewId }, target) => {
      const data = await target.request("history.get", viewId ? { viewId } : {});
      return jsonContent({ ...(data as Record<string, unknown>), runtime: target.identity ?? null });
    },
  );

  defineTool(
    server,
    session,
    "seek_history",
    "Undo or redo Siril processing steps by relative delta (e.g. delta=-1 for Undo, delta=+1 for Redo) or target position, or save a named undo state.",
    {
      viewId: z.string().min(1).optional().describe("Optional view ID label"),
      delta: z.number().int().min(-50).max(50).optional().describe("Relative steps: negative to undo, positive to redo"),
      position: z.number().int().nonnegative().optional().describe("Target history index"),
      saveUndoLabel: z.string().min(1).max(68).optional().describe("Instead of seeking, save a named Siril undo checkpoint"),
    },
    async ({ delta, position, saveUndoLabel }, target) => {
      if (saveUndoLabel) {
        const data = await target.request("history.save_undo", { label: saveUndoLabel });
        return jsonContent({ ...(data as Record<string, unknown>), runtime: target.identity ?? null });
      }
      const data = await target.request("history.seek", {
        ...(delta !== undefined ? { delta } : {}),
        ...(position !== undefined ? { position } : {}),
      });
      return jsonContent({ ...(data as Record<string, unknown>), runtime: target.identity ?? null });
    },
  );

  defineTool(
    server,
    session,
    "list_instances",
    "Discover Live Siril GUI bridges and headless siril-cli workers, or explicitly start/stop the managed headless worker or pin a specific instance slot.",
    {
      action: z.enum(["list", "spawn_cli", "stop_cli", "select", "auto"]).default("list")
        .describe("'list' status, 'spawn_cli' start headless siril-cli worker, 'stop_cli' stop managed worker, 'select' pin instanceId, 'auto' prefer live GUI"),
      selectInstanceId: z.number().int().positive().optional().describe("For action='select': target Siril instance slot"),
    },
    async ({ action, selectInstanceId }) => {
      if (action === "spawn_cli") {
        const slot = await session.ensureHeadlessCli();
        const st = await session.status();
        return jsonContent({ spawnedSlot: slot, ...st });
      }
      if (action === "stop_cli") {
        const stopped = await session.stopHeadlessCli();
        const st = await session.status();
        return jsonContent({ stopped, ...st });
      }
      if (action === "select") {
        if (!selectInstanceId) return jsonErrorContent(new Error("selectInstanceId is required for action='select'"));
        session.selectInstance(selectInstanceId);
      } else if (action === "auto") {
        session.selectInstance(null);
      }
      const st = await session.status();
      return jsonContent(st);
    },
    false,
  );
}
