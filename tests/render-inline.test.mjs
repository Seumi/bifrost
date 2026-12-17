// TS tool layer: verify render_view inline behavior using a fake Bifrost without connecting to PixInsight.
import test from "node:test";
import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { registerRenderTools } from "../build/tools/render.js";

function captureServer() {
  const tools = new Map();
  return {
    tools,
    tool: (name, description, schema, handler) => tools.set(name, { description, schema, handler }),
  };
}

// Fake Bifrost: extract output path and quality from the generated PJSR, write a dummy JPEG, and return JSON.
function fakeBifrost() {
  return {
    calls: [],
    async request(name, parameters) {
      assert.equal(name, "script.evaluate");
      const match = /bmp\.save\("([^"]+)",\s*(\d+)\)/.exec(parameters.code);
      assert.ok(match, "generated script must contain bmp.save(\"path\", quality)");
      const [path, quality] = [match[1], Number(match[2])];
      await writeFile(path, Buffer.from([0xff, 0xd8, 0xff, 0xdb, 0x00, 0x01]));
      this.calls.push({ name, path, quality });
      return { value: JSON.stringify({ viewId: "VIEW", path, width: 120, height: 80, stfApplied: true, warnings: [] }) };
    },
  };
}

function setup() {
  const server = captureServer();
  const bifrost = fakeBifrost();
  registerRenderTools(server, bifrost, { criticPack: true });
  return { server, bridge: bifrost, render: server.tools.get("render_view").handler };
}

test("inline renders to a temporary JPEG by default and returns an image block", async () => {
  const { bridge, render } = setup();
  const result = await render({ viewId: "VIEW", stf: "asis", inline: true });
  assert.equal(result.isError, undefined);
  assert.equal(result.content.length, 2);
  const [text, image] = result.content;
  assert.equal(image.type, "image");
  assert.equal(image.mimeType, "image/jpeg");
  assert.ok(image.data.length > 0);
  const meta = JSON.parse(text.text);
  assert.match(meta.path, /pixinsight-render-[0-9a-f-]+\.jpg$/);
  assert.equal(meta.quality, 95);
  assert.equal(meta.mimeType, "image/jpeg");
  assert.equal(bridge.calls[0].quality, 95);
  assert.match(bridge.calls[0].path, /pixinsight-render-[0-9a-f-]+\.jpg$/);
  // Temp inline file must be automatically cleaned up!
  const { existsSync } = await import("node:fs");
  assert.equal(existsSync(bridge.calls[0].path), false, "temp inline JPEG must be cleaned up after reading");
});

test("render_view supports auto_unlinked STF and maxEdge auto-scaling", async () => {
  const { bridge, render } = setup();
  let capturedCode = "";
  const origReq = bridge.request.bind(bridge);
  bridge.request = async (name, params) => { capturedCode = params.code; return origReq(name, params); };
  const res = await render({ viewId: "SHO", stf: "auto_unlinked", maxEdge: 1600, inline: true });
  assert.equal(res.isError, undefined);
  assert.match(capturedCode, /"auto_unlinked"/);
  assert.match(capturedCode, /var maxE = 1600/);
  assert.match(capturedCode, /Resample\.RelativeDimensions/);
});

test("inline honors explicit quality and accepts JPEG only; non-inline still returns JSON only", async () => {
  const { bridge, render } = setup();
  const high = await render({ viewId: "VIEW", stf: "asis", inline: true, quality: 100 });
  assert.equal(JSON.parse(high.content[0].text).quality, 100);
  assert.equal(bridge.calls[0].quality, 100);

  const jpeg = await render({ viewId: "VIEW", stf: "asis", inline: true, outputPath: join(tmpdir(), "render-inline-explicit.jpg") });
  assert.equal(jpeg.content[1].mimeType, "image/jpeg");
  assert.equal(JSON.parse(jpeg.content[0].text).quality, 95);

  const file = await render({ viewId: "VIEW", stf: "asis", outputPath: join(tmpdir(), "render-inline-file.jpg") });
  assert.equal(file.content.length, 1);
  assert.equal(file.content[0].type, "text");
  assert.doesNotMatch(file.content[0].text, /"mimeType"/);
  assert.equal(bridge.calls[bridge.calls.length - 1].quality, 100, "disk output defaults to quality 100");
});

test("non-inline returns a clear error when outputPath is missing or has a non-JPEG extension", async () => {
  const { render } = setup();
  const missing = await render({ viewId: "VIEW", stf: "asis" });
  assert.equal(missing.isError, true);
  assert.match(missing.content[0].text, /outputPath is required/);

  for (const name of ["render.png", "render.tiff"]) {
    const bad = await render({ viewId: "VIEW", stf: "asis", outputPath: join(tmpdir(), name) });
    assert.equal(bad.isError, true);
    assert.match(bad.content[0].text, /JPEG-only/);
  }
});

test("render_view rejects invalid PJSR metadata instead of treating errors as success", async () => {
  const server = captureServer();
  registerRenderTools(server, {
    async request() {
      return { value: JSON.stringify({
        path: join(tmpdir(), "bad-render.jpg"), width: "120", height: 80, warnings: [],
      }) };
    },
  });
  const render = server.tools.get("render_view").handler;
  const result = await render({ viewId: "VIEW", stf: "asis", outputPath: join(tmpdir(), "bad-render.jpg") });
  assert.equal(result.isError, true);
  assert.match(result.content[0].text, /width/i);
});

test("tool descriptions state JPEG-only and recommend inline", () => {
  const { server } = setup();
  const view = server.tools.get("render_view").description;
  assert.match(view, /JPEG ONLY/i);
  assert.match(view, /inline:true/);
  assert.match(server.tools.get("render_view").schema.outputPath.description, /\.jpg or \.jpeg/);

  const pack = server.tools.get("render_critic_pack").description;
  assert.match(pack, /full\.jpg/);
  assert.doesNotMatch(pack, /\.png/);
});
