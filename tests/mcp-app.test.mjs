import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createServer } from "../build/server.js";
import { resolveServerOptions } from "../build/configuration.js";

async function connect(t, runtime, options = {}) {
  const server = createServer(runtime, { studio: true, ...options });
  const client = new Client({ name: "mcp-app-test", version: "1.0.0" });
  const [serverTransport, clientTransport] = InMemoryTransport.createLinkedPair();
  t.after(async () => {
    await client.close();
    await server.close();
  });
  await server.connect(serverTransport);
  await client.connect(clientTransport);
  return client;
}

test("Bifrost Studio UI and tools are hidden by default and opt-in via BIFROST_ENABLE_STUDIO=1", async (t) => {
  assert.equal(resolveServerOptions({}).studio, false);
  assert.equal(resolveServerOptions({ BIFROST_MCP_OPTIONAL_TOOLS: "all" }).studio, false);
  assert.equal(resolveServerOptions({ BIFROST_ENABLE_STUDIO: "1" }).studio, true);

  const client = await connect(t, {}, { studio: false, optionalTools: ["render_critic_pack", "list_instances"] });
  const { tools } = await client.listTools();
  const byName = new Map(tools.map((tool) => [tool.name, tool]));
  assert.equal(byName.has("open_studio"), false);
  assert.equal(byName.has("bifrost_app_render"), false);
  assert.equal(byName.has("manage_plan"), false);
  assert.equal(byName.get("render_view")?._meta?.ui, undefined);
  assert.equal(byName.get("render_view")?._meta?.["ui/resourceUri"], undefined);

  const listed = await client.listResources().catch(() => ({ resources: [] }));
  assert.equal((listed.resources ?? []).some((r) => r.uri === "ui://bifrost/studio.html"), false);
});

test("SEP-1865 MCP App resource is registered as a self-contained single-file HTML bundle", async (t) => {
  const client = await connect(t, {});
  const { resources } = await client.listResources();
  const studio = resources.find((r) => r.uri === "ui://bifrost/studio.html");
  assert.ok(studio, "ui://bifrost/studio.html must be advertised in resources/list");
  assert.equal(studio.mimeType, "text/html;profile=mcp-app");
  assert.equal(studio._meta?.ui?.prefersBorder, false);

  const read = await client.readResource({ uri: "ui://bifrost/studio.html" });
  assert.equal(read.contents.length, 1);
  const item = read.contents[0];
  assert.equal(item.uri, "ui://bifrost/studio.html");
  assert.equal(item.mimeType, "text/html;profile=mcp-app");
  assert.equal(item._meta?.ui?.prefersBorder, false);
  const html = item.text;
  assert.ok(typeof html === "string" && html.startsWith("<!DOCTYPE html>"));
  assert.ok(Buffer.byteLength(html, "utf8") < 10 * 1024 * 1024, "HTML bundle must be well under 10 MiB");
  assert.match(html, /<div id="app"><\/div>/);
  assert.match(html, /<style>[\s\S]+<\/style>/);
  assert.match(html, /<script type="module">[\s\S]+<\/script>/);
  assert.match(html, /科学诊断/, "Studio UI bundle must include Simplified Chinese localization");
  assert.match(html, /Run Native Diagnostics/, "Studio UI bundle must include English localization");
  assert.match(html, /计划整体点评/, "Studio UI bundle must include Chinese Processing Plan & Review UI");
  assert.match(html, /Plan Review Comments/, "Studio UI bundle must include English Processing Plan & Review UI");
  assert.match(html, /确认选择并发送给 AI/, "Studio UI bundle must include Chinese Candidate Comparison Picker UI");
  assert.match(html, /Confirm & Send to AI/, "Studio UI bundle must include English Candidate Comparison Picker UI");
  assert.match(html, /同步准星/, "Studio UI bundle must include synchronized multi-canvas viewport controls");
  assert.match(html, /Fetch 1:1/, "Studio UI bundle must include native 1:1 hi-res tile refinement");
  assert.match(html, /过曝预警/, "Studio UI bundle must include darkroom highlight/shadow clipping overlay");
  assert.match(html, /引导解读/, "Studio UI bundle must include Guided teaching density mode");
  assert.match(html, /精简量化/, "Studio UI bundle must include Compact Quantitative density mode");
  assert.match(html, /Measure ROI in 32-bit PI/, "Studio UI bundle must include 32-bit ROI native measurement");
  assert.match(html, /当前视图历史/, "Studio UI bundle must include unified Versions/History drawer");
  assert.match(html, /蒙版与临时/, "Studio UI bundle must include Masks & Temp view group");
  assert.match(html, /参考与外部图/, "Studio UI bundle must include Reference & External media group");
  assert.match(html, /示波器 · 影调/, "Studio UI bundle must include live broadcast exposure scopes");
  assert.match(html, /矢量示波器 · 色彩/, "Studio UI bundle must include Rec.709 vectorscope & chroma health");
  assert.match(html, /data-pro-scope/, "Studio UI bundle must include Retina Canvas pro broadcast scopes");
  assert.match(html, /REC\.709/, "Studio UI bundle must include Rec.709 vectorscope calibration");
  assert.match(html, /分通道真实噪声 σ 与信噪比/, "Studio UI bundle must include 32-bit per-channel MRS noise & SNR");
  assert.match(html, /像场倾斜/, "Studio UI bundle must include ASTAP/Siril Sensor Tilt crosshair square");
  assert.match(html, /3×3 像差检查/, "Studio UI bundle must include 3x3 native 1:1 Aberration Inspector");
  assert.match(html, /stageModeGroup/, "Studio UI bundle must expose unified 4-mode stage switcher");
  assert.match(html, /leftDrawer/, "Studio UI bundle must include collapsible left view-switcher drawer");
  assert.match(html, /viewBDd/, "Studio UI bundle must expose explicit Ref B selector and A/B swap");
  assert.match(html, /当前 A/, "Studio UI bundle must use explicit Chinese Active A / Ref B labels");
  assert.match(html, /星点后期体检/, "Studio UI bundle must include Star Post-Processing Artifact Audit");
  assert.match(html, /恒星黑体色域分布/, "Studio UI bundle must include Planckian star color scatter plot");
  assert.match(html, /问题星点证物墙/, "Studio UI bundle must include Worst-Offender star evidence gallery");
  assert.match(html, /添加到上下文/, "Studio UI bundle must use '添加到上下文' for ROI context attach");
  assert.match(html, /Add to Context/, "Studio UI bundle must include English 'Add to Context' label");
  assert.match(html, /多尺度噪声谱/, "Studio UI bundle must include Multi-Scale Wavelet Noise Spectrum Analyzer");
  assert.match(html, /Multi-Scale Noise Spectrum/, "Studio UI bundle must include English Multi-Scale Noise Spectrum label");
  assert.doesNotMatch(html, /<script[^>]+src=/i, "Must not reference external scripts under default CSP");
  assert.doesNotMatch(html, /<link[^>]+href=/i, "Must not reference external stylesheets/fonts under default CSP");
});

test("BIFROST_STUDIO_HTML overrides the served UI HTML dynamically for rapid development", async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "bifrost-studio-override-"));
  const customHtmlPath = path.join(dir, "custom.html");
  await fs.writeFile(customHtmlPath, "<!DOCTYPE html><html><body>custom-studio</body></html>", "utf8");
  const prev = process.env.BIFROST_STUDIO_HTML;
  process.env.BIFROST_STUDIO_HTML = customHtmlPath;
  t.after(async () => {
    if (prev === undefined) delete process.env.BIFROST_STUDIO_HTML;
    else process.env.BIFROST_STUDIO_HTML = prev;
    await fs.rm(dir, { recursive: true, force: true });
  });

  const client = await connect(t, {});
  const read = await client.readResource({ uri: "ui://bifrost/studio.html" });
  assert.match(read.contents[0].text, /custom-studio/);
});

test("MCP App tool metadata wires render_view, open_studio entrypoints, and app-only bifrost_app_render", async (t) => {
  const client = await connect(t, {}, { optionalTools: ["render_critic_pack"] });
  const { tools } = await client.listTools();
  const byName = new Map(tools.map((tool) => [tool.name, tool]));

  const renderView = byName.get("render_view");
  assert.equal(renderView._meta?.ui?.resourceUri, "ui://bifrost/studio.html");
  assert.equal(renderView._meta?.["ui/resourceUri"], "ui://bifrost/studio.html");

  const openStudio = byName.get("open_studio");
  assert.equal(openStudio._meta?.ui?.resourceUri, "ui://bifrost/studio.html");
  assert.equal(openStudio._meta?.["ui/resourceUri"], "ui://bifrost/studio.html");
  assert.equal(openStudio.annotations?.readOnlyHint, true);
  assert.equal(openStudio.annotations?.destructiveHint, false);
  const entrypoints = openStudio._meta?.["com.google.antigravity/ui"]?.entrypoints ?? [];
  assert.deepEqual(
    entrypoints.map((e) => ({ type: e.type, title: e.title })),
    [
      { type: "aux_pane", title: "Bifrost Studio" },
      { type: "global", title: "Bifrost Studio" },
    ],
  );

  const appRender = byName.get("bifrost_app_render");
  assert.deepEqual(appRender._meta?.ui?.visibility, ["app"]);
  assert.equal(appRender.annotations?.readOnlyHint, true);

  const criticPack = byName.get("render_critic_pack");
  assert.equal(criticPack._meta, undefined, "render_critic_pack must remain a plain disk-pack tool");
});

test("open_studio accepts empty {} arguments when connected and degrades cleanly when disconnected", async (t) => {
  const connectedClient = await connect(t, {
    identity: { instanceId: 1, sessionId: "a".repeat(32), endpoint: "/tmp/bifrost-1.sock", operations: ["native.image.render"] },
    async request(op) {
      assert.equal(op, "image.list");
      return {
        images: [{
          id: "NGC1499_SHO",
          filePath: "/data/NGC1499_SHO.xisf",
          geometry: { width: 3000, height: 2000, channels: 3 },
          sample: { bits: 32, floatingPoint: true, color: true },
          astrometry: { hasSolution: true },
          views: [{ id: "NGC1499_SHO", kind: "main" }],
        }],
      };
    },
  });

  const okRes = await connectedClient.callTool({ name: "open_studio", arguments: {} });
  assert.equal(okRes.isError, undefined);
  assert.equal(okRes.structuredContent.data.mode, "studio");
  assert.equal(okRes.structuredContent.data.connected, true);
  assert.equal(okRes.structuredContent.data.activeViewId, "NGC1499_SHO");
  assert.equal(okRes.structuredContent.data.images.length, 1);

  const disconnectedClient = await connect(t, {
    async request() {
      throw new Error("PixInsight socket not found");
    },
  });
  const offRes = await disconnectedClient.callTool({ name: "open_studio", arguments: {} });
  assert.equal(offRes.isError, undefined, "open_studio must mount cleanly even when PixInsight is offline");
  assert.equal(offRes.structuredContent.data.mode, "studio");
  assert.equal(offRes.structuredContent.data.connected, false);
  assert.match(offRes.structuredContent.data.error, /socket not found/i);
});

test("bifrost_app_render dispatches native.image.render, returns base64 dataUrl, and cleans temp JPEG", async (t) => {
  const capturedPaths = [];
  const fakeJpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0xff, 0xd9]);
  const client = await connect(t, {
    identity: { operations: ["native.image.render"] },
    async request(op, args) {
      assert.equal(op, "native.image.render");
      assert.equal(args.viewId, "NGC1499");
      assert.equal(args.stf, "auto_unlinked");
      assert.deepEqual(args.rect, [100, 200, 500, 600]);
      capturedPaths.push(args.outputPath);
      await fs.writeFile(args.outputPath, fakeJpeg);
      return {
        viewId: "NGC1499",
        path: args.outputPath,
        sourceWidth: 3000,
        sourceHeight: 2000,
        cropRect: [100, 200, 500, 600],
        width: 400,
        height: 400,
        stfMode: "auto_unlinked",
        warnings: [],
      };
    },
  });

  const res = await client.callTool({
    name: "bifrost_app_render",
    arguments: { viewId: "NGC1499", stf: "auto_unlinked", rect: [100, 200, 500, 600] },
  });
  assert.equal(res.isError, undefined);
  const d = res.structuredContent.data;
  assert.equal(d.viewId, "NGC1499");
  assert.equal(d.dataUrl, `data:image/jpeg;base64,${fakeJpeg.toString("base64")}`);
  assert.equal(d.sourceWidth, 3000);
  assert.equal(d.sourceHeight, 2000);
  assert.deepEqual(d.cropRect, [100, 200, 500, 600]);
  assert.equal(d.bytes, fakeJpeg.length);
  assert.equal(capturedPaths.length, 1);
  await assert.rejects(() => fs.stat(capturedPaths[0]), /ENOENT/, "temp JPEG must be deleted immediately");
});

test("manage_plan persists processing strategy, steps, reordering, and user/agent review comments offline", async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "bifrost-plan-test-"));
  const planFile = path.join(dir, "active.json");
  const prev = process.env.BIFROST_PLAN_FILE;
  process.env.BIFROST_PLAN_FILE = planFile;
  t.after(async () => {
    if (prev === undefined) delete process.env.BIFROST_PLAN_FILE;
    else process.env.BIFROST_PLAN_FILE = prev;
    await fs.rm(dir, { recursive: true, force: true });
  });

  // Deliberately pass an offline runtime that throws on any PixInsight call: plan management must still work!
  const client = await connect(t, {
    async bind() { throw new Error("PixInsight offline"); },
    async request() { throw new Error("PixInsight offline"); },
  });

  const emptyRes = await client.callTool({ name: "manage_plan", arguments: { action: "get" } });
  assert.equal(emptyRes.isError, undefined);
  assert.equal(emptyRes.structuredContent.data.plan, null);
  assert.equal(emptyRes.structuredContent.data.summary.total, 0);

  const created = await client.callTool({
    name: "manage_plan",
    arguments: {
      action: "set",
      title: "NGC 1499 HOO Processing Plan",
      target: "NGC 1499 (California Nebula)",
      strategy: "Preserve natural dusty gradients, avoid harsh star edges, no artificial spikes.",
      activeViewId: "S6_A_cleanTL",
      steps: [
        { id: "s1", title: "Background extraction", phase: "linear", status: "done", processHint: "GraXpert" },
        { id: "s2", title: "Suppress local magenta blotches", phase: "polish", status: "pending", rationale: "Clean up minor G-channel dip near dark dust rim", targetViewId: "S6_A_cleanTL" },
      ],
    },
  });
  assert.equal(created.isError, undefined);
  assert.equal(created.structuredContent.data.plan.revision, 1);
  assert.equal(created.structuredContent.data.summary.done, 1);
  assert.equal(created.structuredContent.data.summary.total, 2);

  // Add a step dynamically, reorder, and mark status
  const added = await client.callTool({
    name: "manage_plan",
    arguments: { action: "upsert_step", stepId: "s3", title: "Boost mid-tone contrast gently", phase: "nebula", status: "in_progress" },
  });
  assert.equal(added.isError, undefined);
  assert.equal(added.structuredContent.data.created, true);

  const reordered = await client.callTool({
    name: "manage_plan",
    arguments: { action: "reorder", stepIds: ["s1", "s3", "s2"] },
  });
  assert.deepEqual(reordered.structuredContent.data.plan.steps.map((s) => s.id), ["s1", "s3", "s2"]);

  // Add plan-level & step-level user review comments, then resolve one
  const c1 = await client.callTool({
    name: "manage_plan",
    arguments: { action: "add_comment", author: "user", text: "Keep dark dust subtle and never over-sharpen." },
  });
  assert.equal(c1.isError, undefined);
  const planCommentId = c1.structuredContent.data.comment.id;

  const c2 = await client.callTool({
    name: "manage_plan",
    arguments: { action: "add_comment", author: "user", stepId: "s2", text: "Focus specifically on rect=[490,854,1595,1885]." },
  });
  assert.equal(c2.isError, undefined);
  assert.equal(c2.structuredContent.data.summary.unresolvedComments, 2);

  const resolved = await client.callTool({
    name: "manage_plan",
    arguments: { action: "resolve_comment", commentId: planCommentId, resolved: true },
  });
  assert.equal(resolved.isError, undefined);
  assert.equal(resolved.structuredContent.data.summary.unresolvedComments, 1);

  // open_studio({ tab: "plan" }) must mount offline AND carry the persisted plan + summary!
  const studioOff = await client.callTool({ name: "open_studio", arguments: { tab: "plan" } });
  assert.equal(studioOff.isError, undefined);
  assert.equal(studioOff.structuredContent.data.connected, false);
  assert.equal(studioOff.structuredContent.data.tab, "plan");
  assert.equal(studioOff.structuredContent.data.plan.title, "NGC 1499 HOO Processing Plan");
  assert.equal(studioOff.structuredContent.data.planSummary.unresolvedComments, 1);

  const cleared = await client.callTool({ name: "manage_plan", arguments: { action: "clear" } });
  assert.equal(cleared.isError, undefined);
  assert.equal(cleared.structuredContent.data.plan, null);
});

test("open_studio supports pushing multi-candidate comparison boards and preserves latest session", async (t) => {
  const client = await connect(t, {
    identity: { instanceId: 1, sessionId: "b".repeat(32), endpoint: "/tmp/bifrost-1.sock", operations: ["native.image.render"] },
    async request(op) {
      assert.equal(op, "image.list");
      return {
        images: [
          {
            id: "Branch_A",
            filePath: null,
            geometry: { width: 4016, height: 2992, channels: 3 },
            sample: { bits: 32, floatingPoint: true, color: true },
            astrometry: { hasSolution: false },
            views: [{ id: "Branch_A", kind: "main" }],
          },
          {
            id: "Branch_B",
            filePath: null,
            geometry: { width: 4016, height: 2992, channels: 3 },
            sample: { bits: 32, floatingPoint: true, color: true },
            astrometry: { hasSolution: false },
            views: [{ id: "Branch_B", kind: "main" }],
          },
        ],
      };
    },
  });

  const cmpRes = await client.callTool({
    name: "open_studio",
    arguments: {
      comparisonTitle: "NGC 1499 Palette Comparison",
      comparisonPrompt: "Pick your preferred color direction or request tweaks.",
      stf: "asis",
      rect: [400, 400, 1600, 1400],
      candidates: [
        { viewId: "Branch_A", label: "Warm Copper", summary: "Natural copper highlights", badge: "Recommended" },
        { viewId: "Branch_B", label: "Frost Gold", summary: "Crisp white clouds with mist gold" },
        { viewId: "Missing_C", label: "Missing Branch" },
      ],
    },
  });
  assert.equal(cmpRes.isError, undefined);
  const d = cmpRes.structuredContent.data;
  assert.equal(d.tab, "compare", "open_studio should default to 'compare' tab when candidates are provided");
  assert.equal(d.activeViewId, "Branch_A");
  assert.equal(d.compareViewId, "Branch_B");
  assert.equal(d.comparison.title, "NGC 1499 Palette Comparison");
  assert.deepEqual(d.comparison.rect, [400, 400, 1600, 1400]);
  assert.equal(d.comparison.candidates.length, 3);
  assert.equal(d.comparison.candidates[0].exists, true);
  assert.equal(d.comparison.candidates[0].width, 4016);
  assert.equal(d.comparison.candidates[2].exists, false);

  // Subsequent empty open_studio({}) launch still retains the latest comparison board.
  const reopened = await client.callTool({ name: "open_studio", arguments: {} });
  assert.equal(reopened.isError, undefined);
  assert.equal(reopened.structuredContent.data.comparison.title, "NGC 1499 Palette Comparison");
});

test("open_studio supports AI teaching annotations, inspection overlays, dual density, and unified versions drawer", async (t) => {
  const client = await connect(t, {
    identity: { instanceId: 1, sessionId: "c".repeat(32), endpoint: "/tmp/bifrost-1.sock", operations: ["native.image.render"] },
    async request() {
      return {
        images: [{
          id: "S6_D_FrostMist_Sun",
          filePath: null,
          geometry: { width: 4016, height: 2992, channels: 3 },
          sample: { bits: 32, floatingPoint: true, color: true },
          astrometry: { hasSolution: true },
          views: [{ id: "S6_D_FrostMist_Sun", kind: "main" }],
        }],
      };
    },
  });

  const teachRes = await client.callTool({
    name: "open_studio",
    arguments: {
      viewId: "S6_D_FrostMist_Sun",
      stf: "asis",
      inspectMode: "clipping",
      density: "guided",
      drawer: "views",
      rect: [1200, 800, 2600, 1800],
      annotations: [
        { label: "Bright Ridge", note: "Watch highlight headroom here.", kind: "issue", x: 2100, y: 1120 },
        { label: "Faint OIII Zone", note: "Blue channel holds soft wispy signal.", kind: "info", rect: [1300, 900, 1900, 1400] },
      ],
    },
  });
  assert.equal(teachRes.isError, undefined);
  const d = teachRes.structuredContent.data;
  assert.equal(d.tab, "viewer");
  assert.equal(d.drawer, "versions", "legacy 'views' drawer should normalize to unified 'versions' drawer");
  assert.equal(d.inspectMode, "clipping");
  assert.equal(d.density, "guided");
  assert.deepEqual(d.focusRect, [1200, 800, 2600, 1800]);
  assert.equal(d.annotations.length, 2);
  assert.equal(d.annotations[0].id, "ann_1");
  assert.equal(d.annotations[0].kind, "issue");
  assert.deepEqual(d.annotations[1].rect, [1300, 900, 1900, 1400]);
});

test("manage_plan persists teaching verifyTip, quantitative targetMetrics, and beforeViewId fields", async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "bifrost-plan-teach-"));
  const planFile = path.join(dir, "active.json");
  const prev = process.env.BIFROST_PLAN_FILE;
  process.env.BIFROST_PLAN_FILE = planFile;
  t.after(async () => {
    if (prev === undefined) delete process.env.BIFROST_PLAN_FILE;
    else process.env.BIFROST_PLAN_FILE = prev;
    await fs.rm(dir, { recursive: true, force: true });
  });

  const client = await connect(t, {
    async bind() { throw new Error("offline"); },
    async request() { throw new Error("offline"); },
  });

  const setRes = await client.callTool({
    name: "manage_plan",
    arguments: {
      action: "set",
      title: "Teaching + Quantitative Plan",
      steps: [{
        id: "st1",
        title: "GHS Primary Stretch",
        phase: "stretch",
        status: "done",
        rationale: "Expand mid-tone nebula structure while protecting bright ridges.",
        verifyTip: "Zoom to 1:1 on the ionization ridge and toggle Clipping overlay.",
        targetMetrics: "Highlight clip < 0.1%, BG median ~0.10",
        targetViewId: "S6_D_FrostMist_Sun",
        beforeViewId: "S6_A_cleanTL",
      }],
    },
  });
  assert.equal(setRes.isError, undefined);
  const st = setRes.structuredContent.data.plan.steps[0];
  assert.equal(st.verifyTip, "Zoom to 1:1 on the ionization ridge and toggle Clipping overlay.");
  assert.equal(st.targetMetrics, "Highlight clip < 0.1%, BG median ~0.10");
  assert.equal(st.beforeViewId, "S6_A_cleanTL");

  const updated = await client.callTool({
    name: "manage_plan",
    arguments: {
      action: "upsert_step",
      stepId: "st1",
      targetMetrics: "Highlight clip < 0.05%",
    },
  });
  assert.equal(updated.isError, undefined);
  assert.equal(updated.structuredContent.data.step.targetMetrics, "Highlight clip < 0.05%");
  assert.equal(updated.structuredContent.data.step.beforeViewId, "S6_A_cleanTL");
});

test("open_studio exposes host capability descriptor and loads non-host reference/temp media offline", async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "bifrost-media-test-"));
  const refPath = path.join(dir, "ref_nebula.jpg");
  const badPath = path.join(dir, "secret.txt");
  const fakeJpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0xff, 0xd9]);
  await fs.writeFile(refPath, fakeJpeg);
  await fs.writeFile(badPath, "not an image", "utf8");
  t.after(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });

  // Offline host: non-host media must still load cleanly with host metadata!
  const client = await connect(t, {
    async request() { throw new Error("host offline"); },
  });

  const mediaRes = await client.callTool({
    name: "open_studio",
    arguments: {
      media: [{ id: "ref_1", label: "NGC 1499 Reference", path: refPath, kind: "reference", note: "Target color balance" }],
      activeMediaId: "ref_1",
    },
  });
  assert.equal(mediaRes.isError, undefined);
  const d = mediaRes.structuredContent.data;
  assert.equal(d.host.engine, "pixinsight");
  assert.equal(d.host.displayName, "PixInsight");
  assert.equal(d.host.capabilities.previews, true);
  assert.equal(d.host.capabilities.history, true);
  assert.equal(d.activeMediaId, "ref_1");
  assert.equal(d.media.length, 1);
  assert.equal(d.media[0].label, "NGC 1499 Reference");
  assert.equal(d.media[0].dataUrl, `data:image/jpeg;base64,${fakeJpeg.toString("base64")}`);

  // Unsupported extensions must be rejected cleanly
  const badRes = await client.callTool({
    name: "open_studio",
    arguments: { media: [{ label: "Bad", path: badPath }] },
  });
  assert.equal(badRes.isError, true);

  // Passing media: [] clears session media
  const clearRes = await client.callTool({ name: "open_studio", arguments: { media: [] } });
  assert.equal(clearRes.isError, undefined);
  assert.equal(clearRes.structuredContent.data.media.length, 0);
});

test("bifrost_app_render(saveCapture=true) persists native and client ROI screenshots as readable bifrost://roi resources", async (t) => {
  const fakeJpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0xff, 0xd9]);
  const fakeClientJpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x42, 0x49, 0x46, 0x52, 0x00, 0x02, 0xff, 0xd9]);
  const createdFiles = [];
  t.after(async () => {
    for (const p of createdFiles) {
      try { await fs.unlink(p); } catch {}
    }
  });

  // 1) Host native render with saveCapture=true
  const client = await connect(t, {
    identity: { operations: ["native.image.render"] },
    async request(op, args) {
      assert.equal(op, "native.image.render");
      await fs.writeFile(args.outputPath, fakeJpeg);
      return {
        viewId: "S6_D_FrostMist_Sun",
        path: args.outputPath,
        sourceWidth: 4016,
        sourceHeight: 2992,
        cropRect: [120, 240, 920, 1094],
        width: 800,
        height: 854,
        stfMode: "asis",
        warnings: [],
      };
    },
  });

  const nativeRes = await client.callTool({
    name: "bifrost_app_render",
    arguments: {
      viewId: "S6_D_FrostMist_Sun",
      stf: "asis",
      rect: [120, 240, 920, 1094],
      saveCapture: true,
    },
  });
  assert.equal(nativeRes.isError, undefined);
  const nd = nativeRes.structuredContent.data;
  assert.match(nd.captureUri, /^bifrost:\/\/roi\/S6_D_FrostMist_Sun_800x854_[a-f0-9]+\.jpg$/);
  assert.ok(nd.captureFilePath);
  createdFiles.push(nd.captureFilePath);
  const diskBytes = await fs.readFile(nd.captureFilePath);
  assert.deepEqual(diskBytes, fakeJpeg);

  const readNative = await client.readResource({ uri: nd.captureUri });
  assert.equal(readNative.contents.length, 1);
  assert.equal(readNative.contents[0].mimeType, "image/jpeg");
  assert.equal(readNative.contents[0].blob, fakeJpeg.toString("base64"));

  // 2) Client-cropped dataUrl (works even when host runtime is completely offline!)
  const offlineClient = await connect(t, {
    async bind() { throw new Error("host offline"); },
    async request() { throw new Error("host offline"); },
  });
  const clientRes = await offlineClient.callTool({
    name: "bifrost_app_render",
    arguments: {
      viewId: "External_Ref",
      rect: [10, 20, 410, 320],
      saveCapture: true,
      clientDataUrl: `data:image/jpeg;base64,${fakeClientJpeg.toString("base64")}`,
      captureWidth: 400,
      captureHeight: 300,
    },
  });
  assert.equal(clientRes.isError, undefined);
  const cd = clientRes.structuredContent.data;
  assert.match(cd.captureUri, /^bifrost:\/\/roi\/External_Ref_400x300_[a-f0-9]+\.jpg$/);
  createdFiles.push(cd.captureFilePath);

  const readClient = await offlineClient.readResource({ uri: cd.captureUri });
  assert.equal(readClient.contents.length, 1);
  assert.equal(readClient.contents[0].mimeType, "image/jpeg");
  assert.equal(readClient.contents[0].blob, fakeClientJpeg.toString("base64"));
});
