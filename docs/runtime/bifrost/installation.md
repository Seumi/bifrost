# Installation and Activation

## Prerequisites

- A compiled **and signed** module for the same platform. Signing entry point: `npm run bifrost:sign`; public verification entry point: `npm run bifrost:verify`.
- Private keys are read only inside the signing process: `PI_SIGN_KEY_FILE` (default `~/.bifrost/signing/key.json`), or in CI via `PI_SIGN_KEY` + `PI_SIGN_DEVELOPER_ID`. Keys must never be committed, printed, or sent through chat.
- PixInsight must be closed: the installer only checks for running processes and never force-quits PixInsight; unsaved images are left to the user.

## Installation

```
npm run bifrost:install
```

The installer first runs preflight checks in the current process (platform suffix, regular files, signature and public identity, PixInsight closed), then runs a privileged helper via OS authorization. The helper **independently repeats all checks** and additionally verifies the SHA256 passed by the parent process and that the target directory is derived from configuration. Installation uses same-directory staging + backup of old files + per-file rename, restoring the old pair if any step fails; replacing two files does not claim power-loss atomicity.

Installed files: `<PI modules dir>/Bifrost-pxm.<dll|dylib|so>` and `Bifrost-pxm.xsgn`, with ownership and permissions matching the destination directory (POSIX `755`/`644`).

## Activation: Registration Required

⛔ **Simply placing the files in the modules directory will not cause PixInsight to load them.** On startup, Core loads its registered "installed modules" set; only `--default-modules` scans the directory. New modules must be registered:

**Process > Modules > Install Modules…** → Search/Browse to the PI modules directory → check `Bifrost-pxm.<ext>` → **Install**.

The standard distribution alternative is an update repository (installation via the update system registers the module automatically). For manual installation on a development machine, complete the dialog above, then restart PixInsight or reopen the Process menu to see **Process > Utilities > Bifrost**.

## Starting

Open `Process > Utilities > Bifrost` and click **Start**. The interface shows the version, status, spool path, and processed count.

- Opening the panel does not start the service automatically. Check **Auto-start on PixInsight launch** (off by default, stored in PixInsight settings) if you want Bifrost to start automatically after module load. Neither registration nor query mode creates a `Timer`.
- **Stop** stops accepting new requests first and releases the instance lock only after the active execution returns.
- Each start generates a new 128-bit `sessionId`; clients must rediscover identity and must not reuse bindings from a prior cycle.

## Verification

```
npm run bifrost:probe     # Read-only: identity, protocol, operations table, open images
npm run bifrost:smoke     # End-to-end on a temporary synthetic image: process, history, save/reopen, close
```

`smoke` creates only its own temporary window and cleans it up by lifetime ID upon completion; it never touches user images and does not delete result records. The default spool resides at `~/.bifrost/instances/<slot>` and can be overridden with `BIFROST_HOME` (or legacy `SOTHIS_BIFROST_HOME`).

## Uninstallation and Rollback

1. Click **Stop** in the panel and close PixInsight.
2. Delete `Bifrost-pxm.<ext>` and `Bifrost-pxm.xsgn` from the modules directory, and remove the registration entry in **Process > Modules > Manage Modules**.
3. To roll back to the previous version, retrieve the old pair of files from the `backupDir` printed by the installer (owned by `root`, mode `0700`, requiring elevated privileges to read), then re-register using the steps above.

The spool directory retains diagnostics and deduplication evidence and can be deleted manually; removing it does not affect module loading.
