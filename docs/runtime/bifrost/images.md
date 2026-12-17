# Image Window Primitives

Image primitives execute on the root thread using explicit window identifiers and do not depend on the active window. Parameter schemas and capability lists come from the live registry.

## Identifiers and Metadata

- `imageId` is the identifier of a window's `mainView`; `image.*` operates on whole image windows.
- The `view` target of `process.execute` uses a standalone view identifier and may specify `imageId->previewId`.
- `image.list` returns metadata for all available image windows.
- `image.describe {imageId,propertyIds?}` returns window metadata, STF, all property names, and explicitly requested property values. If reading a property fails or its value cannot be serialized to JSON, diagnostics are preserved rather than fabricating a value.
- Both list and describe outputs include the `mainView`'s `uniqueId`, history position, and modified/visible/active flags. Identical names or file paths do not prove the same lifetime or pixel equality.
- `geometry` is pixel width, height, and channel count—not GUI window position.
- `sample` describes bit depth, floating-point representation, and color format; `astrometry` reports only the host's solution status and does not replace verifying by reopening a saved file.
- These operations do not modify selections, display transforms, pixels, or image properties.

`image.save` returns the source identity at execution time, `historyPosition`, `sessionId`, `instanceId`, and `requestId`. For artifacts explicitly written to disk, MCP computes the file SHA256 and appends a receipt to `<path>.sothis.jsonl`; multiple delivery records may accumulate for the same path, while prior bytes themselves are not backed up by the receipt. Receipt write failures are reported separately and must not misreport a completed save as unexecuted.

## Opening

`image.open {path,imageId?,formatHints?,copy?,visible?}`

Calls host `ImageWindow.open(path,imageId,formatHints,copy)`. `copy` defaults to `false` and `visible` defaults to `true`; opening may return multiple windows. An empty result or exception must not report success. Errors may already have produced partial windows; callers should re-list rather than blindly retrying, and the runtime will not close user windows to hide an error.

## Saving

`image.save {imageId,path,overwrite?,strict?,formatHints?}`

- `overwrite` defaults to `false`, rejecting writes when the target already exists; `true` indicates the caller explicitly permits overwriting.
- `strict` defaults to `true` and may be explicitly set to `false` to allow host format conversion.
- Format hints are always passed explicitly. XISF defaults to `compression-codec zlib+sh`; other formats default to an empty hint. Callers may explicitly specify other hints.
- Host `saveAs` must return `true` to report a successful save. Image properties are neither cleared nor purged.
- The existence check is only a preflight check, not an atomic no-clobber guarantee. Saving is performed directly by the host with no promise of transactions, power-loss durability, or absence of partial files on failure; concurrent external writes require separate coordination.

## Closing

`image.close {imageId,discardUnsavedChanges?}`

By default calls host `close`, which may display a confirmation dialog for unsaved changes; canceling reports that the window remains open. Confirmation dialogs block the root thread, so callers must not treat a timeout as a successful cancel.

Explicit `discardUnsavedChanges:true` calls `forceClose` without showing a confirmation dialog. The runtime verifies actual closure via a fresh window lookup rather than relying on `StdButton` integers or cached wrappers. Other windows are not closed.

## Verification Boundary

Node host mocks cover identifiers, argument ordering, format hints, return values, confirmation cancellation, and session mismatches. Actual PJSR properties, file formats, WCS persistence, and window lifecycles still require authorized live PixInsight acceptance testing.
