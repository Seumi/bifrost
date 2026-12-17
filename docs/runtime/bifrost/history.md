# History Positions and Checkpoints

## Official Host Contract

PJSR `View.historyIndex` is a writable `uint` property. Reading it returns the current position among applied processes; assigning to it triggers undo/redo to move to the specified state. `View.canGoBackward` and `View.canGoForward` report whether navigation is possible.

`View.uniqueId` remains invariant across a view's lifetime even if the view is renamed; `View.fullId` is the name usable for explicit addressing. `View.viewById()` returns `null` when the target is not found.

Basis: the official PixInsight SDK PJSR reference for `View`, entries `historyIndex`, `uniqueId`, `fullId`, and `viewById`. Because no confirmed API exposes total history length, Bifrost neither guesses nor returns `historyLength`.

## Operations

- `history.describe {viewId}`: returns the full identifier, lifetime `uniqueId`, current position, and `canUndo`/`canRedo`.
- `history.list {viewId,offset?,limit?,sourceLimit?}`: reads the current `view.processing` container with pagination (defaults: 10 entries, up to 4096 source characters per entry), returning `processId`, `containerIndex`, native source code, and truncation flags. Reading does not move history. Container indices are not equal to undo positions; this operation does not claim to enumerate redo branches or restore overwritten branches.
- `history.seek {viewId,position}`: `position` is a `uint32`. Assigns on the explicit view and re-reads to verify. Previews are never converted into main views or active windows.
- The host may throw an error or fail to reach the target position; in that case the operation returns failure and must not claim success or zero side effects. Same-position requests report `moved=false`.

## In-Session Checkpoints

`history.checkpoint {viewId}` returns:

```json
{
  "checkpoint": {
    "kind": "history-position",
    "sessionId": "0123456789abcdef0123456789abcdef",
    "viewId": "image",
    "viewUniqueId": "host-generated lifetime identifier",
    "position": 3
  },
  "pixelSnapshot": false,
  "branchVerified": false
}
```

This is a history-position bookmark held by the caller, requiring no JS global state to persist across `EvaluateScript` calls.

`history.restore {checkpoint}` validates the session, relocates the view across open windows and previews by `uniqueId`, and then seeks to the recorded position. Renaming preserves usability; closing a view and recreating one with the same name is a new lifetime and cannot inherit the bookmark. Once a view or preview is deleted or the service restarts, the bookmark cannot apply to a replacement object.

## Not a Pixel Snapshot

A bookmark does not copy pixels, freeze a history branch, save history records, or act as a backup across PixInsight restarts. If new processing is applied after stepping backward, history is cleared, or the branch changes, the same history position may no longer correspond to the original data. `restore` verifies only the actual position and does not certify image contents; responses always report `pixelSnapshot=false` and `branchVerified=false`.

Persistent image copies must be created through the explicit image-save contract, never impersonated by a history integer or hidden window. Callers requiring content consistency must save and verify the image separately.
