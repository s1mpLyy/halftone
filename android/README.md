# Halftone for Android

A native version of [Halftone](../README.md) for Android phones and tablets, written in Kotlin with Jetpack Compose. It runs on Android 10 and later.

It is being built in steps. This first version opens photos, PSD files and `.halftone` projects, and has presets, adjustments, filters, crop and straighten, layers with blend modes and groups, undo history, and export to PNG, JPEG, PSD and `.halftone`. Selections, painting, retouching, text, shapes, masks and layer effects come next; files that already have them open and look right.

## Build it

You need Java 21 and the [Android SDK](https://developer.android.com/studio). Open this folder in Android Studio, or:

```bash
./gradlew :app:installDebug      # on a connected phone or emulator
./gradlew :app:assembleRelease   # app/build/outputs/apk/release/app-release.apk
```

A release build is signed with your computer's debug key unless you pass `-Phalftone.keystore=<file>` and `-Phalftone.keystore.password=<password>` for a key named `halftone`. Android only installs an update over an app signed with the same key.

## What's where

| Folder | Contents |
|---|---|
| `app/` | The app: screens, canvas, opening and exporting |
| `core/` | The editing engine: documents, layers, compositing, brushes, selections, transforms, filters, undo, and the `.halftone` and PSD formats |

`core` is plain Kotlin with no Android code and no libraries, so it builds and tests on any computer with Java 17 or later.

| File | Contents |
|---|---|
| `Pixels.kt`, `Parallel.kt` | Images and masks, and working on their rows in parallel |
| `Model.kt`, `Document.kt` | Layers and their settings, the document, undo history |
| `Composite.kt`, `Styles.kt`, `Adjust.kt` | Drawing the document: blend modes, layer effects, adjustments |
| `DocOps.kt`, `Selection.kt`, `Brush.kt`, `Filters.kt`, `Resample.kt` | The editing commands |
| `Preset.kt` | Ready-made and saved looks. The ready-made ones are in the iOS engine's `Resources/presets.json`, which both apps read |
| `Project.kt`, `Json.kt`, `PsdReader.kt`, `PsdWriter.kt` | File formats |

The app, in `app/src/main/kotlin/dev/hamzawi/halftone`:

| File | Contents |
|---|---|
| `AppModel.kt`, `MainActivity.kt` | What the app shows: the home page or a project; opening files |
| `home/` | The home page and the projects in the app's storage |
| `editor/EditorModel.kt` | The open document, background work, saving |
| `editor/Sessions.kt` | Edits with a live preview: adjustments, filters, crop |
| `editor/Presets.kt` | Choosing, previewing and saving presets |
| `editor/*.kt` | The editor's bars, panels and sheets |
| `canvas/CanvasView.kt` | Draws the picture and handles zooming, panning and taps with several fingers |
| `io/` | Pixel memory, reading and writing images, drawing text and shapes |

The document belongs to the main thread. Slow edits run on one background job while `EditorModel.busy` is true, and nothing else touches the document until it ends.

## Drawing

The canvas is made of 512-pixel tiles. When the picture is shown smaller than it is, tiles are drawn from halved copies of the layers (`Mips.kt`), so moving a slider costs about as much on a 24-megapixel photo as on a small one, and no full-size result is kept.

## Memory

One 24-megapixel layer takes 96 MB, and Android gives an app a few hundred MB of heap at most. So the pixels of an image live outside the heap, in memory from `PixelMemory`, and are worked on a few rows at a time. The tests run in a 256 MB heap, and `LargePhotoTest` prints the time and memory of common edits on a photo that size.

## What the app supplies

- `PixelMemory.source`: where pixels are stored. The default counts against the heap on Android, so the app needs its own.
- `Doc.vectors`: draws text and shapes.
- `ImageCodec`: reads and writes PNG for project files.

## Tests

`./gradlew :core:test` tests the engine. Some tests compare it with results from the web editor, which are shared with the iOS engine; `scripts/ios-fixtures.mjs` makes those results again after the web editor changes.

`./gradlew :app:connectedDebugAndroidTest` uses the app on a connected phone or emulator and takes screenshots. `scripts/check-release.py` does a short tour of the release build, which is shrunk and could lose code that the tests' build has. GitHub runs all of this on Android 10 and 17 and keeps the screenshots and the speed measurements with each run.
