# Official Constraints and Evidence Boundaries

## Official Facts

- [PCL Module Entry Points](https://pixinsight.com/developer/pcl/doc/html/group__module__entry__points.html): use the official entry points and installation modes; query/verification modes do not start the Bifrost service.
- [MetaModule](https://pixinsight.com/developer/pcl/doc/html/classpcl_1_1MetaModule.html): `Name` must be a unique valid C identifier (`Bifrost` is valid); `Version` uses the `PCL_MODULE_VERSION` format rather than plain SemVer.
- The same official `MetaModule` documentation specifies that `EvaluateScript` may only be called on the root thread and that the core script engine is non-reentrant; background-thread calls throw an `Error`.
- [Timer](https://pixinsight.com/developer/pcl/doc/html/classpcl_1_1Timer.html): events depend on the main-thread event loop and cannot make a script occupying the main thread asynchronous automatically.
- `MetaProcess` describes a process, `ProcessImplementation` implements instance behavior, and `ProcessInterface` handles the UI. GUI elements are created on demand.
- Official PJSR `Runtime`/`StarDetector` documentation confirms V8 in PixInsight 1.9.4+ Lockhart (with native Apple Silicon `arm64` on macOS), while PixInsight 1.9.2–1.9.3 runs SpiderMonkey 24 (ES5, Intel `x86_64` / Rosetta 2 on macOS). Neither engine is Node and neither automatically provides Node APIs or identical async semantics; Bifrost's embedded runtime and MCP PJSR helpers stay strictly ES5-compatible across all tracks.
- [CodeSigning](https://pixinsight.com/doc/docs/CodeSigning/CodeSigning.html#lbl_module_signatures): module distribution requires a valid signature and a colocated `.xsgn` file, and binaries follow the `<Id>-pxm` naming convention.

## Not Guaranteed by Official Documentation

- No promise was found that `EvaluateScript` retains globals, functions, or compilation caches across invocations; Bifrost does not depend on a resident JS context.
- `CoreApplication.modules` is not confirmed as a public PJSR API; Bifrost provides its own identity from native metadata.
- Controlled pixel-parallel examples in PCL must not be extrapolated to mean that all image APIs can run on background threads.

## Boundaries Requiring Live-Host Verification

Module query/registration modes, on-demand `Timer` construction, completion values of nested `eval`, resource cleanup, and per-platform installation directories all require live-host acceptance testing and cannot be substituted by Node mocks or compilation results.

Bifrost builds do not sign, install, or launch PixInsight; signing and release have independent authorization and acceptance gates. A custom signing tool cannot claim official recognition solely because its algorithms match.

## Our Design Choices

The spool, capability registry, state machine, single-operation dispatcher, strict TypeScript, RAII, and directory layout are Bifrost engineering choices and are not claimed to be mandated by PixInsight. Version-lock checks are read-only; only explicit update commands may modify the lock.
