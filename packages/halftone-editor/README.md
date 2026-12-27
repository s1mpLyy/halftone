# halftone-editor

Layered image editing for the browser, as a library. It is the engine of the [Halftone](https://github.com/s1mplyy/halftone) photo editor ([live demo](https://photo-editor.hamzawi.dev/)) without its UI: the same layer model, compositor, undo history and file formats, so an edit made here gives the same pixels as in the app.

- Open PNG, JPEG, WebP, GIF, BMP, TIFF, SVG, PSD, PSB and `.halftone` projects, or any canvas, `<img>`, `ImageBitmap` or `ImageData`.
- Layers with 17 blend modes, opacity, masks, clipping, groups, editable text and shapes, layer styles on layers and groups (drop shadow, inner shadow, stroke, glows, bevel, satin, color, gradient and pattern overlays).
- 11 adjustments (levels, curves, hue/saturation…) applied directly or as adjustment layers, and 11 filters (blurs, unsharp mask, noise, mosaic, distortions). Heavy work runs in a Web Worker.
- Selections (rectangle, ellipse, polygon, any `Path2D`, magic wand, mask) that limit every edit.
- On-device background removal and subject selection (U²-Net or the high-detail ISNet model, run with onnxruntime-web in a worker). Nothing is uploaded.
- Resize, crop, rotate, flip, straighten, trim.
- Undo and redo for everything, with `batch()` to make several edits one step.
- Export PNG, JPEG, WebP, GIF, BMP, TIFF, SVG, PDF, layered PSD and `.halftone`.
- Fully typed. No server, nothing uploaded.

`halftone-editor/ops` has the adjustments and filters as plain functions on RGBA pixels with no DOM, for Web Workers, Node, Deno or Bun.

## Install

```bash
npm install halftone-editor
```

It is an ES module. Use it with any bundler (Vite, webpack, Rollup, esbuild, Next.js client components…) or a browser import map.

## Quick start

```js
import { open } from 'halftone-editor';

const img = await open(fileInput.files[0]);          // File, Blob, URL, canvas, <img>, ImageData…

await img.adjust('hueSaturation', { saturation: 25 });
await img.filter('unsharp', { amount: 80, radius: 1.2 });
img.addText({ text: 'Summer 2026', x: 40, y: 40, size: 64, color: '#ffffff', bold: true,
  styles: { dropShadow: { enabled: true, color: '#000000', opacity: 0.6, angle: 120, distance: 4, size: 8 } } });
img.resize(1600);                                      // width; height keeps the aspect ratio

const blob = await img.toBlob('jpeg', { quality: 0.85 });
```

Show it on the page:

```js
img.renderTo(document.querySelector('canvas'));
img.on('change', () => img.renderTo(canvas));          // re-render after every edit, undo or redo
```

## Opening and creating

| Call | What it does |
| --- | --- |
| `open(source, { name?, onWarnings? })` | Opens an image file, PSD, PSB or `.halftone` project (by extension or MIME type), a URL (fetched), an `ArrayBuffer`, or a canvas / `<img>` / `ImageBitmap` / `ImageData`. |
| `create(width, height, { background?, name? })` | A new image. `background` is a CSS color or `'transparent'` (default white). |
| `img.clone()` | An independent copy with the same layers. |

## Layers

Methods that add a layer return its numeric id and make it the active layer.

```js
const logo = await img.addImage('/logo.png', { x: 20, y: 20, opacity: 0.8, blend: 'screen' });
const box  = img.addShape({ kind: 'rect', x: 0, y: 0, w: 300, h: 80, fill: '#000000', radius: 12 });
const tone = img.addAdjustmentLayer('curves', { rgb: [[0, 0], [100, 80], [255, 255]] });
const text = img.addText({ text: 'Hello', x: 24, y: 20, size: 40, color: '#fff' });

img.setLayer(box, { opacity: 0.5, blend: 'multiply', name: 'Banner' });
img.setText(text, { text: 'Hello again', color: '#ffcc00' });
img.moveLayer(logo, 10, 0);
img.reorderLayer(box, 0);                              // 0 = bottom
img.layers;                                            // [{ id, name, kind, visible, opacity, blend, bounds, text?, … }]
```

`addLayer`, `addImage`, `addText`, `addShape`, `addAdjustmentLayer`, `group`, `setLayer`, `setText`, `setShape`, `setAdjustment`, `moveLayer`, `reorderLayer`, `duplicateLayer`, `removeLayer`, `rasterizeLayer`, `addMask`, `removeMask`, `mergeDown`, `mergeVisible`, `flatten`, `renderLayer`, `flipLayer`, `rotateLayer`.

Blend modes: `normal`, `darken`, `multiply`, `colorBurn`, `lighten`, `screen`, `colorDodge`, `linearDodge` (`add`), `overlay`, `softLight`, `hardLight`, `difference`, `exclusion`, `hue`, `saturation`, `color`, `luminosity`.

## Pixel edits

These work on the active layer, or the one you pass as `{ layer: id }`; `{ mask: true }` edits its mask instead. With a selection, only the selection changes.

```js
await img.adjust('levels', { inBlack: 12, inWhite: 240, gamma: 1.1 });
await img.filter('gaussianBlur', { radius: 6 }, { layer: background });
img.fill('#ff0000');
img.clear();
img.draw(ctx => { ctx.fillStyle = 'gold'; ctx.beginPath(); ctx.arc(100, 100, 40, 0, Math.PI * 2); ctx.fill(); });
await img.applyPixels(data => { /* change data.data (RGBA) or return a new ImageData */ });
```

Adjustments: `brightnessContrast`, `levels`, `curves`, `exposure`, `hueSaturation`, `colorBalance`, `vibrance`, `blackWhite`, `invert`, `threshold`, `posterize`.
Filters: `gaussianBlur`, `boxBlur`, `motionBlur`, `unsharp`, `noise`, `pixelate`, `twirl`, `pinch`, `spherize`, `wave`, `ripple`.
Parameter names, ranges and defaults are in the exported `ADJUSTMENTS` and `FILTERS` lists (and in the types); anything you leave out uses the default.

## Selections

```js
img.selectEllipse({ x: 50, y: 50, w: 200, h: 200 }, 'new', 8);   // mode: new | add | subtract | intersect, then feather px
img.selectColorAt(10, 10, { tolerance: 24 });                     // magic wand
await img.filter('gaussianBlur', { radius: 10 });                 // only inside
img.invertSelection();
img.deselect();
```

Also `selectAll`, `selectRect`, `selectPolygon`, `selectPath(Path2D)`, `selectMask(image)`, `featherSelection`, `expandSelection`, `contractSelection`, `getSelectionMask`, `hasSelection`.

## Remove background (on-device AI)

```js
import { open, configureAI, subjectMask } from 'halftone-editor';

const img = await open(file);
await img.removeBackground();                          // active layer; adds a layer mask (editable, undoable)
await img.removeBackground(id, { apply: true });       // or delete the background pixels
await img.selectSubject();                             // selection instead (also { region: {x,y,w,h} } for one object)
const mask = await subjectMask(file);                  // just the mask (alpha = subject), no document needed
```

Two models:

| `model` | Size | Speed (typical photo) | Edges |
| --- | --- | --- | --- |
| `'fast'` (default) | 4.6 MB | under 1 s | soft, can miss thin parts |
| `'quality'` | 178 MB | 4-7 s with threads, ~12 s without | fine detail: hair, fur, raised arms, straps |

```js
await img.removeBackground(undefined, { model: 'quality', onProgress: p => console.log(p.stage, p.pct) });
```

Everything loads on first use and is kept in Cache Storage. With no setup, the WASM runtime (15 MB) and fast model come from the jsDelivr CDN. To serve them yourself, and for the `'quality'` model (too big for npm, so it is always self-hosted), copy them into a folder your site serves:

```bash
npx halftone-models public/halftone-ai              # runtime + fast model
npx halftone-models public/halftone-ai --quality    # also downloads ISNet (178 MB, as 20 MB parts)
```

```js
configureAI({ baseUrl: '/halftone-ai/', threads: 4 });
```

`configureAI` also takes `wasmUrl`, `glueUrl`, `fastModelUrl`, `qualityModelUrl` (a single `.onnx` works too) and `cache: false`. `threads` above 1 only takes effect on cross-origin isolated pages (`Cross-Origin-Opener-Policy: same-origin` and `Cross-Origin-Embedder-Policy: credentialless` or `require-corp`) with self-hosted files, and makes the AI about 3x faster. `disposeAI()` frees the model's memory.

Models: [U²-Net](https://github.com/xuebinqin/U-2-Net) small and [ISNet / DIS](https://github.com/xuebinqin/DIS) general-use, both Apache-2.0 (see `models/README.md`).

## Whole image

`resize(width?, height?)`, `resizeCanvas(width, height, anchor)`, `crop({ x, y, w, h })`, `rotate(degrees)`, `flip('horizontal' | 'vertical')`, `straighten(degrees)`, `trim()`.

## Undo

```js
img.undo(); img.redo();
img.canUndo; img.history;                              // { steps: ['Hue/Saturation', …], index }
await img.batch('Instagram look', async i => {         // one undo step for all of it
  await i.adjust('vibrance', { vibrance: 30 });
  i.addAdjustmentLayer('curves', { rgb: [[0, 20], [255, 235]] });
});
```

## Output

| Call | Result |
| --- | --- |
| `toBlob(format, { quality?, scale?, onWarnings? })` | `'png' \| 'jpeg' \| 'webp' \| 'gif' \| 'bmp' \| 'tiff' \| 'svg' \| 'pdf'` (flattened), `'psd'` (layers, editable text, effects), `'halftone'` (everything editable; reopen with `open()`). |
| `toDataURL(format, opts)` | The same, as a data URL. |
| `toCanvas()` / `toImageData()` | The flattened image. |
| `renderTo(canvas)` | Draws into your canvas. |

## Events

`img.on('change' | 'layers' | 'selection' | 'history' | 'resize', fn)` returns an unsubscribe function.

## Errors

Edits that can't be done throw a `HalftoneError` with a readable message, for example `There is no layer below to merge into` or `Select a pixel layer (rasterize text and shapes first)`.

## halftone-editor/ops (no DOM)

```js
import { adjust, filter, pipeline } from 'halftone-editor/ops';
import sharp from 'sharp';                                         // any RGBA source works

const { data, info } = await sharp('in.jpg').ensureAlpha().raw().toBuffer({ resolveWithObject: true });
const px = { data: new Uint8ClampedArray(data.buffer, data.byteOffset, data.length), width: info.width, height: info.height };
const out = pipeline(px, [['exposure', { exposure: 0.3 }], ['unsharp', { amount: 60 }]]);
await sharp(Buffer.from(out.data.buffer), { raw: { width: out.width, height: out.height, channels: 4 } }).toFile('out.png');
```

`adjust(pixels, type, params)` and `filter(pixels, type, params)` return new pixels; `adjustInPlace` and `filterInPlace` change them in place; `adjustDefaults`, `filterDefaults`, `curveLut`, `ADJUSTMENTS`, `FILTERS`. A browser `ImageData` can be passed directly.

## Requirements

Browsers with Canvas 2D, ES2022 modules and `createImageBitmap` (current Chrome, Edge, Firefox and Safari); the AI also needs WebAssembly SIMD. The main entry needs a DOM (`document`), so in Node use only `halftone-editor/ops`. Filters run in an inlined Web Worker; where a Content Security Policy blocks `blob:` workers they run on the main thread instead, with the same results.

## Advanced

`img.doc` is the underlying document model, for things this API doesn't cover yet. Changes made to it directly are not recorded for undo.

## License

MIT, see [LICENSE](LICENSE). Bundled and downloaded third-party code and the AI models (U²-Net and ISNet, Apache-2.0) are listed with their licenses in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md). Bug reports and pull requests: [github.com/s1mplyy/halftone](https://github.com/s1mplyy/halftone/issues).
