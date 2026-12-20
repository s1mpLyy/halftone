// halftone-editor: the Halftone image-editing engine as a library, with no editor UI.
//
// Every edit goes through the same document model, compositor, undo history and file codecs
// as the Halftone app, so a result made here is pixel-identical to the same edit in the app.
import { app } from '../core/app';
import { Doc, type Layer, type LayerStyles, type ShapeData, type TextData, type LayerKind, BLEND_MODES, bump, newLayer, refreshVector, duplicateLayer, textMetrics } from '../core/doc';
import * as OPS from '../core/docops';
import { applyPixelOp } from '../core/edit';
import { CompoundCommand } from '../core/history';
import * as SEL from '../core/selection';
import { type Canvas, type Rect, createCanvas, ctx2d } from '../core/util';
import { compositeNew, renderLayerAlone } from '../render/composite';
import { readDoc, docFromCanvas, decodeImage, exportDocWith, baseName, type Fmt } from '../io/codec';
import { ADJUSTMENTS, adjustDef, type AdjustType } from '../ops/adjust';
import { FILTERS, type FilterType } from '../ops/filters';
import { runOp, setOpsWorker } from '../ops/pool';
import OpsWorker from '../ops/worker.ts?worker&inline';
import { subjectMaskOf, type SubjectOptions } from './ai';

// Heavy filters run off the main thread in an inlined worker (no extra file for your bundler to copy).
// Where workers can't start (e.g. a strict CSP), ops run on the main thread instead.
setOpsWorker(() => new OpsWorker());

export { ADJUSTMENTS, FILTERS, BLEND_MODES };
export { configureAI, disposeAI, type AIOptions, type AIModel, type AIProgress, type SubjectOptions } from './ai';
export type { AdjustType, FilterType, Fmt as ExportFormat, LayerStyles, TextData, ShapeData, LayerKind, Rect };
export type { GradientStop, GradientStyle, PatternData } from '../core/doc';
export { BUILTIN_PATTERNS } from '../core/fill';
export type { AdjustParams, FilterParams } from './params';
import type { AdjustParams, FilterParams } from './params';

/** Anything an image can be opened from. Strings are fetched as URLs. */
export type ImageSource = Blob | File | string | URL | ArrayBuffer | HTMLCanvasElement | OffscreenCanvas | HTMLImageElement | ImageBitmap | ImageData | SVGImageElement | HTMLVideoElement;

/** Blend mode names, as in the Layers panel, mapped from friendly ids. */
const BLENDS: Record<string, GlobalCompositeOperation> = {
  normal: 'source-over', darken: 'darken', multiply: 'multiply', colorBurn: 'color-burn', lighten: 'lighten', screen: 'screen',
  colorDodge: 'color-dodge', linearDodge: 'lighter', add: 'lighter', overlay: 'overlay', softLight: 'soft-light', hardLight: 'hard-light',
  difference: 'difference', exclusion: 'exclusion', hue: 'hue', saturation: 'saturation', color: 'color', luminosity: 'luminosity',
};
export type BlendMode = keyof typeof BLENDS | GlobalCompositeOperation;
const blendOf = (b: BlendMode): GlobalCompositeOperation => {
  const v = BLENDS[b as string] || (BLEND_MODES.some(m => m[1] === b) ? b as GlobalCompositeOperation : null);
  if (!v) throw new HalftoneError(`Unknown blend mode "${b}"`);
  return v;
};
const blendName = (op: GlobalCompositeOperation) => Object.keys(BLENDS).find(k => BLENDS[k] === op) || op;

/** Thrown when an edit can't be done (for example merging with nothing below). The message is the one the app shows. */
export class HalftoneError extends Error { override name = 'HalftoneError'; }

/** Runs fn, turning the app's error toasts (which core operations raise) into a thrown HalftoneError. */
function guard<T>(fn: () => T): T {
  let err: string | null = null;
  const off = app.events.on('toast', t => { if (t?.kind === 'error' && !err) err = t.text; });
  try {
    const r = fn();
    if (err) throw new HalftoneError(err);
    return r;
  } finally { off(); }
}

/** A plain description of a layer, safe to keep: it does not change when the image does. */
export interface LayerInfo {
  id: number; name: string; kind: LayerKind;
  visible: boolean; opacity: number; blend: string; locked: boolean;
  clip: boolean; hasMask: boolean;
  /** Position and size of the layer's pixels in the image (text and shape layers cover the whole image). */
  bounds: Rect;
  text?: TextData; shape?: ShapeData; adjustment?: { type: AdjustType; params: any }; styles?: LayerStyles;
  children?: LayerInfo[];
}

export interface LayerProps {
  name?: string; visible?: boolean; opacity?: number; blend?: BlendMode; locked?: boolean;
  /** Clip to the layer below (clipping mask). */
  clip?: boolean;
  styles?: LayerStyles | null;
}

export interface TextOptions extends Partial<Omit<TextData, 'text'>>, LayerProps { text: string; }
export type ShapeOptions = Partial<ShapeData> & Pick<ShapeData, 'kind'> & LayerProps;

export interface ExportOptions {
  /** 0..1 for JPEG, WebP and PDF. Default 0.9. */
  quality?: number;
  /** Scale factor for the output, e.g. 0.5 for half size. Default 1. */
  scale?: number;
  /** Called with notes about what the format can't keep (PSD only). */
  onWarnings?: (warnings: string[]) => void;
}

/** Where an edit applies. Default: the active layer's pixels. */
export interface TargetOptions {
  /** Layer id. Default: the active layer. */
  layer?: number;
  /** Edit the layer mask instead of its pixels. */
  mask?: boolean;
}

type Events = { change: void; history: void; resize: void; layers: void; selection: void };

async function toBlob(src: string | URL): Promise<{ blob: Blob; name: string }> {
  const url = String(src);
  const res = await fetch(url);
  if (!res.ok) throw new HalftoneError(`Couldn’t load ${url} (${res.status})`);
  const name = decodeURIComponent(new URL(url, typeof location !== 'undefined' ? location.href : undefined).pathname.split('/').pop() || 'image');
  return { blob: await res.blob(), name };
}

/** Converts a non-file source to a canvas. */
function drawableToCanvas(src: Exclude<ImageSource, Blob | string | URL | ArrayBuffer>): Canvas {
  if (src instanceof ImageData) { const c = createCanvas(src.width, src.height); ctx2d(c).putImageData(src, 0, 0); return c; }
  const any = src as any;
  const w = any.naturalWidth || any.videoWidth || any.width?.baseVal?.value || any.width, h = any.naturalHeight || any.videoHeight || any.height?.baseVal?.value || any.height;
  if (!w || !h) throw new HalftoneError('The image has no size (is it loaded yet?)');
  const c = createCanvas(w, h); ctx2d(c).drawImage(src as CanvasImageSource, 0, 0, w, h);
  return c;
}

async function sourceToCanvas(src: ImageSource): Promise<{ canvas: Canvas; name: string }> {
  if (typeof src === 'string' || src instanceof URL) { const { blob, name } = await toBlob(src); return { canvas: await decodeImage(blob, name), name: baseName(name) }; }
  if (src instanceof ArrayBuffer) src = new Blob([src]);
  if (src instanceof Blob) { const name = (src as File).name || 'image'; return { canvas: await decodeImage(src, name), name: baseName(name) }; }
  return { canvas: drawableToCanvas(src), name: 'Untitled' };
}

/**
 * Opens an image, PSD or `.halftone` project. Files and URLs are read by extension or MIME type;
 * canvases, <img> elements, bitmaps and ImageData become a one-layer image.
 */
export async function open(src: ImageSource, opts: { name?: string; onWarnings?: (w: string[]) => void } = {}): Promise<HalftoneImage> {
  let doc: Doc;
  if (typeof src === 'string' || src instanceof URL || src instanceof Blob || src instanceof ArrayBuffer) {
    let blob: Blob, name: string;
    if (typeof src === 'string' || src instanceof URL) ({ blob, name } = await toBlob(src));
    else { blob = src instanceof ArrayBuffer ? new Blob([src]) : src; name = (src as File).name || opts.name || 'image'; }
    if (src instanceof ArrayBuffer && isPSD(src)) name = (opts.name || 'image') + '.psd';
    const r = await readDoc(blob, name);
    if (r.warnings.length) opts.onWarnings?.(r.warnings);
    doc = r.doc;
  } else {
    doc = docFromCanvas(drawableToCanvas(src), opts.name || 'Untitled');
  }
  if (opts.name) doc.name = opts.name;
  doc.dirty = false;
  return new HalftoneImage(doc);
}
const isPSD = (b: ArrayBuffer) => b.byteLength > 4 && new TextDecoder().decode(new Uint8Array(b, 0, 4)) === '8BPS';

/** Makes a new image. `background` is a CSS color, or 'transparent' (default white). */
export function create(width: number, height: number, opts: { background?: string; name?: string } = {}): HalftoneImage {
  const why = OPS.sizeProblem(width, height);
  if (why) throw new HalftoneError(why);
  const c = createCanvas(width, height);
  const bg = opts.background ?? '#ffffff';
  if (bg !== 'transparent') { const x = ctx2d(c); x.fillStyle = bg; x.fillRect(0, 0, width, height); }
  return new HalftoneImage(docFromCanvas(c, opts.name || 'Untitled'));
}

export class HalftoneImage {
  /** The underlying document model, for advanced use. Changing it directly bypasses undo. */
  readonly doc: Doc;
  constructor(doc: Doc) { this.doc = doc; }

  get name() { return this.doc.name; }
  set name(v: string) { this.doc.name = v; }
  get width() { return this.doc.w; }
  get height() { return this.doc.h; }
  /** True when there are edits since open() or the last toBlob() in 'psd' or 'halftone' format. */
  get dirty() { return this.doc.dirty; }

  /** Subscribes to changes. Returns an unsubscribe function. */
  on<K extends keyof Events>(event: K, fn: () => void): () => void { return this.doc.events.on(event, fn as any) as any; }

  // ---------------- Layers ----------------

  /** Layers from bottom to top, with groups' children nested. */
  get layers(): LayerInfo[] { return this.doc.layers.map(info); }
  /** Every layer, groups' children included, bottom to top. */
  get allLayers(): LayerInfo[] { return this.doc.all().map(l => info(l)); }
  get activeLayer(): LayerInfo | null { const l = this.doc.active; return l ? info(l) : null; }
  set activeLayer(v: LayerInfo | number | null) { if (v != null) this.doc.activeId = this.layer(typeof v === 'number' ? v : v.id).id; }

  private layer(id?: number): Layer {
    const l = id == null ? this.doc.active : this.doc.find(id);
    if (!l) throw new HalftoneError(id == null ? 'There is no active layer' : `No layer with id ${id}`);
    return l;
  }

  /** Adds an empty pixel layer above the active one. Returns its id. */
  addLayer(props: LayerProps = {}): number {
    return this.insert(this.doc.newRasterLayer(props.name), props, 'New Layer');
  }

  /** Adds an image as a new layer, centered unless x/y are given. Returns its id. */
  async addImage(src: ImageSource | HalftoneImage, opts: LayerProps & { x?: number; y?: number } = {}): Promise<number> {
    let canvas: Canvas, name: string;
    if (src instanceof HalftoneImage) { canvas = src.toCanvas(); name = src.name; }
    else ({ canvas, name } = await sourceToCanvas(src));
    const l = newLayer('raster', 1, 1, opts.name || name);
    l.canvas = canvas;
    l.x = Math.round(opts.x ?? (this.doc.w - canvas.width) / 2); l.y = Math.round(opts.y ?? (this.doc.h - canvas.height) / 2);
    return this.insert(l, opts, 'Place ' + l.name);
  }

  /** Adds an editable text layer. Returns its id. */
  addText(opts: TextOptions): number {
    const { name, visible, opacity, blend, locked, clip, styles, ...t } = opts;
    const l = newLayer('text', this.doc.w, this.doc.h, name || opts.text.split('\n')[0].slice(0, 40) || 'Text');
    l.text = { font: 'Arial', size: 48, color: '#000000', bold: false, italic: false, align: 'left', x: 0, y: 0, lineHeight: 1.2, letterSpacing: 0, ...t };
    refreshVector(l, this.doc.w, this.doc.h);
    return this.insert(l, { visible, opacity, blend, locked, clip, styles }, 'Add Text');
  }

  /** Adds an editable shape layer (rect, ellipse, polygon, line or path). Returns its id. */
  addShape(opts: ShapeOptions): number {
    const { name, visible, opacity, blend, locked, clip, styles, ...s } = opts;
    const l = newLayer('shape', this.doc.w, this.doc.h, name || s.kind[0].toUpperCase() + s.kind.slice(1));
    l.shape = { x: 0, y: 0, w: 100, h: 100, sides: 5, radius: 0, points: [], closed: true, fill: '#000000', stroke: null, strokeWidth: 0, ...s };
    refreshVector(l, this.doc.w, this.doc.h);
    return this.insert(l, { visible, opacity, blend, locked, clip, styles }, 'Add Shape');
  }

  /** Adds a non-destructive adjustment layer affecting everything below it. Returns its id. */
  addAdjustmentLayer<T extends AdjustType>(type: T, params: Partial<AdjustParams[T]> = {}, props: LayerProps = {}): number {
    const def = adjustDef(type); if (!def) throw new HalftoneError(`Unknown adjustment "${type}"`);
    const l = newLayer('adjustment', 1, 1, props.name || def.label);
    l.adjust = { type, params: { ...def.defaults(), ...params } };
    l.mask = createCanvas(this.doc.w, this.doc.h);
    const mx = ctx2d(l.mask);
    if (this.doc.selection) mx.drawImage(this.doc.selection, 0, 0); else { mx.fillStyle = '#000'; mx.fillRect(0, 0, this.doc.w, this.doc.h); }
    return this.insert(l, props, 'New ' + def.label + ' Layer');
  }

  /** Puts layers into a new group. Returns the group's id. */
  group(ids: number[], props: LayerProps = {}): number {
    const ls = ids.map(id => this.layer(id));
    const g = newLayer('group', 1, 1, props.name || 'Group');
    const top = ls[ls.length - 1];
    this.doc.transact('Group Layers', () => {
      const list = this.doc.parentList(top.id)!;
      const at = list.indexOf(top);
      list.splice(at + 1, 0, g);
      for (const l of ls) { const p = this.doc.parentList(l.id)!; p.splice(p.indexOf(l), 1); g.children.push(l); }
      setProps(g, props); this.doc.activeId = g.id;
    });
    return g.id;
  }

  private insert(l: Layer, props: LayerProps, label: string): number {
    guard(() => this.doc.transact(label, () => { setProps(l, props); this.doc.addLayer(l); }));
    return l.id;
  }

  /** Changes layer properties (name, visibility, opacity, blend mode, styles…). */
  setLayer(id: number, props: LayerProps) {
    const l = this.layer(id);
    this.doc.transact('Layer Properties', () => setProps(l, props));
  }

  /** Changes a text layer's text or formatting. */
  setText(id: number, t: Partial<TextData>) {
    const l = this.layer(id);
    if (!l.text) throw new HalftoneError('Not a text layer');
    this.doc.transact('Edit Text', () => { l.text = { ...l.text!, ...t }; refreshVector(l, this.doc.w, this.doc.h); });
  }

  /** Changes a shape layer's geometry or colors. */
  setShape(id: number, s: Partial<ShapeData>) {
    const l = this.layer(id);
    if (!l.shape) throw new HalftoneError('Not a shape layer');
    this.doc.transact('Edit Shape', () => { l.shape = { ...l.shape!, ...s }; refreshVector(l, this.doc.w, this.doc.h); });
  }

  /** Changes an adjustment layer's settings. */
  setAdjustment(id: number, params: Record<string, any>) {
    const l = this.layer(id);
    if (!l.adjust) throw new HalftoneError('Not an adjustment layer');
    this.doc.transact('Edit Adjustment', () => { l.adjust = { type: l.adjust!.type, params: { ...l.adjust!.params, ...params } }; });
  }

  /** Moves a layer to the pixel offset (x, y). Text and shape layers keep their editable data. */
  moveLayer(id: number, dx: number, dy: number) {
    const l = this.layer(id);
    if (l.locked) throw new HalftoneError('Layer is locked');
    this.doc.transact('Move', () => {
      const move = (l: Layer) => {
        if (l.kind === 'group') { l.children.forEach(move); return; }
        if (l.text) { l.text = { ...l.text, x: l.text.x + dx, y: l.text.y + dy }; refreshVector(l, this.doc.w, this.doc.h); }
        else if (l.shape) { const s = l.shape; l.shape = { ...s, x: s.x + dx, y: s.y + dy, points: s.points.map(p => ({ x: p.x + dx, y: p.y + dy, ix: p.ix + dx, iy: p.iy + dy, ox: p.ox + dx, oy: p.oy + dy })) }; refreshVector(l, this.doc.w, this.doc.h); }
        else if (l.kind === 'raster') { l.x += dx; l.y += dy; }
      };
      move(l);
    });
  }

  /** Changes stacking order: moves a layer to `index` among its siblings (0 = bottom). */
  reorderLayer(id: number, index: number) {
    const l = this.layer(id);
    this.doc.transact('Reorder Layers', () => {
      const list = this.doc.parentList(l.id)!;
      list.splice(list.indexOf(l), 1);
      list.splice(Math.max(0, Math.min(list.length, index)), 0, l);
    });
  }

  /** Copies a layer above itself. Returns the copy's id. */
  duplicateLayer(id?: number): number {
    const l = this.layer(id), d = duplicateLayer(l);
    this.doc.transact('Duplicate Layer', () => this.doc.addLayer(d, l));
    return d.id;
  }

  removeLayer(id: number) {
    const l = this.layer(id);
    this.doc.transact('Delete Layer', () => this.doc.removeLayer(l));
  }

  /** Turns a text or shape layer into plain pixels. */
  rasterizeLayer(id: number) { const l = this.layer(id); this.doc.transact('Rasterize Layer', () => OPS.rasterize(l)); }

  /** Adds a layer mask: 'reveal' (show all), 'hide' (hide all), 'selection' (show only the selection) or a mask image (alpha = shown). */
  async addMask(id: number, mask: 'reveal' | 'hide' | 'selection' | ImageSource = 'reveal') {
    const l = this.layer(id);
    if (l.kind === 'group') throw new HalftoneError('Groups can’t have a mask');
    const m = createCanvas(this.doc.w, this.doc.h), x = ctx2d(m);
    if (mask === 'reveal') { x.fillStyle = '#000'; x.fillRect(0, 0, m.width, m.height); }
    else if (mask === 'selection') { if (!this.doc.selection) throw new HalftoneError('There is no selection'); x.drawImage(this.doc.selection, 0, 0); }
    else if (mask !== 'hide') x.drawImage((await sourceToCanvas(mask)).canvas, 0, 0, m.width, m.height);
    this.doc.transact('Add Layer Mask', () => { l.mask = m; l.maskEnabled = true; });
  }
  removeMask(id: number, apply = false) {
    const l = this.layer(id);
    if (!l.mask) return;
    this.doc.transact(apply ? 'Apply Layer Mask' : 'Delete Layer Mask', () => {
      if (apply && l.kind === 'raster') {
        const c = createCanvas(l.canvas.width, l.canvas.height), x = ctx2d(c);
        x.drawImage(l.canvas, 0, 0); x.globalCompositeOperation = 'destination-in'; x.drawImage(l.mask!, -l.x, -l.y);
        l.canvas = c;
      }
      l.mask = null;
    });
  }

  mergeDown(id?: number) { if (id != null) this.doc.activeId = this.layer(id).id; guard(() => OPS.mergeDown(this.doc)); }
  mergeVisible() { guard(() => OPS.mergeVisible(this.doc)); }
  flatten() { guard(() => OPS.flatten(this.doc)); }

  /** Renders one layer (with its mask and styles) to an image-sized canvas. */
  renderLayer(id: number): HTMLCanvasElement { return renderLayerAlone(this.doc, this.layer(id)); }

  // ---------------- Pixel edits ----------------

  /** Applies an adjustment (destructively) to a layer, inside the selection if there is one. */
  async adjust<T extends AdjustType>(type: T, params: Partial<AdjustParams[T]> = {}, target: TargetOptions = {}) {
    const def = adjustDef(type); if (!def) throw new HalftoneError(`Unknown adjustment "${type}"`);
    await this.pixelOp(def.label, target, img => runOp('adjust', type, { ...def.defaults(), ...params }, img));
  }

  /** Applies a filter (blur, sharpen, noise, distort…) to a layer, inside the selection if there is one. */
  async filter<T extends FilterType>(type: T, params: Partial<FilterParams[T]> = {}, target: TargetOptions = {}) {
    const def = FILTERS.find(f => f.type === type); if (!def) throw new HalftoneError(`Unknown filter "${type}"`);
    const p = { ...Object.fromEntries(def.params.map(d => [d.key, d.def])), ...params };
    await this.pixelOp(def.label.replace('…', ''), target, img => runOp('filter', type, p, img));
  }

  /**
   * Runs your own pixel function on a layer (inside the selection if there is one), as one undo step.
   * `fn` gets the layer's pixels and returns the new pixels (same size), or changes them in place.
   */
  async applyPixels(fn: (img: ImageData) => ImageData | void | Promise<ImageData | void>, target: TargetOptions & { label?: string } = {}) {
    await this.pixelOp(target.label || 'Edit Pixels', target, async img => (await fn(img)) || img);
  }

  /**
   * Draws on a layer with the Canvas 2D API, as one undo step. The context is in image coordinates
   * and clipped to the selection.
   */
  draw(fn: (ctx: CanvasRenderingContext2D) => void, target: TargetOptions & { label?: string } = {}) {
    const l = this.layer(target.layer);
    if (l.kind !== 'raster' && !target.mask) throw new HalftoneError('Select a pixel layer (rasterize text and shapes first)');
    if (l.locked) throw new HalftoneError('Layer is locked');
    const before = this.doc.capture();
    const W = this.doc.w, H = this.doc.h;
    // Draw onto a scratch image, then merge it in through the selection.
    const scratch = createCanvas(W, H), sx = ctx2d(scratch);
    if (target.mask) { if (!l.mask) throw new HalftoneError('This layer has no mask'); sx.drawImage(l.mask, 0, 0); }
    else sx.drawImage(l.canvas, l.x, l.y);
    const orig = createCanvas(W, H); ctx2d(orig).drawImage(scratch, 0, 0);
    sx.save(); fn(sx); sx.restore(); sx.setTransform(1, 0, 0, 1, 0, 0);
    if (this.doc.selection) {
      sx.globalCompositeOperation = 'destination-in'; sx.drawImage(this.doc.selection, 0, 0);
      const inv = createCanvas(W, H), ix = ctx2d(inv);
      ix.drawImage(orig, 0, 0); ix.globalCompositeOperation = 'destination-out'; ix.drawImage(this.doc.selection, 0, 0);
      sx.globalCompositeOperation = 'source-over'; sx.drawImage(inv, 0, 0);
    }
    if (target.mask) l.mask = scratch;
    else {
      // keep pixels that were outside the image
      const x0 = Math.min(0, l.x), y0 = Math.min(0, l.y), x1 = Math.max(W, l.x + l.canvas.width), y1 = Math.max(H, l.y + l.canvas.height);
      const c = createCanvas(x1 - x0, y1 - y0), cx = ctx2d(c);
      cx.drawImage(l.canvas, l.x - x0, l.y - y0); cx.clearRect(-x0, -y0, W, H); cx.drawImage(scratch, -x0, -y0);
      l.canvas = c; l.x = x0; l.y = y0;
    }
    bump(l);
    const after = this.doc.capture();
    this.doc.history.pushSnapshot(target.label || 'Draw', before, after);
    this.doc.dirty = true;
    this.doc.events.emit('change'); this.doc.events.emit('layers');
  }

  /** Fills the selection (or the whole layer) with a color. */
  fill(color: string, target: TargetOptions = {}) {
    this.draw(x => { x.fillStyle = color; x.fillRect(0, 0, this.doc.w, this.doc.h); }, { ...target, label: 'Fill' });
  }
  /** Clears the selection (or the whole layer) to transparent. */
  clear(target: TargetOptions = {}) {
    this.draw(x => x.clearRect(0, 0, this.doc.w, this.doc.h), { ...target, label: 'Clear' });
  }

  private async pixelOp(label: string, target: TargetOptions, op: (img: ImageData) => Promise<ImageData> | ImageData) {
    const l = this.layer(target.layer);
    if (target.mask && !l.mask) throw new HalftoneError('This layer has no mask');
    if (!target.mask && l.kind !== 'raster') throw new HalftoneError('Select a pixel layer (rasterize text and shapes first)');
    if (l.locked) throw new HalftoneError('Layer is locked');
    await applyPixelOp(this.doc, l, target.mask ? 'mask' : 'pixels', label, op);
  }

  // ---------------- Selection ----------------
  // Pixel edits, fill, clear and new adjustment layers only affect the selection while there is one.

  get hasSelection() { return !!this.doc.selection; }
  selectAll() { const m = createCanvas(this.doc.w, this.doc.h), x = ctx2d(m); x.fillRect(0, 0, m.width, m.height); this.doc.setSelection(m, 'Select All'); }
  selectRect(r: Rect, mode: SEL.SelMode = 'new', feather = 0) { const p = new Path2D(); p.rect(r.x, r.y, r.w, r.h); this.selectPath(p, mode, feather); }
  selectEllipse(r: Rect, mode: SEL.SelMode = 'new', feather = 0) { const p = new Path2D(); p.ellipse(r.x + r.w / 2, r.y + r.h / 2, Math.abs(r.w / 2), Math.abs(r.h / 2), 0, 0, Math.PI * 2); this.selectPath(p, mode, feather); }
  /** Selects the inside of a polygon given as [x, y] points. */
  selectPolygon(points: [number, number][], mode: SEL.SelMode = 'new', feather = 0) { const p = new Path2D(); points.forEach(([x, y], i) => i ? p.lineTo(x, y) : p.moveTo(x, y)); p.closePath(); this.selectPath(p, mode, feather); }
  selectPath(path: Path2D, mode: SEL.SelMode = 'new', feather = 0) {
    let m: Canvas | null = SEL.pathMask(this.doc.w, this.doc.h, path);
    if (feather > 0) m = SEL.feather(m, feather);
    this.setSelectionMask(m, mode);
  }
  /** Selects similar colors around (x, y) like the Magic Wand. */
  selectColorAt(x: number, y: number, opts: { tolerance?: number; contiguous?: boolean; sampleAllLayers?: boolean; mode?: SEL.SelMode } = {}) {
    const src = opts.sampleAllLayers === false ? renderLayerAlone(this.doc, this.layer()) : compositeNew(this.doc);
    const img = ctx2d(src).getImageData(0, 0, src.width, src.height);
    this.setSelectionMask(SEL.magicWand(img, Math.floor(x), Math.floor(y), opts.tolerance ?? 32, opts.contiguous ?? true), opts.mode || 'new');
  }
  /** Uses a mask image as the selection: its alpha is how selected each pixel is. */
  async selectMask(mask: ImageSource, mode: SEL.SelMode = 'new') {
    const c = (await sourceToCanvas(mask)).canvas, m = createCanvas(this.doc.w, this.doc.h);
    ctx2d(m).drawImage(c, 0, 0, m.width, m.height);
    this.setSelectionMask(m, mode);
  }
  private setSelectionMask(m: Canvas, mode: SEL.SelMode) {
    this.doc.setSelection(SEL.combine(this.doc.w, this.doc.h, this.doc.selection, m, mode), 'Selection');
  }
  invertSelection() { this.doc.setSelection(SEL.invert(this.doc.w, this.doc.h, this.doc.selection), 'Inverse'); }
  deselect() { if (this.doc.selection) this.doc.setSelection(null, 'Deselect'); }
  featherSelection(r: number) { if (this.doc.selection) this.doc.setSelection(SEL.feather(this.doc.selection, r), 'Feather'); }
  expandSelection(r: number) { if (this.doc.selection) this.doc.setSelection(SEL.grow(this.doc.selection, r), 'Expand'); }
  contractSelection(r: number) { if (this.doc.selection) this.doc.setSelection(SEL.shrink(this.doc.w, this.doc.h, this.doc.selection, r), 'Contract'); }
  /** The selection as an image-sized canvas (alpha = selected), or null. */
  getSelectionMask(): HTMLCanvasElement | null { return this.doc.selection; }

  // ---------------- AI (on-device) ----------------

  /**
   * Hides the background of a pixel layer with a layer mask (kept with any mask it already has),
   * using an on-device segmentation model. `apply: true` deletes the background pixels instead.
   * Throws a HalftoneError when no subject is found.
   */
  async removeBackground(id?: number, opts: SubjectOptions & { apply?: boolean } = {}) {
    const l = this.layer(id);
    if (l.kind !== 'raster') throw new HalftoneError('Select a pixel layer (rasterize text and shapes first)');
    const m = await aiMask(renderLayerAlone(this.doc, l), undefined, opts);
    if (!m) throw new HalftoneError('No subject found on this layer');
    if (!this.doc.all().includes(l)) throw new HalftoneError('The layer was removed');
    if (l.mask) { const x = ctx2d(m); x.globalCompositeOperation = 'destination-in'; x.drawImage(l.mask, 0, 0); }
    if (opts.apply) {
      this.doc.transact('Remove Background', () => {
        const c = createCanvas(l.canvas.width, l.canvas.height), x = ctx2d(c);
        x.drawImage(l.canvas, 0, 0); x.globalCompositeOperation = 'destination-in'; x.drawImage(m, -l.x, -l.y);
        l.canvas = c; l.mask = null; bump(l);
      });
    } else this.doc.transact('Remove Background', () => { l.mask = m; l.maskEnabled = true; });
  }

  /**
   * Selects the main subject (like Select > Subject), or the main object inside `region`
   * (like the Object Selection tool). Returns false when nothing was found.
   */
  async selectSubject(opts: SubjectOptions & { region?: Rect; sampleAllLayers?: boolean; mode?: SEL.SelMode } = {}): Promise<boolean> {
    const src = opts.sampleAllLayers === false ? renderLayerAlone(this.doc, this.layer()) : compositeNew(this.doc);
    const m = await aiMask(src, opts.region, opts);
    if (!m) return false;
    this.doc.setSelection(SEL.combine(this.doc.w, this.doc.h, this.doc.selection, m, opts.mode || 'new'), 'Select Subject');
    return true;
  }

  // ---------------- Whole image ----------------

  /** Scales the whole image. Pass only width or height to keep the aspect ratio. */
  resize(width?: number, height?: number, opts: { smooth?: boolean } = {}) {
    const w = Math.round(width ?? (height! * this.doc.w) / this.doc.h), h = Math.round(height ?? (width! * this.doc.h) / this.doc.w);
    if (!w || !h) throw new HalftoneError('Give a width or a height');
    guard(() => OPS.resizeImage(this.doc, w, h, opts.smooth ?? true));
  }
  /** Changes the canvas size without scaling. `anchor` places the old image: e.g. 'center', 'top-left', 'bottom'. */
  resizeCanvas(width: number, height: number, anchor: Anchor = 'center') {
    const [ax, ay] = anchorOf(anchor);
    guard(() => OPS.resizeCanvas(this.doc, width, height, ax, ay));
  }
  crop(r: Rect) { guard(() => OPS.cropDoc(this.doc, r)); }
  /** Rotates the whole image by any angle in degrees (clockwise); the canvas grows to fit. */
  rotate(deg: number) { guard(() => OPS.rotateDoc(this.doc, deg)); }
  flip(direction: 'horizontal' | 'vertical') { guard(() => OPS.flipDoc(this.doc, direction === 'horizontal')); }
  /** Rotates by a small angle and crops to the largest rectangle that has no empty corners. */
  straighten(deg: number) { guard(() => OPS.straighten(this.doc, deg)); }
  /** Crops away transparent edges. */
  trim() { guard(() => OPS.trimToContent(this.doc)); }
  /** Flips or rotates one layer in place. */
  flipLayer(id: number, direction: 'horizontal' | 'vertical') { guard(() => OPS.flipLayer(this.doc, this.layer(id), direction === 'horizontal')); }
  rotateLayer(id: number, deg: number) { guard(() => OPS.rotateLayer(this.doc, this.layer(id), deg)); }

  // ---------------- History ----------------

  undo() { this.doc.history.undo(); }
  redo() { this.doc.history.redo(); }
  get canUndo() { return this.doc.history.canUndo; }
  get canRedo() { return this.doc.history.canRedo; }
  /** Labels of the undo steps, oldest first, and how many are applied. */
  get history() { return { steps: this.doc.history.stack.map(c => c.label), index: this.doc.history.index }; }
  /** Groups everything fn does into one undo step. */
  async batch(label: string, fn: (img: this) => void | Promise<void>) {
    const h = this.doc.history, start = h.index;
    try { await fn(this); }
    finally {
      if (h.index > start) {
        const cmds = h.stack.slice(start, h.index);
        h.stack.length = start; h.index = start;
        h.push(new CompoundCommand(label, cmds));
      }
    }
  }

  // ---------------- Output ----------------

  /** The flattened image as a new canvas. */
  toCanvas(): HTMLCanvasElement { return compositeNew(this.doc); }
  toImageData(): ImageData { const c = this.toCanvas(); return ctx2d(c).getImageData(0, 0, c.width, c.height); }
  /**
   * Encodes the image. 'png' | 'jpeg' | 'webp' | 'gif' | 'bmp' | 'tiff' | 'svg' | 'pdf' are flattened;
   * 'psd' keeps layers, text and effects; 'halftone' keeps everything editable and reopens with open().
   */
  async toBlob(format: Fmt = 'png', opts: ExportOptions = {}): Promise<Blob> {
    const b = await exportDocWith(this.doc, format, opts.quality ?? 0.9, opts.scale ?? 1, opts.onWarnings);
    if (format === 'psd' || format === 'halftone') this.doc.dirty = false;
    return b;
  }
  async toDataURL(format: Fmt = 'png', opts: ExportOptions = {}): Promise<string> {
    const b = await this.toBlob(format, opts);
    return new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(r.result as string); r.onerror = () => rej(r.error); r.readAsDataURL(b); });
  }
  /** Draws the flattened image into a canvas you own (resizing it to the image). */
  renderTo(canvas: HTMLCanvasElement) {
    canvas.width = this.doc.w; canvas.height = this.doc.h;
    const x = canvas.getContext('2d')!; x.clearRect(0, 0, canvas.width, canvas.height); x.drawImage(this.toCanvas(), 0, 0);
  }
  /** An independent copy with the same layers (and no undo history). */
  clone(): HalftoneImage {
    const d = new Doc(this.doc.w, this.doc.h, this.doc.name);
    d.layers = this.doc.layers.map(l => { const c = duplicateLayer(l); c.name = l.name; return c; });
    const idx = this.doc.all().findIndex(l => l.id === this.doc.activeId);
    d.activeId = d.all()[idx]?.id ?? 0;
    d.selection = this.doc.selection;
    return new HalftoneImage(d);
  }
}

async function aiMask(src: Canvas, region: Rect | undefined, opts: SubjectOptions) {
  try { return await subjectMaskOf(src, region, opts); }
  catch (err: any) { throw err instanceof HalftoneError ? err : new HalftoneError(`AI failed: ${err?.message || err}`); }
}

/**
 * Finds the main subject of any image on the device. Returns a mask the image's size
 * (black, alpha = subject) or null when nothing was found. Works without opening the image.
 */
export async function subjectMask(src: ImageSource, opts: SubjectOptions & { region?: Rect } = {}): Promise<HTMLCanvasElement | null> {
  return aiMask((await sourceToCanvas(src)).canvas, opts.region, opts);
}

export type Anchor = 'center' | 'top' | 'bottom' | 'left' | 'right' | 'top-left' | 'top-right' | 'bottom-left' | 'bottom-right';
function anchorOf(a: Anchor): [number, number] {
  const x = a.includes('left') ? 0 : a.includes('right') ? 1 : 0.5;
  const y = a.includes('top') ? 0 : a.includes('bottom') ? 1 : 0.5;
  return [x, y];
}

function setProps(l: Layer, p: LayerProps) {
  if (p.name != null) l.name = p.name;
  if (p.visible != null) l.visible = p.visible;
  if (p.opacity != null) l.opacity = Math.max(0, Math.min(1, p.opacity));
  if (p.blend != null) l.blend = blendOf(p.blend);
  if (p.locked != null) l.locked = p.locked;
  if (p.clip != null) l.clip = p.clip;
  if (p.styles !== undefined) l.styles = p.styles ? structuredClone(p.styles) : null;
  bump(l);
}

function info(l: Layer): LayerInfo {
  const vector = l.kind === 'text' || l.kind === 'shape';
  const i: LayerInfo = {
    id: l.id, name: l.name, kind: l.kind, visible: l.visible, opacity: l.opacity, blend: blendName(l.blend), locked: l.locked,
    clip: l.clip, hasMask: !!l.mask,
    bounds: l.text ? rectRound(textMetrics(l.text)) : vector || l.kind === 'raster' ? { x: l.x, y: l.y, w: l.canvas.width, h: l.canvas.height } : { x: 0, y: 0, w: 0, h: 0 },
  };
  if (l.text) i.text = { ...l.text };
  if (l.shape) i.shape = structuredClone(l.shape);
  if (l.adjust) i.adjustment = structuredClone(l.adjust);
  if (l.styles) i.styles = structuredClone(l.styles);
  if (l.kind === 'group') i.children = l.children.map(info);
  return i;
}
const rectRound = (r: Rect): Rect => ({ x: Math.floor(r.x), y: Math.floor(r.y), w: Math.ceil(r.w), h: Math.ceil(r.h) });

/** Default parameters for an adjustment or filter, as the app's dialogs start with them. */
export function defaults(kind: 'adjust', type: AdjustType): Record<string, any>;
export function defaults(kind: 'filter', type: FilterType): Record<string, any>;
export function defaults(kind: 'adjust' | 'filter', type: string) {
  if (kind === 'adjust') return adjustDef(type as AdjustType).defaults();
  return Object.fromEntries(FILTERS.find(f => f.type === type)!.params.map(d => [d.key, d.def]));
}

