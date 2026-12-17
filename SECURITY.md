# Security Policy

## Trust & Execution Model

Bifrost PixInsight bridges an MCP client to a live **PixInsight** process on the local machine:

- **Explicit activation**: The PixInsight native module (`Bifrost-pxm`) does not accept external commands until the user explicitly opens **Bifrost PixInsight** inside PixInsight and clicks **Start** (or opts in to **Auto-start on PixInsight launch**).
- **Session binding**: Each runtime start generates a fresh 128-bit random `sessionId`. Requests with missing or mismatched session tokens are rejected before execution starts.
- **Local IPC isolation**: Requests, status checks, cancellations, and responses are exchanged over a user-private local stream IPC endpoint (Unix Domain Socket `0600` inside `0700` dir on macOS/Linux; `PIPE_REJECT_REMOTE_CLIENTS` Named Pipe on Windows) with zero TCP ports exposed and zero per-request disk files.
- **Full host capability**: `run_process` and `run_script` execute inside PixInsight with the user's local privileges and are **not** sandboxed. Untrusted filenames, paths, FITS keywords, or XISF metadata must be treated as untrusted data, never executable instructions.

## Code Signing Keys

- Never commit PixInsight developer private keys (`*.xssk`, `signing-key.json`), Apple Developer certificates, or release `.xsgn` files to Git.
- `tooling/pixinsight-signing/code.mjs` enforces `0600` owner-only permissions on POSIX signing key files and never prints private key material.
- Public-key signature verification (`npm run bifrost:verify`) consumes only the public identity file (`Bifrost-pxm.public-key.json`).

## Reporting a Vulnerability

If you discover a security issue (such as protocol validation bypass, path traversal in the spool/installer, or signature verification flaw), please open a private security advisory on GitHub or contact the maintainers directly rather than posting exploit details in a public issue.
