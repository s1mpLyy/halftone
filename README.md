# Halftone

[![npm](https://img.shields.io/npm/v/halftone-editor?label=npm%20halftone-editor)](https://www.npmjs.com/package/halftone-editor)

A layered photo editor that runs entirely in the browser. There is no server and no account: images are opened, edited and saved on your device, and the AI tools run locally too, so nothing is uploaded.

**Live demo: [photo-editor.hamzawi.dev](https://photo-editor.hamzawi.dev/)**

![Halftone with a photo, a text layer with a drop shadow and two adjustment layers](docs/media/editor.jpg)

- Layers, masks, 17 blend modes, adjustment layers, layer styles, editable text and shapes
- Brushes, healing, clone stamp, selections, free transform, warp and liquify
- Opens PSD and PSB (with layers, editable text and layer effects) and saves PSD, PNG, JPEG, WebP, GIF, TIFF, BMP, SVG and PDF export
- On-device background removal and subject selection
- Installable, works offline, autosaves
- Works on phones and tablets: pinch to zoom, two fingers to pan, one finger to paint, with a phone layout for small screens
- The engine is also a library on npm, [`halftone-editor`](https://www.npmjs.com/package/halftone-editor), for other JavaScript projects

## See it in action

| Remove a background, on your device | Adjustment layers, live and non-destructive |
| --- | --- |
| ![Layer, Remove background cuts the person out of a photo](docs/media/remove-background.gif) | ![A Hue/Saturation adjustment layer recolors a coffee cup, then is toggled off and on](docs/media/adjustments.gif) |
| **Layers, text and layer styles** | **Open layered PSD files** |
| ![Typing a text layer, adding a drop shadow and stroke, fading it and hiding the background](docs/media/layers.gif) | ![Dropping a PSD on the window opens it with its text layers and effects intact](docs/media/open-psd.gif) |

<sub>Sample photos are public domain or CC0, from the scikit-image sample data (astronaut and rocket launch from NASA and SpaceX, coffee by Rachel Michetti). The clips are recorded from the real app by [`scripts/demo-media.mjs`](scripts/demo-media.mjs).</sub>

## Quick start

You need [Node.js](https://nodejs.org/) 22.12 or newer.

```bash
git clone https://github.com/s1mplyy/halftone.git
cd halftone
npm install
npm run dev        # http://localhost:5173
```

`npm run build` writes a static site to `dist/` that you can host anywhere (see [Deploy](#deploy)). It also downloads the optional 178 MB high-detail AI model; set `HALFTONE_SKIP_MODELS=1` to skip that.

## iPhone and iPad app

[`ios/`](ios/README.md) holds a native iOS version, written in Swift. It opens and saves the same `.halftone` projects. Open `ios/Halftone.xcodeproj` in Xcode 26 or later to run it.

## Android app

[`android/`](android/README.md) holds a native Android version, written in Kotlin, for Android 10 and later. Its first version has adjustments, filters, crop, layers and export; the other tools are being added. It opens and saves the same `.halftone` projects.

## Use it as a library

The editing engine is a separate package on npm, [`halftone-editor`](https://www.npmjs.com/package/halftone-editor): open an image, edit layers, apply adjustments and filters, add text and shapes, remove backgrounds, undo, and export, with no UI. `halftone-editor/ops` has the adjustments and filters as plain functions that also run in Node.

```bash
npm install halftone-editor
```

The [package README](packages/halftone-editor/README.md) covers the API. To build and test it from this repo:

```bash
npm run build:lib       # builds packages/halftone-editor/dist (JS + .d.ts)
npm run e2e:package     # packs it, installs it in a fresh Vite app, type-checks and runs it in Chrome
```

## Features

- **Files:** open PNG, JPEG, WebP, GIF, BMP, TIFF, SVG, PSD, PSB; save or export PNG, JPEG, WebP, GIF, BMP, TIFF, SVG, PDF, PSD (with layers, editable text and layer effects) and the `.halftone` project format (keeps text, shapes, adjustment layers and styles editable). Save writes back to the opened file, drag and drop, paste from the clipboard, autosave to OPFS with restore on reload.
- **Layers:** groups, opacity, 17 blend modes, layer masks, clipping masks, locks, merge/flatten, drag to reorder.
- **Undo:** command-based history (pixel patches + structural snapshots) with a clickable history panel.
- **View:** zoom, pan, rulers, draggable guides, grid, snapping, pixel grid at high zoom, multiple documents in tabs.
- **Selections:** rectangle, ellipse, lasso, polygonal lasso, magic wand, color range; add/subtract/intersect; feather, expand, contract, border, invert; marching ants.
- **Tools:** brush, pencil, eraser, paint bucket, gradient (linear/radial/reflected/angle), eyedropper, color picker, clone stamp, healing brush, spot healing, dodge, burn, blur, sharpen, smudge, crop, straighten, move (layer or selected pixels), free transform / perspective / warp, editable text, shapes (rectangle, ellipse, polygon, line) and a bezier pen.
- **Adjustments** (destructive or as adjustment layers): brightness/contrast, levels, curves, exposure, hue/saturation, color balance, vibrance, black & white, invert, threshold, posterize.
- **Presets:** 33 ready-made looks for everyday photos, portraits, film, cinema, outdoors and black & white, with adjustable strength. They are normal adjustment layers, so you can change them afterwards, and you can save your own settings as a preset.
- **Filters:** gaussian, box and motion blur, unsharp mask, add noise, mosaic, twirl, pinch, spherize, wave, ripple, liquify. Heavy filters run in a Web Worker.
- **On-device AI:** Select > Subject, an Object Selection tool (drag a box around an object) and Layer > Remove background (adds a layer mask, so it stays editable). Runs with onnxruntime-web in a Web Worker; nothing is uploaded. **AI quality** (Select or Layer menu, or the Object Selection options) picks the model: *Fast* (U²-Net small, 4.6 MB, under a second) or *High detail* (ISNet, 178 MB downloaded once, 4-7 s per photo, much better on hair, fur and thin parts). If the high-detail model can't load, it falls back to Fast. The runtime (~15 MB WASM) and models load only on first use and are cached.
- **Layer styles:** drop shadow, inner shadow, stroke, outer glow, inner glow, bevel, satin, color overlay, gradient overlay (linear, radial, angle, reflected, diamond) and pattern overlay (built-in tiles or your own image), on layers and on groups.

## PSD support

- Text layers are written as real Photoshop point text (font, size, colour, bold/italic, alignment, leading, tracking) and read back as editable Halftone text. Photoshop's own rendering is kept until you edit the text.
- Every layer style above is written as a Photoshop layer effect and read back as an editable layer style (including disabled ones, the global light angle, effects on groups, and the patterns that pattern overlays use).
- Color Balance and Black & White adjustment layers are written, read and stay editable. On import, a tint or a Color Balance layer with Preserve luminosity turned off is ignored, with a warning.
- Approximated on import, with a warning: paragraph (box) text becomes point text, rotated/warped text loses its transform when edited, mixed styles use the first style, gradient/pattern strokes and glows become solid colours, non-inner bevel styles render as inner bevel. Vertical text and text on a path stay as pixels. Noise gradients become black to white, shape burst gradients become radial, gradient midpoints become evenly spaced, gradient offsets and pattern rotation are not kept, and a pattern overlay whose pattern isn't in the file is dropped. Effects are drawn in Normal mode whatever blend mode the file gives them.

## Install and offline use

A production build is a Progressive Web App:

- **Works offline.** `dist/sw.js` caches the whole app on the first visit (the AI runtime and models are cached the first time you use an AI feature instead); after that Halftone opens and every tool, filter and format works with no network. When a new version is deployed, a "new version is ready" notice offers to reload (unsaved images are kept and offered back).
- **Installable.** Chrome and Edge show an install button in the address bar (also **File → Install Halftone…**); Safari uses Share → Add to Dock / Home Screen. The installed app registers as an "Open with" handler for PNG, JPEG, WebP, GIF, BMP, TIFF, SVG, PSD, PSB and `.halftone` files.
- **Save back to the same file.** Where the browser has the File System Access API (Chrome, Edge, Opera), **Open** keeps a handle to the file and **Save** (Ctrl+S) writes back to it, in its own format. **Save as…** (Ctrl+Shift+S) picks a new file and format, and **File → Open recent** reopens files from earlier sessions. Firefox and Safari fall back to the file picker and downloads.
- **Autosave in OPFS.** While anything is unsaved, open images are copied every 20 s to the Origin Private File System (one PNG per layer plus a `session.json` written last, so a crash mid-save keeps the previous copy). Browsers that can't write OPFS from the page use IndexedDB instead. The copy is dropped once everything is saved.

The service worker is only built by `npm run build`; `npm run dev` runs without it.

## Deploy

Halftone is a static site: build once, upload `dist/`, done. There is nothing to run on the server.

```bash
npm ci
npm run build        # writes dist/ (index.html, assets/, icons/, models/, manifest.webmanifest, sw.js, _headers)
```

`npm run build` first downloads the high-detail AI model (ISNet, 178 MB, from GitHub releases, checksum-verified) into `public/models/isnet/` as 20 MB parts, so hosts with a per-file limit (Cloudflare: 25 MB) can serve it. It is kept between builds and not committed. Without network the build still succeeds and the app offers only the fast model; `HALFTONE_SKIP_MODELS=1` skips the download on purpose.

`dist/_headers` also makes the page cross-origin isolated (`Cross-Origin-Opener-Policy: same-origin`, `Cross-Origin-Embedder-Policy: credentialless`), which lets the AI use several threads (about 3x faster). Hosts that ignore `_headers` still work, single-threaded.

What any host needs:

1. **HTTPS.** Service workers, install and the file APIs only work on HTTPS (or `localhost`). Every host below gives you HTTPS by default.
2. **Upload all of `dist/`**, at the site root or in a subfolder. Paths are relative, and the service worker's scope is the folder it's served from.
3. **Caching headers (recommended).** `sw.js`, `index.html` and `manifest.webmanifest` should be revalidated (`Cache-Control: no-cache`) so new versions are noticed quickly; `assets/*` have content hashes in their names and can be cached forever. Browsers always re-check `sw.js` itself, so a host that can't set headers still updates, just a little later. `dist/_headers` sets all of this on Netlify and Cloudflare (Workers or Pages).

**Cloudflare Workers (recommended, config included):** `wrangler.jsonc` serves `dist/` as static assets, and `dist/_headers` applies. In the Cloudflare dashboard go to **Workers & Pages → Create → Import a repository**, pick this repo, and use build command `npm run build` and deploy command `npx wrangler deploy`. Every push to `main` then redeploys to `https://halftone.<your-subdomain>.workers.dev` (the live demo at [photo-editor.hamzawi.dev](https://photo-editor.hamzawi.dev/) is deployed this way, on a custom domain). From a machine instead: `npm run build && npx wrangler login && npx wrangler deploy`.

**Cloudflare Pages:** connect the repository with build command `npm run build` and output directory `dist`, or upload a local build with `npx wrangler pages deploy dist`.

**Netlify:** connect the repository with build command `npm run build` and publish directory `dist`, or upload a local build with `npx netlify-cli deploy --dir=dist --prod`.

**GitHub Pages:** add a workflow that runs `npm ci && npm run build` and publishes `dist/` (GitHub's guide: [Using custom workflows with GitHub Pages](https://docs.github.com/en/pages/getting-started-with-github-pages/using-custom-workflows-with-github-pages)), then set **Settings → Pages → Source** to "GitHub Actions". Project pages live in a subfolder (`/halftone/`), which works as is.

**Any other static server (nginx, Caddy, S3, a NAS):** copy `dist/` and add the headers yourself. For S3:

```bash
aws s3 sync dist/ s3://BUCKET/ --delete --exclude sw.js --exclude index.html --exclude manifest.webmanifest --cache-control "public,max-age=31536000,immutable"
aws s3 cp dist/sw.js s3://BUCKET/ --cache-control no-cache
aws s3 cp dist/index.html s3://BUCKET/ --cache-control no-cache
aws s3 cp dist/manifest.webmanifest s3://BUCKET/ --cache-control no-cache --content-type application/manifest+json
```

(The `assets/` rule only matters for hashed files; icons are small enough that long caching is harmless, and the service worker refreshes them with each new version.)

**Check the deploy:** open the site in Chrome, then DevTools → Application. "Manifest" should list the icons with no errors and "Service workers" should show `sw.js` as activated. Tick "Offline" in the Network tab and reload: Halftone should still open.

## Contributing

Bug reports, ideas and pull requests are welcome. [CONTRIBUTING.md](CONTRIBUTING.md) covers the development setup, the code map, how to run the tests and what a good pull request looks like.

[ROADMAP.md](ROADMAP.md) lists what is planned, and the [good first issues](https://github.com/s1mplyy/halftone/contribute) are a good place to start.

## License

Halftone is [MIT licensed](LICENSE). It uses [ag-psd](https://github.com/Agamnentzar/ag-psd) (PSD), [UTIF.js](https://github.com/photopea/UTIF.js) (TIFF), [gifenc](https://github.com/mattdesl/gifenc) (GIF) and [onnxruntime-web](https://github.com/microsoft/onnxruntime) (AI inference), all MIT, and the [U²-Net](https://github.com/xuebinqin/U-2-Net) small and [ISNet](https://github.com/xuebinqin/DIS) models (Apache-2.0). Full license texts for these and their dependencies are in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md); model sources and checksums are in [`public/models/README.md`](public/models/README.md).

Halftone is an independent project and is not affiliated with Adobe or Photoshop.
