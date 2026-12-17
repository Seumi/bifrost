# Bifrost Development Entry Point

Bifrost is a standalone PixInsight runtime. Read `../../docs/runtime/bifrost/README.md` and `../../docs/runtime/bifrost/protocol.md` first.

## Authoritative Boundaries

- `native/core/`: Spool storage, instance mutual exclusion, and scheduling state machine with zero PCL dependencies; must not access images or GUI.
- `native/host/`: PCL lifecycle, root-thread `Timer`, and script execution boundary.
- `native/module/`: Official PixInsight module, process, and interface. Must not construct `Timer`/GUI objects during module registration; opening the interface must not auto-start the service.
- `scripts/`: Single source of truth for the Bifrost protocol, validation, dispatching, and primitives; must not import engine or Node APIs.
- `manifest.json`: Single source of truth for module metadata. Protocol and capabilities are defined in scripts rather than duplicated as a second set of constants.
- `../../tooling/bifrost/`: Cross-platform Node build tooling. Generated outputs must only go into `build/`.
- `../../tests/bifrost/`: PI-free tests. Live-host runs, signing, and installation each require explicit separate approval.

## Invariants

1. Design Bifrost around host and execution responsibilities; integrations and tools consume its versioned protocol rather than defining runtime internals in reverse.
2. `process.execute` must support any installed process; `script.evaluate` must retain arbitrary PJSR capability. Do not add product allowlists or policy blocks.
3. One instance has at most one consumer and one active PI operation at a time. Timers cannot make long-running scripts asynchronous, and `EvaluateScript` must only run on the root thread.
4. Dispatch only after claiming. Orphaned requests left behind by a crash must never be replayed automatically. `UNKNOWN_OUTCOME` only indicates an uncertain result and must not deadlock subsequent operations.
5. Client timeout does not imply cancellation; do not dispatch the next item concurrently before the active call returns.
6. Do not assume JS globals persist across `EvaluateScript` invocations. Always execute a self-contained V8 bundle with no Node dependencies.
7. Parse command payloads as JSON data; write responses via controlled receipts and never trust the completion value of an `EvaluateScript` call containing nested `eval`.
8. Build, test, and version checks must not mutate tracked lockfiles. Explicit lock/version update steps must remain separate from generation steps.
9. Use a single Node/CMake entry point across all three platforms; derive paths from environment, host, or configuration. Never hardcode maintainer-specific paths in source files.
10. Preserve existing workspace edits; do not commit or clean the working tree. Integration releases require an independent acceptance gate.

## Style

Use C++20 with clear ownership, RAII, explicit state machines, and focused single-responsibility files; confine PCL usage to the host boundary. Write scripts in strict TypeScript with PJSR type declarations at the host boundary and no Node types. Write explanatory comments, identifiers, and machine-readable error codes in English. Generated code is not source and must not be edited by hand. Do not treat source-text matching tests as behavioral execution tests.

## Verification Entry Points

- `npm run bifrost:check`: Read-only type check and version-lock verification.
- `npm run bifrost:test`: PI-free script/protocol tests and C++ core tests.
- `npm run bifrost:build`: Builds the module without OS codesign, PI signing, installation, or launch.
- `npm run bifrost:sign`: Performs OS codesign + PI developer signing and writes public identity metadata; requires local keys and does not install.
- `npm run bifrost:verify`: Verifies module bytes and signatures using public keys only.
- `npm run bifrost:install`: Installs the signed module into the PI modules directory via OS authorization; PI must be closed.
- `npm run bifrost:probe` / `bifrost:smoke`: Read-only probe / temporary synthetic-image end-to-end verification (never committed, never touches user images).
- `npm test`: Existing system tests and added Node regressions.

The signing key defaults to `PI_SIGN_KEY_FILE` (default path `~/.sothis/signing/key.json`); CI uses `PI_SIGN_KEY` + `PI_SIGN_DEVELOPER_ID`. Never print or commit key contents, and never pass passwords from chat into commands.

Implementation status of the entry points above is governed by the root `package.json` and build outputs; do not claim acceptance based on this file alone.
