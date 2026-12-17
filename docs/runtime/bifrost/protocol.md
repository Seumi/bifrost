# Bifrost Protocol v2

This is Bifrost's native stream IPC contract (`bifrost/2`). Communication runs over a user-private **Unix Domain Socket** (`~/.bifrost/instances/<slot>.sock`, mode `0600`) on macOS/Linux or a **Windows Named Pipe** (`\\.\pipe\bifrost-<hash>-<slot>`, `PIPE_REJECT_REMOTE_CLIENTS`) using newline-delimited JSON (NDJSON) framing with zero per-request disk I/O.

## Handshake (`hello`)

Immediately upon client connection, the server sends a single NDJSON `hello` frame describing its live identity, session, and supported operations:

```json
{
  "type": "hello",
  "protocol": "bifrost/2",
  "runtime": "Bifrost",
  "version": "0.2.0.1",
  "buildId": "...",
  "instanceId": 1,
  "pid": 12345,
  "sessionId": "0123456789abcdef0123456789abcdef",
  "state": "idle",
  "activeId": "",
  "endpoint": "/Users/user/.bifrost/instances/1.sock",
  "operations": ["runtime.describe", "script.evaluate"]
}
```

## Request

```json
{
  "type": "request",
  "protocol": "bifrost/2",
  "id": "550e8400-e29b-41d4-a716-446655440000",
  "operation": "script.evaluate",
  "sessionId": "0123456789abcdef0123456789abcdef",
  "arguments": { "code": "6 * 7" }
}
```

- `id` is 1–128 characters of ASCII letters, digits, underscores, or hyphens.
- `operation` is a domain-scoped operation name; available operations come from the runtime's live registry.
- `arguments` is a JSON object; specific fields are validated by the corresponding primitive.
- `protocol` must match `bifrost/2` exactly before executing any PixInsight side effect.
- The same `id` represents at most one execution within a session; identical duplicate requests replay the cached result without re-executing, while conflicting payloads return `ID_CONFLICT` (`execution: "not_started"`).
- Each service startup generates a fresh 128-bit random `sessionId`, delivered in the `hello` handshake and `runtime.describe`. `runtime.describe` may omit `sessionId`; all other operations must match the active `sessionId`.

## Response & Out-of-Band Control Frames

```json
{
  "type": "response",
  "protocol": "bifrost/2",
  "id": "550e8400-e29b-41d4-a716-446655440000",
  "outcome": "succeeded",
  "execution": "finished",
  "data": { "value": 42 }
}
```

- `outcome`: `succeeded`, `failed`, or `unknown`.
- `execution`: `not_started`, `started`, or `finished`.
- Out-of-band frames handled directly on the IPC I/O thread without blocking on PixInsight's main UI thread:
  - `{"type":"ping"}` → `{"type":"pong","state":"...","activeId":"...","processed":N,"clients":M}`
  - `{"type":"status","id":"...","consume":false}` → `{"type":"status_response","id":"...","state":"pending"|"running"|"completed"|"not_found","runtime":{...},"result":...}`
  - `{"type":"cancel","id":"..."}` → cancels a still-queued request before execution (`CANCELLED`, `execution: "not_started"`) or reports `cancelled: false, state: "running"` if already executing.
- Lifecycle event frame: `{"type":"event","id":"...","event":"started"}` is pushed as the root thread begins executing a request.

## Transport & Dispatch Semantics

- A static discovery descriptor `~/.bifrost/instances/<slot>.json` is written atomically **once on Start** and removed on Stop; no periodic heartbeat writes occur while idle.
- Instance slot exclusivity is enforced via an exclusive non-blocking OS lock (`flock` on POSIX, `FILE_FLAG_FIRST_PIPE_INSTANCE` on Windows).
- Native `native.*` operations bypass V8 completely; standard PJSR operations execute via in-memory `BifrostScripts.dispatchJson` with zero temporary receipt files.
- Up to 256 completed receipts are retained in memory for out-of-band `status` polling and duplicate replay; socket `EOF` notifies clients immediately upon crash or shutdown.
- Nested reentrant root-thread ticks never dispatch. `Stop` rejects queued unstarted work with `RUNTIME_STOPPING` and completes teardown as soon as any active execution returns.

The initial release retains records permanently and **does not claim unbounded throughput or automated GC**; any future retention or compaction mechanism must preserve deduplication and unknown-outcome evidence semantics. The initial release promises only tested process-crash recovery; atomic rename alone does not prove power-loss durability.

## Core Capabilities

Core operations: `runtime.describe`, `script.evaluate`, `process.describe`, `process.validate`, `process.execute`.

Image window operations: `image.list`, `image.describe`, `image.open`, `image.save`, `image.close`; see [images.md](images.md).

History operations: `history.describe`, `history.list`, `history.seek`, `history.checkpoint`, `history.restore`; see [history.md](history.md). Checkpoints are in-session history-position bookmarks, not pixel snapshots or branch certifications.

Integration layers provide higher-level tools based on declared capabilities. The operation list from `runtime.describe` comes from the live registry and never lists unimplemented capabilities.

- `process.execute` accepts any installed process class name, a parameter object, and an explicit execution target (`view` or `global`). It does not rely on the active window and imposes no process whitelist.
- `script.evaluate` executes arbitrary PJSR and returns the last expression's value; it does not treat `Console` output as the return value.
- Primitive validation, dispatch, and result construction have a single implementation. TypeScript/Node integrations must not maintain a second set of image primitives.

In `0.1.0.11`, `process.execute` returns `effects` (`created`/`closed`/`changed`), elapsed time, and request/session provenance. Execution failures also preserve observable changes and the `prepare`/`execute` phase; these observations do not prove pixel equality.
`process.validate` only constructs an instance, assigns parameters, and calls host `validate`; it does not execute and does not prove target applicability.
`process.describe` exposes value types, explicitly reporting constraints that cannot be obtained via host reflection as unknown.

Multi-step MCP workflows bind to the same instance and session; if the service restarts, subsequent requests fail before publication. Newer MCP versions check for minimum runtime version `0.1.0.11` before publishing requests to avoid silently missing these result fields on older modules.
