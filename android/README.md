# Halftone for Android

A native version of [Halftone](../README.md) for Android phones and tablets, written in Kotlin. It is being built in steps. So far there is the editing engine; the app itself comes next, so there is nothing to install yet.

## What's where

| Folder | Contents |
|---|---|
| `core/` | The editing engine: documents, layers, compositing, brushes, selections, transforms, filters, undo, and the `.halftone` and PSD formats |

`core` is plain Kotlin with no Android code and no libraries, so it builds and tests on any computer with Java 17 or later.

| File | Contents |
|---|---|
| `Pixels.kt`, `Parallel.kt` | Images and masks, and working on their rows in parallel |
| `Model.kt`, `Document.kt` | Layers and their settings, the document, undo history |
| `Composite.kt`, `Styles.kt`, `Adjust.kt` | Drawing the document: blend modes, layer effects, adjustments |
| `DocOps.kt`, `Selection.kt`, `Brush.kt`, `Filters.kt`, `Resample.kt` | The editing commands |
| `Project.kt`, `Json.kt`, `PsdReader.kt`, `PsdWriter.kt` | File formats |

## Memory

One 24-megapixel layer takes 96 MB, and Android gives an app a few hundred MB of heap at most. So the pixels of an image live outside the heap, in memory from `PixelMemory`, and are worked on a few rows at a time. The tests run in a 256 MB heap, and `LargePhotoTest` prints the time and memory of common edits on a photo that size.

## What the app supplies

- `PixelMemory.source`: where pixels are stored. The default counts against the heap on Android, so the app needs its own.
- `Doc.vectors`: draws text and shapes.
- `ImageCodec`: reads and writes PNG for project files.

## Tests

`./gradlew :core:test` runs all of them. Some compare the engine with results from the web editor, which are shared with the iOS engine; `scripts/ios-fixtures.mjs` makes those results again after the web editor changes.
