import test from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { recordArtifact, resolveLedgerPath, withArtifactWrite } from "../build/application/artifacts.js";
import { registerImageManagementTools } from "../build/tools/image-management.js";

test("artifact receipts retain distinct versions in centralized ~/.bifrost/ledgers without polluting export dir", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "sothis-artifact-test-"));
  const ledgerDir = await mkdtemp(join(tmpdir(), "bifrost-ledger-test-"));
  const prevLedgerDir = process.env.BIFROST_LEDGER_DIR;
  process.env.BIFROST_LEDGER_DIR = ledgerDir;
  t.after(async () => {
    if (prevLedgerDir === undefined) delete process.env.BIFROST_LEDGER_DIR;
    else process.env.BIFROST_LEDGER_DIR = prevLedgerDir;
    await rm(dir, { recursive: true, force: true });
    await rm(ledgerDir, { recursive: true, force: true });
  });
  const file = join(dir, "final.xisf");
  await writeFile(file, "version-a");
  const first = await recordArtifact(file, { viewUniqueId: "a", historyPosition: 2 }, { kind: "image" });
  await writeFile(file, "version-b");
  const second = await recordArtifact(file, { viewUniqueId: "b", historyPosition: 2 }, { kind: "image" });
  assert.notEqual(first.sha256, second.sha256);
  assert.notEqual(first.artifactId, second.artifactId);
  assert.equal(existsSync(file + ".sothis.jsonl"), false, "Export folder must not be polluted by sidecar .sothis.jsonl");
  assert.equal(first.ledgerPath, resolveLedgerPath(file));
  const records = (await readFile(first.ledgerPath, "utf8")).trim().split("\n").map(JSON.parse);
  assert.deepEqual(records.map((r) => r.source.viewUniqueId), ["a", "b"]);
  assert.equal(second.pixelEqualityChecked, false);
});

test("save_image explicitly disables compression and returns source plus artifact receipt", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "sothis-save-test-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, "result.xisf"), handlers = new Map(), calls = [];
  registerImageManagementTools({ tool(name, _description, _schema, callback) { handlers.set(name, callback); } }, {
    async request(operation, args) {
      calls.push({ operation, args }); await writeFile(args.path, "image");
      return { imageId: args.imageId, path: args.path, saved: true, formatHints: args.formatHints,
        source: { viewUniqueId: "life-1", sessionId: "a".repeat(32), historyPosition: 3 } };
    },
  });
  const result = await handlers.get("save_image")({ viewId: "image", filePath: file, compression: "none" });
  assert.equal(calls[0].args.formatHints, "compression-codec none");
  assert.equal(result.structuredContent.data.source.viewUniqueId, "life-1");
  assert.equal(result.structuredContent.data.artifact.recorded, true);
});

test("a receipt failure is reported as a warning after the main artifact operation", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "sothis-receipt-test-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const result = await recordArtifact(join(dir, "missing.xisf"), { viewId: "image" }, { kind: "image" });
  assert.equal(result.recorded, false);
  assert.match(result.warning, /receipt unavailable/);
});

test("same-path saves cannot overtake the preceding artifact receipt", async () => {
  const events = []; let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const first = withArtifactWrite("audit-order.xisf", async () => { events.push("save-a"); await gate; events.push("receipt-a"); });
  const second = withArtifactWrite("audit-order.xisf", async () => { events.push("save-b"); events.push("receipt-b"); });
  await Promise.resolve(); assert.deepEqual(events, ["save-a"]);
  release(); await Promise.all([first, second]);
  assert.deepEqual(events, ["save-a", "receipt-a", "save-b", "receipt-b"]);
});

test("queued artifact writes bind their instance before waiting for the output path", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "sothis-save-route-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, "same.xisf"), handlers = new Map(), routes = [];
  let current = 1, release, entered;
  const firstEntered = new Promise((resolve) => { entered = resolve; });
  const gate = new Promise((resolve) => { release = resolve; });
  registerImageManagementTools({ tool(name, _description, _schema, callback) { handlers.set(name, callback); } }, {
    async bind() {
      const selected = current;
      return { async request(_operation, args) {
        routes.push(selected);
        if (routes.length === 1) { entered(); await gate; }
        await writeFile(args.path, "image-" + routes.length);
        return { imageId: args.imageId, path: args.path, saved: true, formatHints: args.formatHints, source: { instanceId: selected } };
      } };
    },
  });
  const save = handlers.get("save_image");
  const first = save({ viewId: "same-name", filePath: file });
  await firstEntered;
  const second = save({ viewId: "same-name", filePath: file });
  current = 2; release();
  await Promise.all([first, second]);
  assert.deepEqual(routes, [1, 1]);
});
