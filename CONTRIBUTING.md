# Contributing to Bifrost PixInsight

Thank you for your interest in contributing to **Bifrost PixInsight**!

## Development Prerequisites

- **Node.js 22+** and `npm`
- **For native C++20 runtime work (`runtime/bifrost/`)**:
  - CMake 3.22+
  - C++20 compiler (Xcode Command Line Tools on macOS, Visual Studio 2022 on Windows, or GCC/Clang on Linux)
  - PixInsight Class Library (PCL) SDK headers and static `libPCL` libraries (see [docs/runtime/bifrost/installation.md](docs/runtime/bifrost/installation.md))

## Local Setup

```bash
git clone https://github.com/Seumi/bifrost.git
cd bifrost
npm install
npm run build
npm test
```

## Architecture & Conventions

Before making changes, please review [AGENTS.md](AGENTS.md) and, if touching the PixInsight runtime, [runtime/bifrost/AGENTS.md](runtime/bifrost/AGENTS.md):

- Keep workspace dependencies strictly layered: `packages/contracts` → `packages/engine` → `apps/mcp-server`.
- Keep `runtime/bifrost/` independent of Node.js and `packages/`.
- Write all code comments, commit messages, tests, and documentation in clear English.
- Keep MCP input schemas flat (no `prefixItems` or tuple arrays) so strict MCP clients never drop tool parameters.
- Update [knowledge/facts.md](knowledge/facts.md) only with behavior verified against a real PixInsight installation, and sync it with `npm run skill:sync`.

## Running Checks Before Opening a PR

```bash
npm run build
npm run check:boundaries
npm test
npm run test:package -- --offline
npm run bifrost:check
npm run bifrost:test
```

If you modified files under `runtime/bifrost/`, also run:

```bash
npm run bifrost:version
npm run bifrost:build
```

## Signing Policy

Do **not** commit private signing keys (`*.xssk`, `signing-key.json`), `.xsgn` files, or compiled binaries (`runtime/bifrost/build/`). Code signing and `.xsgn` generation are performed strictly at local test or release time.
