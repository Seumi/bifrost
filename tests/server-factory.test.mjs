import test from "node:test";
import assert from "node:assert/strict";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { BifrostClient } from "../build/bifrost/client.js";
import { createServer } from "../build/server.js";
import { startMockIpcServer } from "./helpers/mock-ipc-server.mjs";

test("server factory registers Bifrost-backed tools and keeps arbitrary scripts available", async (t) => {
  const mock = await startMockIpcServer(t);
  const bifrost = new BifrostClient({ homeDir: mock.homeDir, endpoint: mock.endpoint, defaultTimeoutMs: 1000 });
  t.after(() => bifrost.close());
  const server = createServer(bifrost);
  const client = new Client({ name: "test-client", version: "1.0.0" });
  const [serverTransport, clientTransport] = InMemoryTransport.createLinkedPair();
  t.after(async () => { await client.close(); await server.close(); });
  await server.connect(serverTransport);
  await client.connect(clientTransport);

  const { tools } = await client.listTools();
  const names = tools.map((tool) => tool.name);
  assert.deepEqual([...names].sort(), [
    "bifrost_app_render", "clone_image", "get_history", "get_process_parameters", "get_request_status",
    "inspect_image", "list_open_images", "manage_metadata", "manage_plan", "manage_previews",
    "manage_windows", "measure_image", "open_image", "open_studio", "render_view", "run_pipeline",
    "run_process", "run_script", "save_image", "seek_history", "set_mask",
    "workspace_checkpoint",
  ].sort());
  for (const tool of tools) {
    assert.ok(tool.outputSchema); assert.equal(typeof tool.annotations.readOnlyHint, "boolean");
    if (tool.name !== "manage_plan") {
      assert.ok(tool.inputSchema.properties.instanceId, `${tool.name} must support per-call routing`);
    }
  }
  for (const retired of ["snapshot", "restore", "undo", "redo", "get_full_history", "checkpoint_history", "restore_history_checkpoint", "validate_process", "use_instance"])
    assert.equal(names.includes(retired), false, `${retired} must not preserve obsolete semantics`);

  const pending = client.callTool({ name: "run_script", arguments: { code: "40 + 2" } });
  const entry = await mock.nextFrame();
  assert.equal(entry.frame.operation, "script.evaluate");
  assert.equal(entry.frame.arguments.code, "40 + 2");
  assert.equal(entry.frame.sessionId, "a".repeat(32));
  mock.respond(entry, { data: { value: 42 } });
  const result = await pending;
  assert.equal(result.isError, undefined);
  assert.equal(result.content[0].text, "42");
});

test("verified critical facts warn without narrowing generic process execution", async (t) => {
  const calls = [];
  const bifrost = {
    async request(operation, args) {
      calls.push({ operation, args });
      return { executed: true };
    },
  };
  const server = createServer(bifrost);
  const client = new Client({ name: "capability-test", version: "1.0.0" });
  const [serverTransport, clientTransport] = InMemoryTransport.createLinkedPair();
  t.after(async () => { await client.close(); await server.close(); });
  await server.connect(serverTransport);
  await client.connect(clientTransport);

  const result = await client.callTool({
    name: "run_process",
    arguments: {
      processId: "SpectrophotometricColorCalibration",
      viewId: "image",
      settings: { narrowbandMode: true },
    },
  });

  assert.equal(result.isError, undefined);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].operation, "process.execute");
  assert.deepEqual(calls[0].args.target, { kind: "view", viewId: "image" });
  assert.match(result.content[0].text, /advisory/i);
  assert.match(result.content[0].text, /spcc-narrowband-deadlock/);
});
