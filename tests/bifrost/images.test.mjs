import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { compileScripts } from "../../tooling/bifrost/bundle.mjs";

const compiled = await compileScripts();
const SESSION = "0123456789abcdef0123456789abcdef";

function host(options = {}) {
  const files = new Map();
  const windows = new Map();
  const calls = [];
  function image(id, extras = {}) {
    const window = {
      isNull: false,
      mainView: { id, fullId: id, uniqueId: "uid-" + id, historyIndex: 3, properties: ["Observation:Test"],
        stf: Array.from({ length: 4 }, () => [0.5, 0, 1, 0, 1]), propertyValue: () => "fixture-value",
        image: { width: 64, height: 32, numberOfChannels: 3, isColor: true } },
      previews: [{ id: "detail", fullId: id + "->detail", uniqueId: "uid-" + id + "-detail" }],
      bitsPerSample: 32, isFloatSample: true, filePath: "/input.xisf", hasAstrometricSolution: true,
      show() { calls.push(["show", id]); },
      saveAs(...args) {
        calls.push(["save", id, ...args]);
        if (options.saveThrows) throw new Error("save failed");
        if (options.saveResult === false) return false;
        files.set(args[0], "image-data");
        return true;
      },
      close() {
        calls.push(["close", id]);
        if (!options.closeCancelled) { window.isNull = true; windows.delete(id); }
        return options.closeCancelled ? 0 : 1;
      },
      forceClose() { calls.push(["forceClose", id]); window.isNull = true; windows.delete(id); },
      purge() { throw new Error("metadata must not be purged"); },
      ...extras
    };
    windows.set(id, window);
    return window;
  }
  image("image-1");
  const context = vm.createContext({
    File: {
      exists(path) { return files.has(path); },
      writeTextFile(path, text) { files.set(path, text); },
      move(source, target) {
        if (!files.has(source) || files.has(target)) throw new Error("invalid receipt publication");
        files.set(target, files.get(source)); files.delete(source);
      }
    },
    ImageWindow: {
      activeWindow: options.noActive ? { isNull: true, get mainView() { throw new Error("null active window"); } } : null,
      get windows() { return Array.from(windows.values()); },
      windowById(id) { calls.push(["resolve", id]); return windows.get(id) ?? (options.missingReturnsNull ? null : { isNull: true }); },
      open(...args) {
        calls.push(["open", ...args]);
        if (options.openEmpty) return [];
        if (options.openThrows) throw new Error("open failed");
        return Array.from({ length: options.openCount ?? 1 }, (_, index) => image((args[1] || "opened") + (index || "")));
      }
    },
    View: { viewById(id) { return { isNull: !windows.has(id), id }; } }
  });
  vm.runInContext(compiled.source, context);
  let sequence = 0;
  function dispatch(operation, args = {}, sessionId = SESSION) {
    const id = "image-request-" + (++sequence);
    const receipt = "/receipts/" + id + ".json";
    context.requestText = JSON.stringify({ protocol: "bifrost/2", id, sessionId, operation, arguments: args });
    context.contextText = JSON.stringify({ id, receiptPath: receipt, runtime: { version: "fixture", buildId: "fixture", instanceId: 1, pid: 42, sessionId: SESSION } });
    vm.runInContext("BifrostScripts.dispatch(requestText, JSON.parse(contextText))", context);
    return JSON.parse(files.get(receipt));
  }
  return { context, files, windows, calls, image, dispatch };
}

test("image list returns window metadata and explicit preview IDs", () => {
  const h = host();
  const response = h.dispatch("image.list");
  assert.equal(response.outcome, "succeeded");
  assert.deepEqual(response.data.images[0].geometry, { width: 64, height: 32, channels: 3 });
  assert.deepEqual(response.data.images[0].sample, { bits: 32, floatingPoint: true, color: true });
  assert.deepEqual(response.data.images[0].views, [{ id: "image-1", kind: "main", uniqueId: "uid-image-1" }, { id: "image-1->detail", kind: "preview", uniqueId: "uid-image-1-detail" }]);
  assert.equal(response.data.images[0].astrometry.hasSolution, true);
});

test("image describe selects the requested image, never an active default", () => {
  const h = host();
  h.image("image-2", { bitsPerSample: 16, isFloatSample: false });
  const response = h.dispatch("image.describe", { imageId: "image-2" });
  assert.equal(response.data.id, "image-2");
  assert.equal(response.data.sample.bits, 16);
  assert.equal(h.dispatch("image.describe", { imageId: "missing" }).error.code, "IMAGE_NOT_FOUND");
});

test("hidden images can be inspected with a null active-window wrapper", () => {
  const response = host({ noActive: true }).dispatch("image.describe", { imageId: "image-1" });
  assert.equal(response.outcome, "succeeded");
  assert.equal(response.data.active, false);
});

test("open forwards SDK parameter order, hints and visibility", () => {
  const h = host({ openCount: 2 });
  const response = h.dispatch("image.open", { path: "/input.fits", imageId: "target", formatHints: "raw", copy: true, visible: false });
  assert.equal(response.outcome, "succeeded");
  assert.equal(response.data.images.length, 2);
  assert.deepEqual(h.calls.find(([kind]) => kind === "open"), ["open", "/input.fits", "target", "raw", true]);
  assert.ok(!h.calls.some(([kind]) => kind === "show"));
});

test("open defaults to showing all returned windows", () => {
  const h = host({ openCount: 2 });
  h.dispatch("image.open", { path: "/input.fits" });
  assert.equal(h.calls.filter(([kind]) => kind === "show").length, 2);
});

for (const options of [{ openEmpty: true }, { openThrows: true }]) {
  test("empty or throwing open cannot be reported as success: " + JSON.stringify(options), () => {
    const response = host(options).dispatch("image.open", { path: "/input.fits" });
    assert.equal(response.outcome, "failed");
    assert.equal(response.execution, "finished");
  });
}

test("save uses explicit XISF compression and SDK flags without purging metadata", () => {
  const h = host();
  const response = h.dispatch("image.save", { imageId: "image-1", path: "/output.XISF" });
  assert.equal(response.outcome, "succeeded");
  assert.deepEqual(h.calls.find(([kind]) => kind === "save"), ["save", "image-1", "/output.XISF", false, false, true, false, "compression-codec zlib+sh"]);
  assert.equal(h.windows.get("image-1").hasAstrometricSolution, true);
});

test("save defaults to no overwrite and honors explicit overwrite", () => {
  const h = host();
  h.files.set("/output.xisf", "existing");
  const rejected = h.dispatch("image.save", { imageId: "image-1", path: "/output.xisf" });
  assert.equal(rejected.error.code, "DESTINATION_EXISTS");
  assert.equal(h.files.get("/output.xisf"), "existing");
  const saved = h.dispatch("image.save", { imageId: "image-1", path: "/output.xisf", overwrite: true, strict: false, formatHints: "compression-codec none" });
  assert.equal(saved.outcome, "succeeded");
  assert.deepEqual(h.calls.find(([kind]) => kind === "save").slice(-3), [false, false, "compression-codec none"]);
});

for (const options of [{ saveResult: false }, { saveThrows: true }]) {
  test("false or throwing save cannot be reported as success: " + JSON.stringify(options), () => {
    const response = host(options).dispatch("image.save", { imageId: "image-1", path: "/output.xisf" });
    assert.equal(response.outcome, "failed");
    assert.equal(response.execution, "finished");
  });
}

test("non-XISF saving receives an explicit empty hint instead of session-sticky hints", () => {
  const h = host();
  h.dispatch("image.save", { imageId: "image-1", path: "/output.tif" });
  assert.equal(h.calls.find(([kind]) => kind === "save").at(-1), "");
});

test("normal close can report a user decline without forcing or claiming closure", () => {
  const h = host({ closeCancelled: true });
  const response = h.dispatch("image.close", { imageId: "image-1" });
  assert.equal(response.error.code, "IMAGE_CLOSE_INCOMPLETE");
  assert.ok(h.windows.has("image-1"));
  assert.ok(!h.calls.some(([kind]) => kind === "forceClose"));
});

test("explicit discard closes only the requested window", () => {
  const h = host();
  h.image("image-2");
  const response = h.dispatch("image.close", { imageId: "image-1", discardUnsavedChanges: true });
  assert.equal(response.outcome, "succeeded");
  assert.equal(response.data.discarded, true);
  assert.equal(h.windows.has("image-1"), false);
  assert.equal(h.windows.has("image-2"), true);
});

test("null window lookup is supported for missing and newly closed images", () => {
  const h = host({ missingReturnsNull: true });
  assert.equal(h.dispatch("image.describe", { imageId: "missing" }).error.code, "IMAGE_NOT_FOUND");
  assert.equal(h.dispatch("image.close", { imageId: "image-1", discardUnsavedChanges: true }).outcome, "succeeded");
});

test("confirmed normal close does not use forceClose", () => {
  const h = host();
  assert.equal(h.dispatch("image.close", { imageId: "image-1" }).outcome, "succeeded");
  assert.ok(!h.calls.some(([kind]) => kind === "forceClose"));
});

for (const [operation, args] of [
  ["image.open", { path: "" }],
  ["image.save", { imageId: "image-1", path: "/out.xisf", overwrite: "true" }],
  ["image.close", { imageId: "image-1", discardUnsavedChanges: "yes" }],
  ["image.describe", {}]
]) {
  test("invalid arguments cannot touch images: " + operation, () => {
    const h = host();
    const response = h.dispatch(operation, args);
    assert.equal(response.execution, "not_started");
    assert.equal(response.outcome, "failed");
    assert.equal(h.calls.length, 0);
  });
}

test("session mismatch prevents image side effects", () => {
  const h = host();
  const response = h.dispatch("image.close", { imageId: "image-1", discardUnsavedChanges: true }, "f".repeat(32));
  assert.equal(response.error.code, "SESSION_MISMATCH");
  assert.equal(response.execution, "not_started");
  assert.ok(h.windows.has("image-1"));
  assert.equal(h.calls.length, 0);
});
