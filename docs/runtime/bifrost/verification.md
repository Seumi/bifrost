# Bifrost Verification Status

## Current Build: 0.1.0.12 (PI-Free, 2026-09-30)

The protocol remains `bifrost/1` with 15 runtime operations. The MCP interface has been consolidated to 12 default tools plus optional critic pack, container export, and instance discovery (15 total when all are enabled), while retaining the underlying algorithms and runtime primitives. Process preflight validation is folded into parameter lookup, history queries return bookmarks, history navigation accepts a position or a bookmark, and measurements are composed on demand through `measure_image`.

- `npm test`: 225/225, 0 skipped; includes behavioral regressions for audit findings and consolidated tool entry points.
- `bifrost:check`: types, dependency boundaries, and version lock passed; `bifrost:test` Node behavior and C++ `core` scenarios passed.
- `bifrost:build`: macOS `x86_64` + `arm64` compilation and `lipo` succeeded.
- `test:package`: isolated install verified 12 default tools, 13 with a single optional tool enabled, and 15 with all enabled; Skill installation and reference consistency passed.
- Covered scenarios: rejecting empty `viewId`, side-effect-free parameter preflight, observing newly created views and partial execution failures, paginated history details, restoring measurement selections, native XPSM delegation, full STF parameter forwarding, preserving the prior target on instance-switch failure, session/view-identity checks in composite calls, fixed-region comparisons, and same-path artifact receipt ordering; also verified independent per-call explicit `instanceId`, on-demand batch execution of all seven algorithms, preserving completed results on partial measurement failure, and the merged parameter-preflight / history-bookmark entry points.

This build was not signed, installed, or run against PixInsight. Live outputs of the native XPSM serializer and the new STF invocation path, new metadata fields, and the full consolidated MCP pipeline still require live-host acceptance testing after upgrading the module; Node VM results do not substitute for live-host evidence. The updated MCP server requires runtime at least `0.1.0.11` before publishing requests. The `0.1.0.10` live-host record below does not signify acceptance of the current build.

## Live-Host Acceptance (macOS arm64, 2026-09-30)

Environment: PixInsight **1.9.5 build 1706**, PCL 2.11.0, V8 14.3 (`Runtime.v8Version`), single instance.

Signed and installed **Bifrost 0.1.0.10** (universal `x86_64` + `arm64`) through the OS-authorized flow of `tooling/bifrost/install.mjs`; on-disk bytes matched the signed build, and ownership and permissions followed the modules directory. After registration, the module was loaded by Core, and the UI displayed version `0.1.0.10` and the spool path.

Read-only probe: `runtime.describe` returned the live operations table (13 operations), `image.list` accurately reported no open images at the time, and session binding and instance identity (`instanceId`, `pid`, `sessionId`) matched Core.

End-to-end smoke test (temporary synthetic image; no user images touched):

| Step | Result |
|---|---|
| `script.evaluate` creates 64×48 synthetic window | Succeeded; returned its `imageId` and `uniqueId` |
| `image.describe` | Geometry, bit depth, and color format matched created values |
| `process.describe` (PixelMath) | Reflected parameters successfully |
| `history.checkpoint` → `process.execute` (`$T+0.1`) | Mean changed from 0.1 to 0.2 (measured 0.2000000029) |
| `history.restore` → mean | Returned to 0.1; position check passed |
| `history.seek` forward | Returned to post-process position |
| `image.save` (XISF) → `image.open` | Reopened pixels remained 0.2 |
| `image.close` | Closed own window by lifetime ID |
| Teardown | `image.list` empty, `pending` queue empty, runtime back to `idle` |

Protocol error paths were also verified: non-JSON-serializable return values returned `JSON_SERIALIZATION_FAILED` while retaining `execution: finished`, rather than falsely reporting an executed script as unexecuted.

## Previous Baseline: 0.1.0.10 (PI-Free)

- Module version: `0.1.0.10`; protocol: `bifrost/1`.
- `npm run bifrost:check`: strict TypeScript, bundle dependency boundaries, and version lock passed.
- `npm run bifrost:test`: 99 Node behavior tests and C++ `core` fault scenarios passed, 0 skipped; Release configuration retains assertions.
- `npm run bifrost:build`: macOS dual-architecture compilation and `lipo` succeeded with zero warnings on the final build.
- `npm test`: 185/185; `npm run test:package` passed, exposing 22 Bifrost-backed MCP tools after isolated installation.
- Version-lock bytes remained unchanged before and after builds and tests; version advancement can only be performed via the explicit entry point.
- Signing: after `npm run bifrost:sign`, `npm run bifrost:verify` passed using public identity; verification does not read private keys.

Behavioral coverage: non-execution on protocol/ID/session errors, dynamic construction of arbitrary processes with explicit `view`/`global` targets, parameter assignment and return values, script last-expression values and exception determinism, receipt-publication failure, consumer mutual exclusion, recovery from claimed/running states without automatic replay, duplicate requests and ID conflicts, reentrancy guard, `Stop` during execution, preserving evidence on delivery failure, quarantining invalid receipts without following symlinks, bounded UTF-8 diagnostics, installer path spoofing / symlinks / partial-commit rollback / byte verification; the MCP client additionally covers session binding, pre-publish queue timeouts, post-publish unknown outcomes, single-instance ordering, and redirect isolation. Verified facts act only as post-execution advisories and do not restrict generic process capabilities.

## Not Yet Verified

- **Windows / Linux**: `core` and module builds, installation, live loading, and processing. Three-platform CI workflows are provided but remote CI has not been run; macOS results must not be extrapolated.
- **`x86_64` slice execution**: only `arm64` in the universal binary has been loaded live; `x86_64` has only been build- and `lipo`-verified.
- **Live multi-instance**: slot isolation, concurrent execution of two instances, and per-call `instanceId` routing; covered by temporary-spool and MCP mock regressions.
- **Live crash recovery**: force-quitting PixInsight, claimed requests without receipts, and late receipts are currently covered only by C++ fault injection, not triggered on a live process.
- **Distribution pipeline**: update repository packaging, `updates.xri` signing, and installation via repository (including registration); only manual installation has been verified so far.
- **Retention and compaction**: records are currently retained permanently with no automated GC; future implementations must preserve deduplication and unknown-outcome evidence semantics.
- Standalone pixel-level checkpoints / persistent snapshots: only history-position bookmarks exist today, with semantics clarified in [history.md](history.md).

Signing, installation, and live-host operations each require separate authorization; the results above do not substitute for acceptance on other platforms.
