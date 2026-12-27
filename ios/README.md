# Halftone for iPhone and iPad

A native version of [Halftone](../README.md) for iOS and iPadOS 17 or later, written in Swift with SwiftUI and UIKit. It has no web view and no third-party code.

## Run it

1. Open `ios/Halftone.xcodeproj` in Xcode 26 or later.
2. Pick an iPhone or iPad simulator and press Run.

To run it on your own device, open the Halftone target's **Signing & Capabilities** tab and choose your team. If Xcode says the bundle identifier is taken, change it to one of your own.

## What's where

| Folder | Contents |
|---|---|
| `HalftoneCore/` | The editing engine as a Swift package: documents, layers, compositing, brushes, selections, transforms, filters, undo, and the `.halftone` and PSD formats |
| `Halftone/App` | App start, colours and the tips |
| `Halftone/Home` | The project gallery, the start screen for new people and the Tool Guide |
| `Halftone/Canvas` | Drawing, zooming and touch handling |
| `Halftone/Tools` | One small class per tool, and the edits that have their own controls (crop, transform, text, presets, adjustments, filters, liquify). `ToolID.sections` sets the order of the toolbar, the Tool Guide and the Tools menu |
| `Halftone/Editor` | Toolbar, options, layers panel, menus and sheets |
| `Halftone/IO` | Importing and exporting images, and subject detection with Apple's Vision framework |
| `HalftoneUITests/` | Tests that use the app and take screenshots |

## Gestures

| Gesture | What it does |
|---|---|
| One finger or Apple Pencil | Uses the current tool |
| Two fingers | Zooms and moves the canvas |
| Two-finger tap, three-finger tap | Undo, redo |
| Touch and hold a tool with a small triangle | Shows the tools that share its place |
| Touch and hold the picture during an adjustment or filter | Shows it without the change |
| Touch and hold one of your own presets | Renames or deletes it |
| Touch and hold a layer | Shows the commands for that layer |

With a keyboard, the tool and menu shortcuts are the usual ones (B for brush, V for move, Command-Z to undo). On iPad they are all listed in the menu bar.

## Presets

A preset is a list of adjustments. Using one adds them as layers on top of the picture, so every setting can still be changed, and the project remembers which preset it was. The ready-made ones are in `HalftoneCore/Sources/HalftoneCore/Resources/presets.json`, which the Android app reads too. The adjustments are written the way `.halftone` files write them. The presets people save are in the same format, in the app's Application Support folder.

## Projects and files

Projects are saved automatically as `.halftone` files, which you can find in the Files app under **On My iPhone, Halftone**. The web version opens the same files.

Halftone opens every image type the system can read, plus PSD. It exports PNG, JPEG, HEIC, TIFF, GIF, BMP, PDF, PSD and `.halftone`. Photos over 24 megapixels are scaled down when they are opened.

## Differences from the web version

- Rulers, snapping, and WebP and SVG export aren't here yet.
- Text and shapes are written to PSD files as pixels. Pattern overlays aren't written to them.
- Adjustments are always added as layers, so the original pixels stay unchanged.
- Finding a subject uses Apple's own on-device model, which doesn't run in the simulator.

## Tests

`swift test --package-path ios/HalftoneCore` tests the engine, on macOS or Linux. Some of these tests compare it with results from the web editor; `scripts/ios-fixtures.mjs` makes those results again after the web editor changes.

In Xcode, press Command-U to run the app tests.
