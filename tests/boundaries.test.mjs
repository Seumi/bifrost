import test from "node:test";
import assert from "node:assert/strict";
import { checkRepository, importViolations } from "../tooling/checks/check-boundaries.mjs";

test("Bifrost contracts cannot depend on Node, engine configuration or MCP", () => {
  const file = "packages/contracts/src/bifrost.ts";
  assert.equal(importViolations(file, "import { z } from 'zod';").length, 0);
  assert.match(importViolations(file, "import { BifrostClient } from '../../engine/src/bifrost/client.js';")[0],
    /contracts must depend/);
  assert.match(importViolations(file, "export { DEFAULT_CONFIG } from '../../engine/src/types.js';")[0],
    /contracts must depend/);
  assert.match(importViolations(file, "import { homedir } from 'node:os';")[0],
    /contracts must depend/);
});

test("application and Bifrost integration cannot reach upward into MCP presentation", () => {
  const application = "packages/engine/src/application/critic-pack.ts";
  assert.match(importViolations(application,
    "import { registerRenderTools } from '../../../../apps/mcp-server/src/tools/render.js';")[0], /must not depend on MCP/);
  assert.match(importViolations("packages/engine/src/bifrost/client.ts",
    "import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';")[0], /must not depend on MCP/);
  assert.match(importViolations(application, "import type { BifrostClient } from '../bifrost/client.js';")[0],
    /BifrostPort/);
  assert.deepEqual(importViolations(application, "import type { BifrostPort } from '../bifrost/port.js';"), []);
});

test("cross-workspace imports keep the same dependency direction", () => {
  assert.match(importViolations("packages/contracts/src/index.ts",
    "import { createServer } from '../../../apps/mcp-server/src/server.js';")[0], /contracts must depend/);
  assert.match(importViolations("packages/engine/src/application/pack.ts",
    "import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';")[0], /must not depend on MCP/);
  assert.deepEqual(importViolations("apps/mcp-server/src/server.ts",
    "import { createPack } from '../../../packages/engine/src/application/pack.js';"), []);
});

test("current source follows dependency direction", () => {
  assert.deepEqual(checkRepository(), []);
});

test("browser cannot import host/SDK even via dynamic imports or TSX", () => {
  for (const spec of ['node:fs', 'fs', 'electron', '@earendil-works/pi-coding-agent', '../../../agent-host/src/service.ts']) {
    assert.match(importViolations('apps/web/src/app/App.tsx', `import('${spec}')`)[0], /browser must not/);
  }
  assert.deepEqual(importViolations('apps/web/src/client/agent-client.ts',
    "import type { AgentStatus } from '../../../../packages/contracts/src/agent';"), []);
});
