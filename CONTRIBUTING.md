# Contributing to Halftone

Thanks for your interest in Halftone. Bug reports, feature ideas, documentation fixes and pull requests are all welcome.

## Reporting bugs and asking for features

Open an issue at https://github.com/s1mplyy/halftone/issues. For a bug, please include:

- what you did, what you expected and what happened instead
- your browser and its version, and your operating system
- a small image or `.halftone`/`.psd` file that shows the problem, if it depends on the file (only share files you are allowed to share)
- anything printed in the browser's developer console

For a large change, open an issue first so we can agree on the approach before you spend time on it.

## Development setup

You need [Node.js](https://nodejs.org/) 22.12 or newer and, for the browser tests, Chrome or Chromium. The tests look for Chrome at `/usr/bin/google-chrome`; set `CHROME` to its path anywhere else (for example `CHROME="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"`).

```bash
git clone https://github.com/s1mplyy/halftone.git
cd halftone
npm install
npm run dev              # app at http://localhost:5173, no service worker
npm run typecheck        # tsc, no output on success
HALFTONE_SKIP_MODELS=1 npm run build   # production build without downloading the 178 MB ISNet model
```

The app is TypeScript and Vite with a plain DOM UI (no framework). Compositing uses Canvas 2D; adjustments and filters run in a Web Worker; the AI runs onnxruntime-web in its own worker.

## Pull requests

1. Fork the repository and create a branch from `main`.
2. Keep each pull request to one change, and describe what it changes and how you checked it.
3. Run `npm run typecheck` and `npm test`. If you touched rendering, tools, file formats or the UI, also run the browser tests (below) for the area you changed.
4. Add or update a check in `e2e/` or `test/` for bug fixes and new features where you can.
5. If you add, remove or upgrade a dependency, run `npm run notices` to regenerate `THIRD_PARTY_NOTICES.md`, and only add dependencies with a license compatible with MIT.

Every pull request runs the type check, unit tests, build and the browser tests on GitHub Actions (`.github/workflows/ci.yml`), plus a CodeQL security scan. The long QA suite (`e2e/qa.mjs`, about 12 minutes) runs after merges to `main` and weekly instead, so for larger changes run it yourself first (`npm run e2e`).

To report a security problem, please follow [SECURITY.md](SECURITY.md) instead of opening a public issue.

By contributing you agree that your contributions are licensed under the project's [MIT License](LICENSE).

### Code rules worth knowing

- Every pixel edit goes through the helpers in `src/core/edit.ts`, so locks, selection clipping and undo work. Outside a pixel edit, replace a layer's canvas instead of drawing into it, because undo snapshots keep the old canvas by reference.
- Rendering must stay byte-identical: the region, tiled and fast paths are tested against a full plain composite (`npm run e2e:region`, `npm run e2e:fast`).
- After drawing with a transformed context, reset its transform: `ctx2d()` hands back the same context each time.
- Code shared with the library (`src/core`, `src/render`, `src/ops`, `src/io/codec.ts`, `src/ai/engine.ts`) must not touch the app's UI.

## Code map

| Path | What it holds |
| --- | --- |
| `src/core/doc.ts` | Document + layer model, text/shape rendering, undo snapshots |
| `src/core/history.ts` | Undo stack and pixel-patch commands |
| `src/core/edit.ts` | Helpers every pixel edit goes through (locks, selection clipping, undo) |
| `src/core/docops.ts` | Whole-document ops: resize, crop, rotate, flip, merge, flatten |
| `src/core/selection.ts` | Selection masks and operations |
| `src/render/composite.ts` | Layer compositing: blend modes, masks, clipping, groups, adjustment layers, styles |
| `src/render/view.ts` | Viewport: zoom/pan, rulers, guides, overlays, pointer input |
| `src/tools/*` | One class per tool; `registry.ts` lists them and their toolbar groups |
| `src/ai/*` | On-device segmentation: `engine.ts` (UI-free, shared with the library), lazy worker, ONNX inference (fast or high-detail model), guided-filter edge refinement |
| `public/models/` | Bundled ONNX model and its license notes |
| `src/ops/*` | Pure adjustment and filter functions, and the worker that runs them (`pool.ts`; the app loads it from `runner.ts`, the library inlines it) |
| `src/io/*` | File formats, export, clipboard, project format |
| `src/io/codec.ts` | Opening and exporting files with no UI (used by the app and the library) |
| `src/lib/*` | The `halftone-editor` library API (`index.ts`) and its DOM-free ops entry (`ops.ts`) |
| `packages/halftone-editor/` | The library's package.json and README; `npm run build:lib` writes its `dist/` |
| `src/io/fsa.ts` | Open/Save/Save as through the File System Access API, with fallbacks |
| `src/io/storage.ts` | OPFS autosave (IndexedDB fallback) and recent files |
| `src/pwa.ts` | Service worker registration and updates, install prompt, OS file launches |
| `pwa/sw.js` | Service worker template; `vite.config.ts` fills in the precache list and version |
| `public/` | Web app manifest, icons, and `_headers` for Netlify / Cloudflare |
| `scripts/make-icons.mjs` | Draws the app icons and renders the PNG sizes |
| `src/ui/*` | Menus, panels, dialogs, controls, icons |

## Tests

`npm run build && npm run e2e` drives every tool, adjustment, filter and file format in headless Chrome, then checks the manifest and icons, the OPFS autosave round trip, saving back to an opened PNG and `.halftone` file, and an offline reload through the service worker (`e2e/full.mjs`), and runs the PSD text and effects round trip in the browser (`e2e/psd.mjs`). `e2e/run.mjs` starts `vite preview` itself unless `URL` points at a running server (set `CHROME` to your Chrome/Chromium path), and exits non-zero if any step fails.

`npm test` runs the Node round-trip tests for PSD text layers and layer effects (`test/psd-roundtrip.test.ts`, no browser needed).

With `npx vite preview --port 4173` running on a fresh build:

- `npm run e2e:region` (also part of `npm run e2e`) checks that dirty-region and tiled rendering give exactly the same pixels as a full composite (tiles, odd regions, live strokes, brush/eraser/mask/dodge/smudge edits, undo/redo, styled layers).
- `npm run e2e:firstrun` (also part of `npm run e2e`) checks the start screen samples (including offline), the one-time tips card and the messages for failed opens, pastes and exports. The messages themselves live in `src/io/errors.ts` with unit tests in `test/errors.test.ts`. Sample photos and their rights are listed in `public/samples/README.md`; add only public domain or CC0 images there.
- `npm run e2e:fast` (also part of `npm run e2e`) checks that the fast compositing paths (adjustment-layer shortcuts, per-layer content bounds) give exactly the bytes of the plain reference paths, for every adjustment type with opacity/masks/clipping and every blend mode. `GOLDEN=file.json` compares against hashes saved with `HASHES=file.json` from another build.
- `npm run bench` times a 24 MP (6000×4000) layered document: full composite, brush-stroke frames, commit, undo/redo, and hiding a layer. `W=` / `H=` change the size.

The full `npm run e2e` takes about 15 minutes. While you work, run a single script against a preview server, for example `npx vite preview --port 4173` in one terminal and `URL=http://localhost:4173 node e2e/psd.mjs` in another, or limit the QA checks with `ONLY=<regex> node e2e/qa.mjs`.

### The iOS app

The native app in `ios/` has its own [readme](ios/README.md) with a code map and how to test it. `.github/workflows/ios.yml` builds and tests it on pull requests that touch `ios/`. If you change how the web editor renders, adjusts or filters, change `ios/HalftoneCore` to match and run `scripts/ios-fixtures.mjs` to update the results it is tested against.

### The Android app

The Android version in `android/` has its own [readme](android/README.md). Its engine, `android/core`, is tested against the same results as the iOS engine, so a change to how the web editor renders needs a matching change there too. `.github/workflows/android.yml` tests the engine, and the app on emulators, on pull requests that touch `android/`.

## How rendering works

- App icons are original artwork drawn by `scripts/make-icons.mjs`; rerun it after changing them.
- Compositing uses Canvas 2D. For large images the view only re-renders what changed: brush dabs, committed strokes and pixel undo/redo re-composite just their rectangle (`CompositeOpts.region`), layer styles stay cached doc-wide so region renders are exact, and edits on a styled layer fall back to a full render. Full invalidations on images over 4 MP re-render in 1024 px tiles in short slices, tiles in view first, so the UI never freezes. When zoomed out the view draws a screen-size copy of the composite that is patched per changed rect.
- Each layer is rendered and blended only over its content bounds (found by reading the canvas edges in strips, cached per canvas and layer version), since every blend mode leaves the backdrop unchanged under transparent pixels. Empty layers cost nothing and small layers cost their size, not the document's.
- Adjustment layers: lookup-table adjustments (levels, curves, brightness/contrast, exposure, posterize, invert) fold opacity and mask into one table row per mask value; the others gather only the pixels that will change (visible, not masked or clipped away) into a cache-sized buffer. Both give the same bytes as adjusting the whole image and mixing it back. A full composite of the 24 MP bench document takes about 0.65 s (was 2.6 s).
- A WebGL2 renderer remains a possible later step; it would not give byte-identical blending, which is why this pass stayed on Canvas 2D.
