# Bifrost

Bifrost is an independent PixInsight runtime providing a versioned protocol, root-thread execution, and recoverable command delivery. Integrations, tooling, and skills consume its capabilities through its public contracts without dictating the runtime's internal structure.

## Module Boundaries

| Location | Responsibility | Forbidden Dependencies |
| --- | --- | --- |
| `runtime/bifrost/native/core/` | Spool, single-consumer mutex, claiming & recovery, synchronous dispatch | PCL, images, GUI |
| `runtime/bifrost/native/host/` | Root-thread dispatch, `EvaluateScript`, host identity | MCP, knowledge base, recipes |
| `runtime/bifrost/native/module/` | `MetaModule`/`MetaProcess`/`ProcessImplementation`/`ProcessInterface` | Business policies |
| `runtime/bifrost/scripts/` | Protocol, validation, dispatch, generic process/script and image primitives | Node, engine |
| `tooling/bifrost/` | SDK paths, version checks, bundle and native builds | Silently modifying source during install |

See [protocol.md](protocol.md) for the protocol, [official-constraints.md](official-constraints.md) for official constraints, [images.md](images.md) for image window contracts, [history.md](history.md) for history and checkpoint contracts, [installation.md](installation.md) for installation and activation, and [verification.md](verification.md) for the actual verification scope. See [Bifrost AGENTS](../../../runtime/bifrost/AGENTS.md) for the source entry point.

## Design Decisions

- File spool is the initial transport rather than building a speculative network plugin framework. The dependency boundary between `core` and the executor allows replacing the implementation in the future.
- Single consumer per instance and single operation on the root thread. The UI only controls the service and owns no protocol-handling logic.
- Each startup generates a distinct `sessionId`; apart from identity discovery, every request must bind to the current startup cycle. A mismatch rejects only that request and does not restrict generic execution capabilities.
- Multi-file TypeScript is compiled into a self-contained V8 IIFE and emitted as a C++ header chunked on UTF-8 byte boundaries.
- Module metadata lives in the manifest; protocol and capabilities are authoritatively defined in the scripts; build outputs and version locks are strictly separated.
- The default spool resides at `~/.bifrost/instances/<instance>` in the user's home directory; `BIFROST_HOME` (or legacy `SOTHIS_BIFROST_HOME`) overrides the root directory.
- Opening the control interface does not automatically start the service; opt-in **Auto-start on PixInsight launch** is controlled via the panel checkbox (off by default). Registration and query modes do not create a `Timer` or GUI; Stop stops accepting new requests first and releases the context only after the active execution returns.
- The protocol is validated before accepting a new command, and arguments are validated before executing a primitive. Unknown operations are protocol errors, not a whitelist restricting generic processes.
- Dispatch diagnostics retain at most 4096 bytes of recent output, truncated on UTF-8 boundaries, and do not serve as a full log.
- Arbitrary script execution is a full-privilege PJSR escape hatch, not a security sandbox. Filenames, request arguments, and image metadata are treated strictly as data and must never masquerade as control instructions.

## Acceptance Gates

1. Independent specification and PCL skeleton.
2. PI-free `core` fault injection: claim window, running window, receipt delivery failure, restart, duplicate ID, consumer mutual exclusion, reentrancy guard, and Stop.
3. Real execution tests of the bundle: protocol errors, dynamic processes, arbitrary script completion values, return values, exceptions, and `finally` cleanup.
4. Native builds on Windows, Linux, and macOS; building locally on one platform does not substitute for verification on the other two.
5. Signing, installation, and live PixInsight testing only after explicit approval; type-checking, Node VM runs, and C++ mocks are not live-host evidence.
6. Building integrations and tooling against the public contracts, with independent verification of end-to-end invocation and delivery.

Stage status must be recorded by test reports—never treat "directory exists" or "build succeeded" as complete implementation. Signing, installation, PixInsight lifecycle actions, and image operations each require explicit authorization and cannot be performed implicitly by builds.
