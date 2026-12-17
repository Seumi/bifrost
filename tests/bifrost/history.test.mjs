import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { compileScripts } from "../../tooling/bifrost/bundle.mjs";

const source = (await compileScripts()).source;
const SESSION = "0123456789abcdef0123456789abcdef";

function host(options = {}) {
  const files = new Map(), views = new Map(), calls = [];
  const windows = [];
  function view(id, uniqueId, initial = 3, maximum = 5) {
    let position = initial;
    const result = {
      id, uniqueId, isNull: false,
      get fullId() { return this.id; },
      get historyIndex() { return position; },
      set historyIndex(value) {
        calls.push(["seek", uniqueId, value]);
        if (options.throwOnSeek) throw new Error("host seek failed");
        if (options.ignoreSeek) return;
        position = Math.min(value, maximum);
      },
      get canGoBackward() { return position > 0; },
      get canGoForward() { return position < maximum; }
    };
    views.set(id, result);
    return result;
  }
  const main = view("image-1", "lifetime-main");
  const preview = view("image-1->preview", "lifetime-preview", 1, 2);
  windows.push({ isNull: false, mainView: main, previews: [preview] });
  const context = vm.createContext({
    View: { viewById(id) { calls.push(["resolve", id]); return views.get(id) ?? null; } },
    ImageWindow: { windows },
    File: {
      writeTextFile(path, text) { files.set(path, text); },
      move(from, to) { files.set(to, files.get(from)); files.delete(from); }
    }
  });
  vm.runInContext(source, context);
  let sequence = 0;
  function dispatch(operation, args = {}) {
    const id = "history-" + (++sequence), receipt = "/receipts/" + id + ".json";
    context.request = JSON.stringify({ protocol: "bifrost/2", id, operation, sessionId: SESSION, arguments: args });
    context.dispatchContext = JSON.stringify({ id, receiptPath: receipt, runtime: { version: "fixture", buildId: "fixture", instanceId: 1, pid: 42, sessionId: SESSION } });
    vm.runInContext("BifrostScripts.dispatch(request, JSON.parse(dispatchContext))", context);
    return JSON.parse(files.get(receipt));
  }
  return { views, windows, calls, main, preview, view, dispatch };
}

test("history describes position and navigation without inventing a total length", () => {
  const h = host();
  const response = h.dispatch("history.describe", { viewId: "image-1" });
  assert.equal(response.outcome, "succeeded");
  assert.deepEqual(response.data, { viewId: "image-1", viewUniqueId: "lifetime-main", position: 3, canUndo: true, canRedo: true });
  assert.equal(Object.hasOwn(response.data, "historyLength"), false);
});

test("history seek uses the explicit preview, not the current window view", () => {
  const h = host();
  const response = h.dispatch("history.seek", { viewId: "image-1->preview", position: 0 });
  assert.equal(response.outcome, "succeeded");
  assert.equal(h.preview.historyIndex, 0);
  assert.equal(h.main.historyIndex, 3);
});

test("seek verifies host position after assignment and reports clamping", () => {
  const h = host();
  const response = h.dispatch("history.seek", { viewId: "image-1", position: 100 });
  assert.equal(response.error.code, "HISTORY_POSITION_UNREACHED");
  assert.deepEqual(response.error.details, { requested: 100, before: 3, after: 5 });
  assert.equal(response.execution, "finished");
});

test("seek is an explicit no-op at the current position", () => {
  const h = host();
  const response = h.dispatch("history.seek", { viewId: "image-1", position: 3 });
  assert.equal(response.data.moved, false);
  assert.ok(!h.calls.some(([kind]) => kind === "seek"));
});

for (const position of [-1, 0.5, 4294967296, "2"]) {
  test("invalid uint32 position fails before side effects: " + position, () => {
    const h = host();
    const response = h.dispatch("history.seek", { viewId: "image-1", position });
    assert.equal(response.execution, "not_started");
    assert.equal(h.calls.length, 0);
  });
}

test("null View.viewById result is an explicit not-found error", () => {
  const response = host().dispatch("history.describe", { viewId: "missing" });
  assert.equal(response.error.code, "VIEW_NOT_FOUND");
});

test("checkpoint captures session and lifecycle without modifying image/history", () => {
  const h = host();
  const response = h.dispatch("history.checkpoint", { viewId: "image-1" });
  assert.deepEqual(response.data.checkpoint, { kind: "history-position", sessionId: SESSION, viewId: "image-1", viewUniqueId: "lifetime-main", position: 3 });
  assert.equal(response.data.pixelSnapshot, false);
  assert.equal(response.data.branchVerified, false);
  assert.ok(!h.calls.some(([kind]) => kind === "seek"));
});

test("checkpoint follows a renamed view by stable uniqueId", () => {
  const h = host();
  const checkpoint = h.dispatch("history.checkpoint", { viewId: "image-1" }).data.checkpoint;
  h.views.delete("image-1"); h.main.id = "renamed"; h.views.set("renamed", h.main);
  h.main.historyIndex = 5;
  const response = h.dispatch("history.restore", { checkpoint });
  assert.equal(response.outcome, "succeeded");
  assert.equal(response.data.viewId, "renamed");
  assert.equal(h.main.historyIndex, 3);
});

test("closed and same-name rebuilt views cannot inherit another lifetime checkpoint", () => {
  const h = host();
  const checkpoint = h.dispatch("history.checkpoint", { viewId: "image-1" }).data.checkpoint;
  h.main.isNull = true;
  const replacement = h.view("image-1", "different-lifetime", 4);
  h.windows[0].mainView = replacement;
  const response = h.dispatch("history.restore", { checkpoint });
  assert.equal(response.error.code, "VIEW_LIFETIME_ENDED");
  assert.equal(replacement.historyIndex, 4);
});

test("preview checkpoint cannot act on its parent main view", () => {
  const h = host();
  const checkpoint = h.dispatch("history.checkpoint", { viewId: "image-1->preview" }).data.checkpoint;
  h.preview.historyIndex = 2;
  assert.equal(h.dispatch("history.restore", { checkpoint }).outcome, "succeeded");
  assert.equal(h.preview.historyIndex, 1);
  assert.equal(h.main.historyIndex, 3);
});

test("checkpoint from another session cannot move any view", () => {
  const h = host();
  const checkpoint = h.dispatch("history.checkpoint", { viewId: "image-1" }).data.checkpoint;
  checkpoint.sessionId = "f".repeat(32);
  const response = h.dispatch("history.restore", { checkpoint });
  assert.equal(response.error.code, "CHECKPOINT_SESSION_MISMATCH");
  assert.ok(!h.calls.some(([kind]) => kind === "seek"));
});

for (const options of [{ ignoreSeek: true }, { throwOnSeek: true }]) {
  test("host failures are not successful restoration: " + JSON.stringify(options), () => {
    const h = host(options);
    const response = h.dispatch("history.seek", { viewId: "image-1", position: 0 });
    assert.equal(response.outcome, "failed");
    assert.equal(response.execution, "finished");
  });
}

test("bookmark restore does not claim frozen-branch or pixel restoration", () => {
  const h = host();
  const checkpoint = h.dispatch("history.checkpoint", { viewId: "image-1" }).data.checkpoint;
  const response = h.dispatch("history.restore", { checkpoint });
  assert.equal(response.data.checkpointKind, "history-position");
  assert.equal(response.data.pixelSnapshot, false);
  assert.equal(response.data.branchVerified, false);
});

test("invalid checkpoint cannot perform host navigation", () => {
  const h = host();
  const response = h.dispatch("history.restore", { checkpoint: { kind: "pixel-snapshot", position: 3 } });
  assert.equal(response.execution, "not_started");
  assert.equal(h.calls.length, 0);
});
