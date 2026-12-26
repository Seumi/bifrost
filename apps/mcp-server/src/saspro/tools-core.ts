import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { SasproSessionManager } from "@bifrost/engine/bifrost/saspro-session";
import { jsonContent, jsonErrorContent } from "@bifrost/engine/pjsr/exec";
import { defineTool } from "../tools/definition.js";

/**
 * SASpro-exclusive tools (zero name collisions with PixInsight or Siril), shared by
 * standalone `bifrost-saspro` and the Unified 3-engine `bifrost` MCP server.
 */
export function registerSasproExclusiveTools(server: McpServer, session: SasproSessionManager): void {
  defineTool(
    server,
    session,
    "get_saspro_tools",
    "Dynamically inspect Seti Astro Suite Pro 2.x's live tool catalog across COMMAND_REGISTRY (e.g. 'abe', 'background_neutral', 'cosmic_clarity', 'graxpert', 'sfcc', 'ghs', 'stat_stretch', 'star_stretch', 'remove_stars', 'plate_solve', 'nbextract', 'wavescale_hdr', 'aberration_ai', 'syqon_prism') and tool_registry.TOOLS ('clahe', 'levels', 'pedestal', 'rgb_align', 'satchroma', 'texture_clarity'). Pass `toolId` to inspect exact parameter keys, types, defaults, and min/max bounds.",
    {
      toolId: z.string().min(1).optional().describe("Inspect a single tool's full parameter schema and defaults"),
      query: z.string().min(1).optional().describe("Substring filter across tool IDs, names, aliases, and summaries"),
      group: z.string().min(1).optional().describe("Optional group filter"),
      includeParams: z.boolean().default(false).describe("Include parameter schemas for every listed tool"),
    },
    async ({ toolId, query, group, includeParams }, target) => {
      const data = await target.request("saspro.tools.list", {
        ...(toolId ? { toolId } : {}),
        ...(query ? { query } : {}),
        ...(group ? { group } : {}),
        includeParams,
      });
      return jsonContent({ ...(data as Record<string, unknown>), runtime: target.identity ?? null });
    },
  );

  defineTool(
    server,
    session,
    "run_saspro_tool",
    "Execute any Seti Astro Suite Pro 2.x command or tool core (discovered via `get_saspro_tools`) with a JSON preset dictionary on an explicit open view (modal-safe on SASpro's Qt GUI thread). Automatically reports undo depth changes and any newly created documents (such as starless + stars or extracted channels).",
    {
      toolId: z.string().min(1).describe("SASpro tool or command ID (e.g. 'abe', 'background_neutral', 'stat_stretch', 'cosmic_clarity', 'clahe', 'satchroma')"),
      preset: z.record(z.unknown()).default({}).describe("Tool parameter dictionary (inspect keys with `get_saspro_tools(toolId=...)`)"),
      viewId: z.string().min(1).optional().describe("Target open SASpro document ID/name/UID (defaults to active document)"),
      onBase: z.boolean().default(true).describe("Execute on the base document image rather than an active preview ROI"),
      openUi: z.boolean().default(false).describe("Open interactive dialog instead of headless preset execution (default false)"),
    },
    async ({ toolId, preset, viewId, onBase, openUi }, target) => {
      const data = await target.request("saspro.tool.run", {
        toolId,
        preset: preset as never,
        ...(viewId ? { viewId } : {}),
        onBase,
        openUi,
      });
      return jsonContent({ ...(data as Record<string, unknown>), runtime: target.identity ?? null });
    },
  );

  defineTool(
    server,
    session,
    "run_saspro_pipeline",
    "Execute an ordered sequence of Seti Astro Suite Pro tools atomically with optional automatic 32-bit snapshots before and after for safe rollback and visual A/B verification.",
    {
      steps: z.array(z.union([
        z.string().min(1),
        z.object({
          toolId: z.string().min(1),
          preset: z.record(z.unknown()).optional(),
          viewId: z.string().min(1).optional(),
          onBase: z.boolean().optional(),
        }).strict(),
      ])).min(1).max(32).describe("Ordered list of SASpro tool steps to execute"),
      viewId: z.string().min(1).optional().describe("Default target SASpro view ID for steps that omit viewId"),
      snapshotBefore: z.string().min(1).max(120).optional().describe("Optional 32-bit snapshot name captured before step 1"),
      snapshotAfter: z.string().min(1).max(120).optional().describe("Optional 32-bit snapshot name captured after the final step"),
    },
    async ({ steps, viewId, snapshotBefore, snapshotAfter }, target) => {
      const data = await target.request("saspro.pipeline", {
        steps: steps as never,
        ...(viewId ? { viewId } : {}),
        ...(snapshotBefore ? { snapshotBefore } : {}),
        ...(snapshotAfter ? { snapshotAfter } : {}),
      });
      return jsonContent({ ...(data as Record<string, unknown>), runtime: target.identity ?? null });
    },
  );

  defineTool(
    server,
    session,
    "run_saspro_python",
    "Execute custom Python 3.12 + NumPy/SciPy/Astropy/OpenCV pixel processing inside Seti Astro Suite Pro's live runtime. Scope includes `ctx`, `dm` (doc_manager), `doc` (resolved ImageDocument), `img` (float32 HWC copy), `np`, `set_image(arr, step_name)`, `open_new_document(arr, name, metadata)`, and `result` (assign JSON-serializable output).",
    {
      code: z.string().min(1).describe("Python source code executed inside SASpro"),
      viewId: z.string().min(1).optional().describe("Target document bound to `doc` and `img` (defaults to active document)"),
    },
    async ({ code, viewId }, target) => {
      const data = await target.request("saspro.python", {
        code,
        ...(viewId ? { viewId } : {}),
      });
      return jsonContent({ ...(data as Record<string, unknown>), runtime: target.identity ?? null });
    },
  );

  defineTool(
    server,
    session,
    "run_saspro_cli",
    "Run Seti Astro Suite Pro's headless CLI directly (`process`, `cc`, `solve`, `quickstack`, `stack`, `report`) — works even when the SASpro GUI is closed. Example args: `['process', 'list']`, `['process', 'abe', '-i', 'in.fits', '-o', 'out.fits']`, `['cc', 'denoise', '-i', 'in.xisf', '-o', 'out.xisf']`.",
    {
      args: z.array(z.string().min(1)).min(1).max(64).describe("CLI arguments passed to SetiAstroSuitePro (first arg must be one of process, cc, solve, quickstack, stack, report, --version, --help)"),
      timeoutMs: z.number().int().min(1000).max(900_000).optional().describe("Optional timeout in milliseconds (default 180000)"),
    },
    async ({ args, timeoutMs }) => {
      try {
        const res = await session.runCli(args, timeoutMs);
        const content = jsonContent(res as unknown as Record<string, unknown>);
        return res.ok ? content : { ...content, isError: true };
      } catch (err) {
        return jsonErrorContent(err);
      }
    },
    false,
  );
}

/**
 * Full core tool surface for standalone `bifrost-saspro`.
 */
export function registerSasproCoreTools(server: McpServer, session: SasproSessionManager): void {
  defineTool(
    server,
    session,
    "list_open_images",
    "List open ImageDocuments in Seti Astro Suite Pro plus saved 32-bit snapshots. Defaults to a compact summary (pass verbose:true for full metadata and runtime details).",
    {
      verbose: z.boolean().default(false).describe("Include full file paths, UIDs, undo state, and full runtime identity (default false)"),
    },
    async ({ verbose }, target) => {
      const raw = await target.request("image.list", {}) as Record<string, unknown>;
      if (verbose) return jsonContent({ ...raw, runtime: target.identity ?? null });
      const rawImages = Array.isArray(raw.images) ? raw.images as Array<Record<string, unknown>> : [];
      const compactImages = rawImages.map((img) => {
        const g = (img.geometry ?? {}) as { width?: number; height?: number; channels?: number };
        const a = (img.astrometry ?? {}) as { hasSolution?: boolean };
        return {
          id: String(img.id ?? ""),
          size: `${g.width ?? 0}x${g.height ?? 0}`,
          geometry: g,
          channels: g.channels ?? 0,
          bits: "32f",
          hasWcs: Boolean(a.hasSolution),
          ...(img.isCurrent === true ? { isCurrent: true } : {}),
          ...(img.isSnapshot === true ? { isSnapshot: true } : {}),
          ...(img.hasMask === true ? { hasMask: true } : {}),
        };
      });
      const lines = compactImages.map((im) =>
        `- **${im.id}**: ${im.size}, ${im.channels}ch, 32f${im.hasWcs ? ", WCS" : ""}${im.hasMask ? ", masked" : ""}${im.isSnapshot ? ", snapshot" : ""}`,
      );
      return {
        structuredContent: { data: { images: compactImages, activeViewId: raw.activeViewId ?? null } },
        content: [{ type: "text" as const, text: compactImages.length ? `SASpro documents (${compactImages.length}):\n${lines.join("\n")}` : "No documents open in SASpro." }],
      };
    },
  );

  defineTool(
    server,
    session,
    "inspect_image",
    "Inspect full metadata for an open Seti Astro Suite Pro document or snapshot: geometry, 32-bit per-channel statistics, astropy WCS astrometry, mask & undo state, and FITS keywords.",
    {
      viewId: z.string().min(1).optional().describe("Target view ID, display name, UID, or snapshot ID (omit for active document)"),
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
    "Open an astronomical image file (XISF, FITS, TIFF, DSLR RAW, PNG, JPEG) into Seti Astro Suite Pro. Multi-HDU / XISF files (e.g. WBPP master + crop mask) return all newly opened documents.",
    {
      filePath: z.string().min(1).describe("Absolute or relative path to the image file"),
    },
    async ({ filePath }, target) => {
      const data = await target.request("image.open", { filePath });
      return jsonContent({ ...(data as Record<string, unknown>), runtime: target.identity ?? null });
    },
  );

  defineTool(
    server,
    session,
    "save_image",
    "Save an open Seti Astro Suite Pro document (or batch-export multiple deliverables via `deliverables`) to XISF, FITS, TIFF, PNG, or JPEG with optional `maxEdge` downscaling.",
    {
      viewId: z.string().min(1).optional().describe("Source document ID/name/UID (defaults to active document)"),
      filePath: z.string().min(1).optional().describe("Destination path including extension (omit when using `deliverables`)"),
      deliverables: z.array(z.object({
        filePath: z.string().min(1),
        bitDepth: z.enum(["8", "16", "32f"]).optional(),
        maxEdge: z.number().int().min(128).max(16384).optional(),
        quality: z.number().int().min(1).max(100).optional(),
      }).strict()).min(1).max(8).optional().describe("Batch export multiple formats/resolutions from one document in a single call"),
      bitDepth: z.enum(["8", "16", "32f"]).optional().describe("Optional output bit depth override ('8', '16', or '32f')"),
      maxEdge: z.number().int().min(128).max(16384).optional().describe("Optional max longest edge in pixels for social/web exports"),
      quality: z.number().int().min(1).max(100).optional().describe("For JPEG output: 1..100"),
      overwrite: z.boolean().default(true).describe("Allow overwriting an existing output file"),
    },
    async ({ viewId, filePath, deliverables, bitDepth, maxEdge, quality, overwrite }, target) => {
      if (deliverables && deliverables.length > 0) {
        const results = [];
        for (const item of deliverables) {
          const data = await target.request("image.save", {
            ...(viewId ? { viewId } : {}),
            filePath: item.filePath,
            ...(item.bitDepth !== undefined ? { bitDepth: item.bitDepth } : {}),
            ...(item.maxEdge !== undefined ? { maxEdge: item.maxEdge } : {}),
            ...(item.quality !== undefined ? { quality: item.quality } : {}),
            overwrite,
          });
          results.push(data);
        }
        return jsonContent({ deliverables: results, count: results.length, runtime: target.identity ?? null });
      }
      if (!filePath) return jsonErrorContent(new Error("filePath or deliverables is required for save_image"));
      const data = await target.request("image.save", {
        ...(viewId ? { viewId } : {}),
        filePath,
        ...(bitDepth !== undefined ? { bitDepth } : {}),
        ...(maxEdge !== undefined ? { maxEdge } : {}),
        ...(quality !== undefined ? { quality } : {}),
        overwrite,
      });
      return jsonContent({ ...(data as Record<string, unknown>), runtime: target.identity ?? null });
    },
  );

  defineTool(
    server,
    session,
    "clone_image",
    "Duplicate an open Seti Astro Suite Pro document into a new document window preserving 32-bit float pixels, FITS keywords, and WCS.",
    {
      viewId: z.string().min(1).optional().describe("Source document ID/name/UID (defaults to active document)"),
      newId: z.string().min(1).describe("Name for the duplicated document"),
      overwrite: z.boolean().default(false).describe("Force-close any existing document with the same name first"),
    },
    async ({ viewId, newId, overwrite }, target) => {
      const data = await target.request("image.clone", {
        ...(viewId ? { viewId } : {}),
        newId,
        overwrite,
      });
      return jsonContent({ ...(data as Record<string, unknown>), runtime: target.identity ?? null });
    },
  );

  defineTool(
    server,
    session,
    "manage_windows",
    "Close (specific closeIds, closeMatching glob wildcards with keepIds whitelist, or closeAllExcept, non-blocking without Qt save prompts), activate, rename, or update live GUI autostretch (STF) on Seti Astro Suite Pro document windows.",
    {
      closeIds: z.array(z.string().min(1)).max(64).default([]).describe("Document IDs/names/UIDs to close"),
      closeAllExcept: z.array(z.string().min(1)).max(64).optional().describe("Close every open document EXCEPT these IDs"),
      closeMatching: z.array(z.string().min(1)).max(32).optional().describe("Close open documents matching glob patterns (e.g. ['tmp_*', '*_clone']), respecting keepIds"),
      keepIds: z.array(z.string().min(1)).max(64).optional().describe("Whitelist of document IDs/names never closed by closeMatching"),
      activateId: z.string().min(1).optional().describe("Bring this document window to focus as active document"),
      rename: z.object({
        viewId: z.string().min(1),
        newName: z.string().min(1),
      }).strict().optional().describe("Rename an open document"),
      stfIds: z.array(z.string().min(1)).max(64).default([]).describe("Document IDs whose live GUI autostretch should be updated"),
      stfMode: z.enum(["auto", "auto_unlinked", "reset", "asis"]).default("auto").describe("Display autostretch mode for stfIds"),
      targetBackground: z.number().min(0.01).max(0.95).optional().describe("Optional autostretch target background median"),
      shadowsClipping: z.number().min(-10).max(10).optional().describe("Optional autostretch sigma"),
    },
    async ({ closeIds, closeAllExcept, closeMatching, keepIds, activateId, rename, stfIds, stfMode, targetBackground, shadowsClipping }, target) => {
      const data = await target.request("image.manage", {
        closeIds,
        ...(closeAllExcept !== undefined ? { closeAllExcept } : {}),
        ...(closeMatching !== undefined ? { closeMatching } : {}),
        ...(keepIds !== undefined ? { keepIds } : {}),
        ...(activateId ? { activateId } : {}),
        ...(rename ? { rename } : {}),
        stfIds,
        stfMode,
        ...(targetBackground !== undefined ? { targetBackground } : {}),
        ...(shadowsClipping !== undefined ? { shadowsClipping } : {}),
      });
      return jsonContent({ ...(data as Record<string, unknown>), runtime: target.identity ?? null });
    },
  );

  defineTool(
    server,
    session,
    "set_mask",
    "Attach a mask from another open Seti Astro Suite Pro view/snapshot, invert the active mask, or remove the active mask on a target document.",
    {
      viewId: z.string().min(1).optional().describe("Target document ID/name/UID (defaults to active document)"),
      maskViewId: z.string().min(1).optional().describe("Source document or snapshot ID used as mask luminance"),
      remove: z.boolean().default(false).describe("Remove the active mask from the target document"),
      inverted: z.boolean().default(false).describe("Invert the attached or active mask"),
    },
    async ({ viewId, maskViewId, remove, inverted }, target) => {
      const data = await target.request("mask.set", {
        ...(viewId ? { viewId } : {}),
        ...(maskViewId ? { maskViewId } : {}),
        remove,
        inverted,
      });
      return jsonContent({ ...(data as Record<string, unknown>), runtime: target.identity ?? null });
    },
  );

  defineTool(
    server,
    session,
    "manage_snapshots",
    "Create, list, restore, or delete lossless 32-bit float snapshots of any Seti Astro Suite Pro document for instant side-by-side comparison, quantitative deltas, and safe rollbacks.",
    {
      action: z.enum(["list", "create", "restore", "delete"]).describe("Snapshot operation"),
      name: z.string().min(1).max(120).optional().describe("Snapshot name/ID (required for restore/delete; optional auto-name for create)"),
      viewId: z.string().min(1).optional().describe("Target document ID for create/restore (defaults to active document)"),
      openAsNew: z.boolean().default(false).describe("For restore: open snapshot as a new document window instead of overwriting in place"),
      note: z.string().max(600).optional().describe("Optional note describing the processing stage when creating a snapshot"),
    },
    async ({ action, name, viewId, openAsNew, note }, target) => {
      const data = await target.request(`snapshot.${action}`, {
        ...(name ? { name } : {}),
        ...(viewId ? { viewId } : {}),
        ...(openAsNew ? { openAsNew } : {}),
        ...(note ? { note } : {}),
      });
      return jsonContent({ ...(data as Record<string, unknown>), runtime: target.identity ?? null });
    },
  );

  registerSasproExclusiveTools(server, session);

  defineTool(
    server,
    session,
    "get_history",
    "Inspect live undo/redo stack entries and availability for a Seti Astro Suite Pro document.",
    {
      viewId: z.string().min(1).optional().describe("Target document ID/name/UID (defaults to active document)"),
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
    "Undo or redo Seti Astro Suite Pro processing steps on a document by relative delta (e.g. delta=-1 for Undo, delta=+1 for Redo) or target history position.",
    {
      viewId: z.string().min(1).optional().describe("Target document ID/name/UID (defaults to active document)"),
      delta: z.number().int().min(-50).max(50).optional().describe("Relative steps: negative to undo, positive to redo"),
      position: z.number().int().nonnegative().optional().describe("Target undo stack depth (0 = initial)"),
    },
    async ({ viewId, delta, position }, target) => {
      const data = await target.request("history.seek", {
        ...(viewId ? { viewId } : {}),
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
    "Discover live Seti Astro Suite Pro Bifrost GUI bridges, attach automatically via zero-click `--run-script`, detach the bridge cleanly, or pin an instance slot.",
    {
      action: z.enum(["list", "attach_gui", "detach_gui", "select", "auto"]).default("list")
        .describe("'list' status, 'attach_gui' zero-click attach to running SASpro GUI, 'detach_gui' stop live bridge without closing SASpro, 'select' pin slot, 'auto' clear pin"),
      selectInstanceId: z.number().int().positive().optional().describe("For action='select' or 'detach_gui': target instance slot"),
    },
    async ({ action, selectInstanceId }) => {
      if (action === "attach_gui") {
        const slot = await session.attachGui(selectInstanceId);
        const st = await session.status();
        return jsonContent({ attachedSlot: slot, ...st });
      }
      if (action === "detach_gui") {
        const detached = await session.detachBridge(selectInstanceId);
        const st = await session.status();
        return jsonContent({ detached, ...st });
      }
      if (action === "select") {
        if (!selectInstanceId) return jsonErrorContent(new Error("selectInstanceId is required for action='select'"));
        session.selectInstance(selectInstanceId);
      } else if (action === "auto") {
        session.selectInstance(null);
      }
      return jsonContent(await session.status());
    },
    false,
  );
}
