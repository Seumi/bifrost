import { defineTool } from "./definition.js";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { BifrostPort } from "@bifrost/engine/bifrost/port";
import { execPjsrJson, jsonErrorContent } from "@bifrost/engine/pjsr/exec";
import { listWindowStatesScript, manageWindowsScript } from "@bifrost/engine/pjsr/workspace";
import { recordArtifact, withArtifactWrite } from "@bifrost/engine/application/artifacts";

const windowStateSchema = z.object({
  id: z.string(),
  iconic: z.boolean(),
  filePath: z.string().nullable(),
  width: z.number().int(),
  height: z.number().int(),
  channels: z.number().int(),
  bits: z.number().int(),
  floatingPoint: z.boolean(),
  color: z.boolean(),
});

const windowListStateSchema = z.object({ windows: z.array(windowStateSchema) });
const checkpointEntrySchema = z.object({
  id: z.string().min(1),
  file: z.string().min(1),
  iconic: z.boolean(),
  width: z.number().int().optional(),
  height: z.number().int().optional(),
  channels: z.number().int().optional(),
  bits: z.number().int().optional(),
  floatingPoint: z.boolean().optional(),
  color: z.boolean().optional(),
  bytes: z.number().int().optional(),
  sha256: z.string().optional(),
});
const checkpointManifestSchema = z.object({
  format: z.literal("bifrost-workspace-checkpoint/1"),
  createdAt: z.string(),
  compression: z.string(),
  windows: z.array(checkpointEntrySchema),
});

function buildRestoreScript(dir: string, entries: Array<{ id: string; file: string; iconic: boolean }>): string {
  const items = entries.map((e) => `    { id: ${JSON.stringify(e.id)}, file: ${JSON.stringify(e.file)}, iconic: ${e.iconic} }`).join(",\n");
  return `// Bifrost 1-Click Workspace Restore Script
// Usage: In PixInsight, Script -> Execute Script File... -> select this file.
(function(){
  var DIR = ${JSON.stringify(dir.endsWith("/") ? dir : dir + "/")};
  var items = [
${items}
  ];
  var opened = 0;
  for (var i = 0; i < items.length; ++i) {
    var it = items[i];
    var existing = ImageWindow.windowById(it.id);
    if (existing && !existing.isNull) {
      if (it.iconic) existing.iconize(); else existing.show();
      continue;
    }
    var path = DIR + it.file;
    if (!File.exists(path)) { Console.warningln("Missing checkpoint file: " + path); continue; }
    var wins = ImageWindow.open(path);
    if (wins && wins.length > 0) {
      var w = wins[0];
      if (w.mainView.id !== it.id) w.mainView.id = it.id;
      w.show();
      if (it.iconic) w.iconize();
      opened++;
    }
  }
  Console.noteln("Restored Bifrost checkpoint (" + opened + " newly opened, " + items.length + " total).");
})();
`;
}

export function registerWorkspaceTools(server: McpServer, bifrost: BifrostPort): void {
  defineTool(server, bifrost,
    "workspace_checkpoint",
    "Losslessly save or restore a PixInsight workspace checkpoint. action:'save' snapshots open (or selected) windows as " +
      "32-bit float XISF files with checkpoint.json (iconic/visible layout + SHA-256) and a 1-click restore_workspace.js script; " +
      "action:'restore' opens missing XISF windows and restores exact view IDs and iconic/visible states.",
    {
      action: z.enum(["save", "restore"]).describe("'save' snapshot into dir, or 'restore' from an existing checkpoint dir"),
      dir: z.string().min(1).describe("Absolute checkpoint directory path"),
      viewIds: z.array(z.string().min(1)).max(64).optional()
        .describe("Optional subset of window IDs to save or restore; omit for all"),
      compression: z.enum(["zlib+sh", "zstd+sh", "lz4+sh", "lz4hc+sh", "zlib", "zstd", "lz4", "lz4hc", "none"])
        .default("zlib+sh").describe("For save: XISF compression codec (default lossless zlib+sh)"),
      overwrite: z.boolean().default(true).describe("For save: overwrite existing .xisf files in dir (default true)"),
    },
    async ({ action, dir: rawDir, viewIds, compression, overwrite }, target) => {
      try {
        const dir = resolve(rawDir);
        const bound = target.bind ? await target.bind() : target;

        if (action === "save") {
          await mkdir(dir, { recursive: true });
          const { windows } = await execPjsrJson(bound, listWindowStatesScript(), undefined, windowListStateSchema);
          const wanted = viewIds ? new Set(viewIds) : null;
          const selected = wanted ? windows.filter((w) => wanted.has(w.id)) : windows;
          if (selected.length === 0) throw new Error("No matching open PixInsight windows to checkpoint");

          const entries: z.infer<typeof checkpointEntrySchema>[] = [];
          let totalBytes = 0;
          const hints = `compression-codec ${compression}`;
          for (const win of selected) {
            const file = `${win.id}.xisf`;
            const filePath = join(dir, file);
            await withArtifactWrite(filePath, async () => {
              await bound.request("image.save", {
                imageId: win.id, path: filePath, overwrite, strict: true, formatHints: hints,
              });
              const artifact = await recordArtifact(filePath, null, { kind: "image" });
              const bytes = "bytes" in artifact && typeof artifact.bytes === "number" ? artifact.bytes : undefined;
              const sha256 = "sha256" in artifact && typeof artifact.sha256 === "string" ? artifact.sha256 : undefined;
              if (bytes !== undefined) totalBytes += bytes;
              entries.push({
                id: win.id,
                file,
                iconic: win.iconic,
                width: win.width,
                height: win.height,
                channels: win.channels,
                bits: win.bits,
                floatingPoint: win.floatingPoint,
                color: win.color,
                ...(bytes !== undefined ? { bytes } : {}),
                ...(sha256 !== undefined ? { sha256 } : {}),
              });
            });
          }
          const manifest = {
            format: "bifrost-workspace-checkpoint/1" as const,
            createdAt: new Date().toISOString(),
            compression,
            windows: entries,
          };
          const manifestPath = join(dir, "checkpoint.json");
          const restorePath = join(dir, "restore_workspace.js");
          await writeFile(manifestPath, JSON.stringify(manifest, null, 2) + "\n", "utf8");
          await writeFile(restorePath, buildRestoreScript(dir, entries), "utf8");
          const data = { action: "save", dir, manifestPath, restoreScriptPath: restorePath, count: entries.length, totalBytes, windows: entries };
          return {
            structuredContent: { data },
            content: [{ type: "text" as const, text: `Saved workspace checkpoint (${entries.length} windows, ${(totalBytes / 1048576).toFixed(1)} MB, ${compression}) to ${dir}.` }],
          };
        }

        // action === "restore"
        const manifestPath = join(dir, "checkpoint.json");
        const manifest = checkpointManifestSchema.parse(JSON.parse(await readFile(manifestPath, "utf8")));
        const { windows: openNow } = await execPjsrJson(bound, listWindowStatesScript(), undefined, windowListStateSchema);
        const openIds = new Set(openNow.map((w) => w.id));
        const wanted = viewIds ? new Set(viewIds) : null;
        const targets = wanted ? manifest.windows.filter((w) => wanted.has(w.id)) : manifest.windows;

        const opened: string[] = [];
        const alreadyOpen: string[] = [];
        const iconizeIds: string[] = [];
        const showIds: string[] = [];

        for (const item of targets) {
          if (openIds.has(item.id)) {
            alreadyOpen.push(item.id);
          } else {
            await bound.request("image.open", {
              path: join(dir, item.file),
              imageId: item.id,
              copy: false,
              visible: true,
            });
            opened.push(item.id);
          }
          if (item.iconic) iconizeIds.push(item.id);
          else showIds.push(item.id);
        }
        if (iconizeIds.length > 0 || showIds.length > 0) {
          await execPjsrJson(bound, manageWindowsScript({ iconizeIds, showIds }));
        }
        const data = { action: "restore", dir, opened, alreadyOpen, iconized: iconizeIds, shown: showIds };
        return {
          structuredContent: { data },
          content: [{ type: "text" as const, text: `Restored checkpoint from ${dir}: opened ${opened.length}, already open ${alreadyOpen.length} (${iconizeIds.length} iconized, ${showIds.length} visible).` }],
        };
      } catch (error) {
        return jsonErrorContent(error);
      }
    },
  );
}
