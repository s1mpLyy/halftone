import { type Doc, type Layer, type LayerStyles, hasStyles } from '../core/doc';
import { type Canvas, type Rect, createCanvas, ctx2d, hexToRgb, rectIntersect, rectUnion } from '../core/util';

export { hasStyles };
import { adjuster, applyAdjustment, applyLut, type Kernel } from '../ops/adjust';
import { gaussianBlur } from '../ops/filters';
import { fillGradient, gradientLut, patternPixels } from '../core/fill';
import type { PatternData } from '../core/doc';

export interface LiveStroke {
  layerId: number;
  target: 'pixels' | 'mask';
  canvas: Canvas;           // doc-space stroke buffer
  alpha: number;
  op: GlobalCompositeOperation;
  /** Replaces the layer content entirely (used by tools that preview pixel edits directly). */
  replace?: Canvas;
  replaceX?: number; replaceY?: number;
}

// ---- canvas pool ----
// Region renders ask for many small, differently sized surfaces while full renders want doc-sized
// ones, so reuse exact sizes first and only resize small canvases (resizing reallocates).
const SMALL = 1 << 20;
class Pool {
  free: Canvas[] = [];
  get(w: number, h: number): Canvas {
    let i = this.free.findIndex(c => c.width === w && c.height === h);
    if (i < 0 && w * h < SMALL) i = this.free.findIndex(c => c.width * c.height < SMALL);
    const c = i >= 0 ? this.free.splice(i, 1)[0] : createCanvas(w, h);
    const x = ctx2d(c);
    if (c.width !== w || c.height !== h) { c.width = w; c.height = h; } // resizing clears and resets state
    else { x.setTransform(1, 0, 0, 1, 0, 0); x.clearRect(0, 0, w, h); }
    x.globalAlpha = 1; x.globalCompositeOperation = 'source-over'; x.filter = 'none';
    return c;
  }
  put(...cs: Canvas[]) {
    for (const c of cs) {
      if (this.free.includes(c)) continue;
      this.free.push(c);
      if (this.free.length > 24) { const k = this.free.findIndex(f => f.width * f.height < SMALL); this.free.splice(k >= 0 ? k : 0, 1); }
    }
  }
}
export const pool = new Pool();

let filterOK: boolean | null = null;
export function canvasFilterSupported() {
  if (filterOK !== null) return filterOK;
  try {
    const c = createCanvas(4, 4), x = ctx2d(c);
    x.filter = 'blur(1px)';
    filterOK = x.filter === 'blur(1px)';
    if (filterOK) { // verify it actually renders
      x.fillStyle = '#fff'; x.fillRect(1, 1, 2, 2);
      const t = createCanvas(4, 4), tx = ctx2d(t); tx.filter = 'blur(2px)'; tx.drawImage(c, 0, 0);
      filterOK = tx.getImageData(0, 0, 1, 1).data[3] > 0;
    }
  } catch { filterOK = false; }
  return filterOK;
}

/** Returns a blurred copy of c (same size). */
export function blurCanvas(c: Canvas, radius: number): Canvas {
  const out = createCanvas(c.width, c.height), x = ctx2d(out);
  if (radius <= 0.3) { x.drawImage(c, 0, 0); return out; }
  if (canvasFilterSupported()) { x.filter = `blur(${radius / 2}px)`; x.drawImage(c, 0, 0); x.filter = 'none'; return out; }
  const sx = ctx2d(c), d = sx.getImageData(0, 0, c.width, c.height);
  gaussianBlur(d, radius / 2);
  x.putImageData(d, 0, 0);
  return out;
}

/** Solid-color silhouette of a canvas' alpha. */
export function silhouette(c: Canvas, color: string): Canvas {
  const out = createCanvas(c.width, c.height), x = ctx2d(out);
  x.drawImage(c, 0, 0);
  x.globalCompositeOperation = 'source-in';
  x.fillStyle = color; x.fillRect(0, 0, c.width, c.height);
  return out;
}
/** Dilates alpha by r pixels by stamping offset copies. */
export function dilate(c: Canvas, r: number): Canvas {
  const out = createCanvas(c.width, c.height), x = ctx2d(out);
  x.drawImage(c, 0, 0);
  if (r <= 0) return out;
  const rings = Math.max(1, Math.ceil(r / 3));
  for (let k = 1; k <= rings; k++) {
    const rr = (r * k) / rings, n = Math.max(8, Math.ceil(rr * 2.5));
    for (let i = 0; i < n; i++) { const a = (i / n) * Math.PI * 2; x.drawImage(c, Math.cos(a) * rr, Math.sin(a) * rr); }
  }
  return out;
}
function inverseAlpha(c: Canvas): Canvas {
  const out = createCanvas(c.width, c.height), x = ctx2d(out);
  x.fillStyle = '#000'; x.fillRect(0, 0, c.width, c.height);
  x.globalCompositeOperation = 'destination-out'; x.drawImage(c, 0, 0);
  return out;
}

// ---- layer styles ----
// Decoded pattern tiles, by pattern data and scale (the same few patterns are used over and over).
const tileCache = new Map<string, Canvas>();
function patternTile(p: PatternData, scale: number): Canvas | null {
  if (!p || !(p.w > 0) || !(p.h > 0)) return null;
  const sc = Math.max(0.01, scale / 100);
  const tw = Math.max(1, Math.round(p.w * sc)), th = Math.max(1, Math.round(p.h * sc));
  const key = `${fingerprint(p.data)}|${p.w}x${p.h}|${tw}x${th}`;
  let t = tileCache.get(key);
  if (t) return t;
  const raw = createCanvas(p.w, p.h);
  ctx2d(raw).putImageData(new ImageData(patternPixels(p) as any, p.w, p.h), 0, 0);
  if (tw === p.w && th === p.h) t = raw;
  else { t = createCanvas(tw, th); const x = ctx2d(t); x.imageSmoothingQuality = 'high'; x.drawImage(raw, 0, 0, tw, th); }
  if (tileCache.size > 32) tileCache.delete(tileCache.keys().next().value!);
  tileCache.set(key, t);
  return t;
}
/** Short stand-in for a long string (pattern pixels), so cache keys stay cheap to build and compare. */
const fpCache = new Map<string, string>();
function fingerprint(s: string): string {
  if (s.length < 64) return s;
  let f = fpCache.get(s);
  if (f) return f;
  let h1 = 0x811c9dc5, h2 = 0x01000193;
  for (let i = 0; i < s.length; i++) { const c = s.charCodeAt(i); h1 = Math.imul(h1 ^ c, 16777619); h2 = Math.imul(h2 + c, 2246822519) ^ (h2 >>> 13); }
  f = `#${s.length}:${(h1 >>> 0).toString(36)}${(h2 >>> 0).toString(36)}`;
  if (fpCache.size > 64) fpCache.delete(fpCache.keys().next().value!);
  fpCache.set(s, f);
  return f;
}
const styleKey = (st: LayerStyles | null) => JSON.stringify(st, (k, v) => (k === 'data' && typeof v === 'string' ? fingerprint(v) : v));

/** Everything about a group's descendants that changes how the group looks. */
function treeKey(list: Layer[]): string {
  let k = '';
  for (const c of list) {
    k += `[${c.id}:${c.version}:${+c.visible}:${c.opacity}:${c.blend}:${+c.clip}:${c.x},${c.y}:${c.mask ? 1 : 0}${+c.maskEnabled}`;
    if (c.adjust) k += JSON.stringify(c.adjust);
    if (c.styles) k += styleKey(c.styles);
    if (c.kind === 'group') k += treeKey(c.children);
    k += ']';
  }
  return k;
}
const styleCache = new Map<number, { key: string; under: Canvas | null; over: Canvas | null }>();

function renderStyles(content: Canvas, st: LayerStyles): { under: Canvas | null; over: Canvas | null } {
  const w = content.width, h = content.height;
  let under: Canvas | null = null, over: Canvas | null = null;
  const U = () => (under ||= createCanvas(w, h)), O = () => (over ||= createCanvas(w, h));
  if (st.dropShadow?.enabled) {
    const s = st.dropShadow, a = (s.angle * Math.PI) / 180;
    const sh = blurCanvas(silhouette(content, s.color), s.size);
    const x = ctx2d(U()); x.globalAlpha = s.opacity; x.drawImage(sh, -Math.cos(a) * s.distance, Math.sin(a) * s.distance); x.globalAlpha = 1;
  }
  if (st.outerGlow?.enabled) {
    const s = st.outerGlow;
    const g = blurCanvas(dilate(silhouette(content, s.color), s.size / 3), s.size);
    const x = ctx2d(U()); x.globalAlpha = s.opacity; x.drawImage(g, 0, 0); x.drawImage(g, 0, 0); x.globalAlpha = 1;
  }
  if (st.stroke?.enabled && st.stroke.position !== 'inside') {
    const s = st.stroke;
    const out = dilate(silhouette(content, s.color), s.position === 'center' ? s.size / 2 : s.size);
    const x = ctx2d(U()); x.globalAlpha = s.opacity; x.drawImage(out, 0, 0); x.globalAlpha = 1;
  }
  // Effects drawn over the content, bottom to top: fills first, then shading, then the inner stroke and bevel.
  /** Draws `c` (already limited to the content's shape) over the content at opacity a. */
  const drawOver = (c: Canvas, a: number) => { const x = ctx2d(O()); x.globalAlpha = a; x.drawImage(c, 0, 0); x.globalAlpha = 1; };
  const inside = (c: Canvas) => { const x = ctx2d(c); x.globalCompositeOperation = 'destination-in'; x.drawImage(content, 0, 0); x.globalCompositeOperation = 'source-over'; return c; };
  if (st.patternOverlay?.enabled) {
    const s = st.patternOverlay, tile = patternTile(s.pattern, s.scale);
    if (tile) {
      const c = createCanvas(w, h), x = ctx2d(c);
      x.fillStyle = x.createPattern(tile, 'repeat')!; x.fillRect(0, 0, w, h);
      drawOver(inside(c), s.opacity);
    }
  }
  if (st.gradientOverlay?.enabled) {
    const s = st.gradientOverlay, box = alphaBounds(content);
    if (box) {
      const img = new ImageData(w, h);
      fillGradient(img.data, w, h, box, s.style, s.angle, s.scale, gradientLut(s.stops, s.reverse));
      const c = createCanvas(w, h); ctx2d(c).putImageData(img, 0, 0);
      drawOver(inside(c), s.opacity);
    }
  }
  if (st.colorOverlay?.enabled) drawOver(silhouette(content, st.colorOverlay.color), st.colorOverlay.opacity);
  if (st.satin?.enabled) {
    // the shape against itself shifted both ways along the angle: where exactly one copy covers a
    // pixel it is shaded, which gives the satin's soft inner folds once blurred
    const s = st.satin, a = (s.angle * Math.PI) / 180, dx = Math.cos(a) * s.distance, dy = -Math.sin(a) * s.distance;
    const m = createCanvas(w, h), mx = ctx2d(m);
    mx.drawImage(content, dx, dy); mx.globalCompositeOperation = 'xor'; mx.drawImage(content, -dx, -dy);
    let sh = blurCanvas(silhouette(m, s.color), s.size);
    if (s.invert) { const v = createCanvas(w, h), vx = ctx2d(v); vx.fillStyle = s.color; vx.fillRect(0, 0, w, h); vx.globalCompositeOperation = 'destination-out'; vx.drawImage(sh, 0, 0); sh = v; }
    drawOver(inside(sh), s.opacity);
  }
  if (st.innerGlow?.enabled) {
    const s = st.innerGlow;
    drawOver(inside(blurCanvas(silhouette(inverseAlpha(content), s.color), s.size)), s.opacity);
  }
  if (st.innerShadow?.enabled) {
    // everything outside the shape, moved away from the light, falls on the inner edge facing it
    const s = st.innerShadow, a = (s.angle * Math.PI) / 180;
    const m = createCanvas(w, h), mx = ctx2d(m);
    mx.fillStyle = s.color; mx.fillRect(0, 0, w, h);
    mx.globalCompositeOperation = 'destination-out'; mx.drawImage(content, -Math.cos(a) * s.distance, Math.sin(a) * s.distance);
    drawOver(inside(blurCanvas(m, s.size)), s.opacity);
  }
  if (st.stroke?.enabled && st.stroke.position !== 'outside') {
    const s = st.stroke;
    const inv = dilate(inverseAlpha(content), s.position === 'center' ? s.size / 2 : s.size);
    const ring = silhouette(content, s.color), rx = ctx2d(ring);
    rx.globalCompositeOperation = 'destination-in'; rx.drawImage(inv, 0, 0);
    drawOver(ring, s.opacity);
  }
  if (st.bevel?.enabled) {
    const s = st.bevel;
    const hm = blurCanvas(silhouette(content, '#000'), s.size);
    const hd = ctx2d(hm).getImageData(0, 0, w, h).data;
    const cd = ctx2d(content).getImageData(0, 0, w, h).data;
    const hi = hexToRgb(s.highlight), lo = hexToRgb(s.shadow);
    const a = (s.angle * Math.PI) / 180, lx = Math.cos(a), ly = -Math.sin(a);
    const out = new ImageData(w, h), od = out.data, k = s.depth / 100 * 4;
    for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
      const i = (y * w + x) * 4;
      if (!cd[i + 3]) continue;
      const gx = (hd[i + 7] - hd[i - 1]) / 255, gy = (hd[i + w * 4 + 3] - hd[i - w * 4 + 3]) / 255;
      const sh = (gx * lx + gy * ly) * k;
      const v = Math.max(-1, Math.min(1, -sh));
      const c = v > 0 ? hi : lo, al = Math.abs(v) * s.opacity * cd[i + 3];
      od[i] = c.r; od[i + 1] = c.g; od[i + 2] = c.b; od[i + 3] = al;
    }
    const bc = createCanvas(w, h); ctx2d(bc).putImageData(out, 0, 0);
    ctx2d(O()).drawImage(bc, 0, 0);
  }
  return { under, over };
}

/**
 * Style layers are computed on the whole (doc-sized) layer content and cached; region renders reuse them.
 * For a group the content is its children composited together, so the key covers all of them.
 */
function styleCacheKey(doc: Doc, l: Layer, o: CompositeOpts) {
  let key = `${l.version}|${doc.w}x${doc.h}|${styleKey(l.styles)}`;
  if (l.kind === 'group') key += `|${o.hideId ?? ''}|${treeKey(l.children)}`;
  return key;
}
const liveInside = (l: Layer, live: LiveStroke | null | undefined): boolean =>
  !!live && (live.layerId === l.id || (l.kind === 'group' && l.children.some(c => liveInside(c, live))));
function stylesFor(doc: Doc, l: Layer, o: CompositeOpts) {
  const key = styleCacheKey(doc, l, o);
  const c = styleCache.get(l.id);
  // during a live stroke the styles keep their last look; they are redrawn once the stroke is committed
  if (c && (c.key === key || liveInside(l, o.live))) return c;
  const content = pool.get(doc.w, doc.h);
  if (l.kind === 'group') renderList(doc, l.children, content, { live: o.live, hideId: o.hideId });
  else layerContent(doc, l, o.live, content);
  const r = { key, ...renderStyles(content, l.styles!) };
  pool.put(content);
  styleCache.set(l.id, r);
  return r;
}

/** True when a styled group would draw differently from its cached styles: its look can then change anywhere, not just in the edited region. */
export function groupStylesStale(doc: Doc, o: CompositeOpts = {}): boolean { return staleGroupStyles(doc, doc.layers, o); }
function staleGroupStyles(doc: Doc, list: Layer[], o: CompositeOpts): boolean {
  for (const l of list) {
    if (l.kind !== 'group' || !l.visible || l.id === o.hideId) continue;
    if (hasStyles(l)) {
      const c = styleCache.get(l.id);
      if (!c || (c.key !== styleCacheKey(doc, l, o) && !liveInside(l, o.live))) return true;
    }
    if (staleGroupStyles(doc, l.children, o)) return true;
  }
  return false;
}

// ---- compositing ----
export interface CompositeOpts {
  live?: LiveStroke | null; hideId?: number; soloId?: number;
  /**
   * Integer doc-space rect to render. Every intermediate surface is then only this big, with a
   * translate(-x, -y) transform so doc-space drawing code is unchanged. Every compositing step is
   * per-pixel (styles are precomputed doc-wide), so a region render equals the same pixels of a full one.
   */
  region?: Rect;
}

const regionOf = (doc: Doc, o: CompositeOpts): Rect => o.region || { x: 0, y: 0, w: doc.w, h: doc.h };
/** A cleared scratch surface covering the render region, transformed so doc coordinates work. Caller must pool.put it. */
function surface(doc: Doc, o: CompositeOpts): Canvas {
  const r = regionOf(doc, o), c = pool.get(r.w, r.h);
  if (r.x || r.y) ctx2d(c).setTransform(1, 0, 0, 1, -r.x, -r.y);
  return c;
}

/** Draws a layer's own content (pixels + live stroke) into a doc-space canvas. */
function layerContent(doc: Doc, l: Layer, live: LiveStroke | null | undefined, target: Canvas) {
  const x = ctx2d(target);
  if (live && live.layerId === l.id && live.replace) x.drawImage(live.replace, live.replaceX || 0, live.replaceY || 0);
  else x.drawImage(l.canvas, l.x, l.y);
  if (live && live.layerId === l.id && live.target === 'pixels' && !live.replace) {
    x.globalAlpha = live.alpha;
    x.globalCompositeOperation = l.lockAlpha && live.op === 'source-over' ? 'source-atop' : live.op;
    x.drawImage(live.canvas, 0, 0);
    x.globalAlpha = 1; x.globalCompositeOperation = 'source-over';
  }
}
function applyMask(doc: Doc, l: Layer, o: CompositeOpts, target: Canvas) {
  if (!l.mask || !l.maskEnabled) return;
  const x = ctx2d(target), live = o.live, r = regionOf(doc, o);
  if (live && live.layerId === l.id && live.target === 'mask') {
    const m = surface(doc, o);
    const mx = ctx2d(m); mx.drawImage(l.mask, 0, 0);
    mx.globalAlpha = live.alpha; mx.globalCompositeOperation = live.op; mx.drawImage(live.canvas, 0, 0);
    x.globalCompositeOperation = 'destination-in'; x.drawImage(m, r.x, r.y); x.globalCompositeOperation = 'source-over';
    pool.put(m);
  } else {
    x.globalCompositeOperation = 'destination-in'; x.drawImage(l.mask, 0, 0); x.globalCompositeOperation = 'source-over';
  }
}

/** Produces the fully rendered surface (styles + content + mask) for a non-adjustment layer. Caller must pool.put it. */
function layerSurface(doc: Doc, l: Layer, o: CompositeOpts): Canvas {
  const surf = surface(doc, o);
  if (hasStyles(l)) {
    const st = stylesFor(doc, l, o);
    const content = surface(doc, o), r = regionOf(doc, o);
    if (l.kind === 'group') renderList(doc, l.children, content, o);
    else layerContent(doc, l, o.live, content);
    const x = ctx2d(surf);
    if (st.under) x.drawImage(st.under, 0, 0);
    x.drawImage(content, r.x, r.y);
    if (st.over) x.drawImage(st.over, 0, 0);
    pool.put(content);
  } else if (l.kind === 'group') {
    renderList(doc, l.children, surf, o);
  } else {
    layerContent(doc, l, o.live, surf);
  }
  applyMask(doc, l, o, surf);
  return surf;
}

/**
 * Test hook: render with the plain reference paths (adjust the whole image then mix; blend every
 * layer's whole surface) instead of the fast ones, which must give the same bytes.
 */
let adjustReference = false, boundsReference = false;
export function setRenderReference(on: boolean) { adjustReference = boundsReference = on; }

/** The adjustment layer's mask pixels for the render region (null when it has no enabled mask). */
function adjustMaskData(doc: Doc, l: Layer, o: CompositeOpts, w: number, h: number): Uint8ClampedArray | null {
  if (!l.mask || !l.maskEnabled) return null;
  if (o.live && o.live.layerId === l.id && o.live.target === 'mask') {
    const m = surface(doc, o); const mx = ctx2d(m); mx.drawImage(l.mask, 0, 0);
    mx.globalAlpha = o.live.alpha; mx.globalCompositeOperation = o.live.op; mx.drawImage(o.live.canvas, 0, 0);
    const data = mx.getImageData(0, 0, w, h).data;
    pool.put(m);
    return data;
  }
  const r = regionOf(doc, o);
  return ctx2d(l.mask).getImageData(r.x, r.y, w, h).data;
}

const CHUNK = 4096; // pixels per slice: small enough that a slice and its copy stay in cache
const scratch = new Uint8ClampedArray(CHUNK * 4), scratch32 = new Uint32Array(scratch.buffer);
const kbuf = new Float64Array(CHUNK), idx = new Int32Array(CHUNK);

/** Mixes v toward t by k exactly as the reference loop does (same float expression, same clamping). */
function mixTable(lut: Uint8ClampedArray, k: number, out: Uint8ClampedArray, at: number) {
  for (let v = 0; v < 256; v++) out[at + v] = k >= 1 ? lut[v] : k > 0 ? v + (lut[v] - v) * k : v;
}

/**
 * Applies an adjustment layer to the pixels below it, giving exactly the bytes of the reference
 * path below (adjust the whole image, then mix back by opacity x mask x clip), but faster:
 * - lookup-table adjustments fold the mix into the tables (one table row per mask value);
 * - other adjustments gather only the pixels that will change (visible and not masked or clipped
 *   away) into a cache-sized scratch buffer, adjust those, and mix them back.
 */
function applyAdjustmentLayer(doc: Doc, l: Layer, target: Canvas, o: CompositeOpts, clipBase?: Canvas) {
  if (!l.adjust) return;
  if (adjustReference) return applyAdjustmentLayerReference(doc, l, target, o, clipBase);
  // target is region-sized; get/putImageData ignore the transform, so they work in surface pixels
  const x = ctx2d(target), w = target.width, h = target.height;
  const img = x.getImageData(0, 0, w, h), d = img.data;
  const fn = adjuster(l.adjust.type, l.adjust.params);
  const mask = adjustMaskData(doc, l, o, w, h);
  const clip = clipBase ? ctx2d(clipBase).getImageData(0, 0, w, h).data : null;
  if (fn.luts && !clip) lutLayer(fn.luts, l.opacity, mask, d);
  else gatherLayer(fn, l.opacity, mask, clip, d);
  x.putImageData(img, 0, 0);
}

function lutLayer(luts: NonNullable<Kernel['luts']>, op: number, mask: Uint8ClampedArray | null, d: Uint8ClampedArray) {
  if (!mask) {
    const t = luts.map(lut => { const m = new Uint8ClampedArray(256); mixTable(lut, op, m, 0); return m; });
    applyLut(d, t[0], t[1], t[2]);
    return;
  }
  // row m of each table = the mix for mask value m; rows are built on first use
  const t = luts.map(() => new Uint8ClampedArray(65536)), built = new Uint8Array(256);
  const d32 = new Uint32Array(d.buffer, d.byteOffset, d.length >> 2);
  const [tr, tg, tb] = t;
  for (let p = 0, i = 3; p < d32.length; p++, i += 4) {
    const m = mask[i];
    if (!built[m]) { built[m] = 1; const k = op * (m / 255); for (let c = 0; c < 3; c++) mixTable(luts[c], k, t[c], m << 8); }
    const v = d32[p], row = m << 8;
    d32[p] = (v & 0xff000000) | (tb[row | ((v >>> 16) & 255)] << 16) | (tg[row | ((v >>> 8) & 255)] << 8) | tr[row | (v & 255)];
  }
}

function gatherLayer(fn: Kernel, op: number, mask: Uint8ClampedArray | null, clip: Uint8ClampedArray | null, d: Uint8ClampedArray) {
  const d32 = new Uint32Array(d.buffer, d.byteOffset, d.length >> 2), n = d32.length;
  for (let p = 0; p < n;) {
    // gather up to CHUNK pixels that will change; transparent pixels stay transparent whatever
    // their colour, and k = 0 leaves a pixel as it is, so both are skipped
    let c = 0;
    for (; p < n && c < CHUNK; p++) {
      const i = p << 2;
      if (!d[i + 3]) continue;
      let k = op; // multiplied in the same order as the reference so the floats match
      if (mask) k *= mask[i + 3] / 255;
      if (clip) k *= clip[i + 3] / 255;
      if (k <= 0) continue;
      kbuf[c] = k; idx[c] = p; scratch32[c] = d32[p]; c++;
    }
    if (!c) continue;
    fn(scratch.subarray(0, c * 4));
    for (let j = 0; j < c; j++) {
      const k = kbuf[j], i = idx[j] << 2, q = j << 2;
      if (k >= 1) { d[i] = scratch[q]; d[i + 1] = scratch[q + 1]; d[i + 2] = scratch[q + 2]; }
      else { const r = d[i], g = d[i + 1], b = d[i + 2]; d[i] = r + (scratch[q] - r) * k; d[i + 1] = g + (scratch[q + 1] - g) * k; d[i + 2] = b + (scratch[q + 2] - b) * k; }
    }
  }
}

/** Reference implementation (whole image at once), kept for the e2e equivalence check. */
function applyAdjustmentLayerReference(doc: Doc, l: Layer, target: Canvas, o: CompositeOpts, clipBase?: Canvas) {
  const x = ctx2d(target), w = target.width, h = target.height;
  const img = x.getImageData(0, 0, w, h);
  const orig = new Uint8ClampedArray(img.data);
  applyAdjustment(l.adjust!.type, l.adjust!.params, img.data);
  const mask = adjustMaskData(doc, l, o, w, h);
  const clip = clipBase ? ctx2d(clipBase).getImageData(0, 0, w, h).data : null;
  const op = l.opacity, d = img.data;
  if (op < 1 || mask || clip) {
    for (let i = 0; i < d.length; i += 4) {
      let k = op;
      if (mask) k *= mask[i + 3] / 255;
      if (clip) k *= clip[i + 3] / 255;
      if (k >= 1) continue;
      d[i] = orig[i] + (d[i] - orig[i]) * k; d[i + 1] = orig[i + 1] + (d[i + 1] - orig[i + 1]) * k; d[i + 2] = orig[i + 2] + (d[i + 2] - orig[i + 2]) * k; d[i + 3] = orig[i + 3];
    }
  }
  x.putImageData(img, 0, 0);
}

// ---- content bounds ----
// A layer only changes the pixels under its non-transparent content: every blend mode leaves the
// backdrop as it is where the source is fully transparent. So each layer is rendered and blended
// only over (its content bounds) x (render region), and skipped when that is empty. Region renders
// are already exact (see CompositeOpts.region), so this gives the same pixels as blending the
// whole surface.
const boundsCache = new WeakMap<Canvas, { v: number; r: Rect | null }>();
const STRIP = 32;
/** Renders at least this big may read pixels to find bounds; smaller (dirty-rect) renders use what is cached. */
let scanMinPx = 1 << 20;
/** Test hook: lets small renders scan too, so small test documents exercise the bounds cache. */
export function setBoundsScanMin(px: number) { scanMinPx = px; }

/** Tight bounds of a canvas' non-transparent pixels (null when empty), read in edge strips so mostly opaque or mostly empty canvases stay cheap. */
function alphaBounds(c: Canvas): Rect | null {
  const x = ctx2d(c), w = c.width, h = c.height;
  const rowsHit = (y0: number, n: number, fromEnd: boolean): number => { // first/last row with content in [y0, y0+n), or -1
    const d = new Uint32Array(x.getImageData(0, y0, w, n).data.buffer);
    for (let k = 0; k < n; k++) { const r = fromEnd ? n - 1 - k : k; for (let i = r * w, e = i + w; i < e; i++) if (d[i] >>> 24) return y0 + r; }
    return -1;
  };
  let top = -1;
  for (let y = 0; y < h && top < 0; y += STRIP) top = rowsHit(y, Math.min(STRIP, h - y), false);
  if (top < 0) return null;
  let bottom = -1;
  for (let y = h; y > top && bottom < 0; y -= STRIP) { const y0 = Math.max(top, y - STRIP); bottom = rowsHit(y0, y - y0, true); }
  const hh = bottom - top + 1;
  const colsHit = (x0: number, n: number, fromEnd: boolean): number => {
    const d = new Uint32Array(x.getImageData(x0, top, n, hh).data.buffer);
    for (let k = 0; k < n; k++) { const cx = fromEnd ? n - 1 - k : k; for (let i = cx; i < d.length; i += n) if (d[i] >>> 24) return x0 + cx; }
    return -1;
  };
  let left = -1;
  for (let xx = 0; xx < w && left < 0; xx += STRIP) left = colsHit(xx, Math.min(STRIP, w - xx), false);
  let right = -1;
  for (let xx = w; xx > left && right < 0; xx -= STRIP) { const x0 = Math.max(left, xx - STRIP); right = colsHit(x0, xx - x0, true); }
  return { x: left, y: top, w: right - left + 1, h: hh };
}

/**
 * Doc-space rect that holds every pixel the layer's rendered surface could cover (null: nothing).
 * Conservative: falls back to the whole canvas (or doc) whenever it can't tell cheaply. `scan`
 * allows reading pixels to tighten bounds that aren't cached yet.
 */
function contentBounds(doc: Doc, l: Layer, o: CompositeOpts, scan: boolean): Rect | null {
  const all = { x: 0, y: 0, w: doc.w, h: doc.h };
  if (o.live && o.live.layerId === l.id) return all;
  if (hasStyles(l)) return all;
  if (l.kind === 'group') {
    let r: Rect | null = null;
    for (const c of l.children) if (c.visible && c.id !== o.hideId && c.kind !== 'adjustment') {
      r = rectUnion(r, contentBounds(doc, c, o, scan));
      if (r && r.w >= doc.w && r.h >= doc.h) break;
    }
    return r;
  }
  if (l.kind === 'adjustment') return all;
  const c = l.canvas;
  let cb: Rect | null = { x: 0, y: 0, w: c.width, h: c.height };
  const hit = boundsCache.get(c);
  if (hit && hit.v === l.version) cb = hit.r;
  else if (scan) { cb = alphaBounds(c); boundsCache.set(c, { v: l.version, r: cb }); }
  return cb && rectIntersect({ x: cb.x + l.x, y: cb.y + l.y, w: cb.w, h: cb.h }, all);
}

/** Composites layers onto target, which must be region-sized (doc-sized when o.region is unset). */
export function renderList(doc: Doc, layers: Layer[], target: Canvas, o: CompositeOpts) {
  const tx = ctx2d(target), reg = regionOf(doc, o);
  const scan = !boundsReference && reg.w * reg.h >= scanMinPx;
  for (let i = 0; i < layers.length; i++) {
    const l = layers[i];
    // collect clipped layers that sit on top of this one
    let j = i + 1;
    const clipped: Layer[] = [];
    while (j < layers.length && layers[j].clip && l.kind !== 'adjustment') { clipped.push(layers[j]); j++; }
    const skip = () => { i = j - 1; };
    if (!l.visible || l.id === o.hideId) { skip(); continue; }
    if (l.kind === 'adjustment') { applyAdjustmentLayer(doc, l, target, o); continue; }
    // render this layer (and anything clipped to it) only where its content is
    const b = boundsReference ? reg : contentBounds(doc, l, o, scan);
    const sub = b && rectIntersect(b, reg);
    if (!sub) { skip(); continue; }
    const so: CompositeOpts = sub.x === reg.x && sub.y === reg.y && sub.w === reg.w && sub.h === reg.h ? o : { ...o, region: sub };
    const { x: rx, y: ry } = sub;
    const surf = layerSurface(doc, l, so);
    const visClipped = clipped.filter(c => c.visible && c.id !== o.hideId);
    if (visClipped.length) {
      const base = surface(doc, so), bx = ctx2d(base);
      bx.drawImage(surf, rx, ry);
      const acc = surface(doc, so), ax = ctx2d(acc);
      ax.drawImage(surf, rx, ry);
      for (const c of visClipped) {
        if (c.kind === 'adjustment') { applyAdjustmentLayer(doc, c, acc, so, base); continue; }
        const cs = layerSurface(doc, c, so);
        // clip to base alpha first so blending only affects covered pixels
        const cx = ctx2d(cs); cx.globalCompositeOperation = 'destination-in'; cx.drawImage(base, rx, ry); cx.globalCompositeOperation = 'source-over';
        ax.globalAlpha = c.opacity; ax.globalCompositeOperation = c.blend === 'source-over' ? 'source-atop' : c.blend;
        ax.drawImage(cs, rx, ry);
        ax.globalAlpha = 1; ax.globalCompositeOperation = 'source-over';
        pool.put(cs);
      }
      ax.globalCompositeOperation = 'destination-in'; ax.drawImage(base, rx, ry); ax.globalCompositeOperation = 'source-over';
      pool.put(surf, base);
      tx.globalAlpha = l.opacity; tx.globalCompositeOperation = l.blend;
      tx.drawImage(acc, rx, ry);
      pool.put(acc);
    } else {
      tx.globalAlpha = l.opacity; tx.globalCompositeOperation = l.blend;
      tx.drawImage(surf, rx, ry);
      pool.put(surf);
    }
    tx.globalAlpha = 1; tx.globalCompositeOperation = 'source-over';
    skip();
  }
}

/** Clamps a doc-space rect to the doc and snaps it outward to whole pixels. */
export function regionClamp(doc: Doc, r: Rect): Rect | null {
  const x0 = Math.max(0, Math.floor(r.x)), y0 = Math.max(0, Math.floor(r.y));
  const x1 = Math.min(doc.w, Math.ceil(r.x + r.w)), y1 = Math.min(doc.h, Math.ceil(r.y + r.h));
  return x1 > x0 && y1 > y0 ? { x: x0, y: y0, w: x1 - x0, h: y1 - y0 } : null;
}

/**
 * Composites the document into `out` (resized to doc size). With o.region, only that rect of `out`
 * is re-rendered and the rest is left as is (out must already hold a composite of this doc).
 */
export function composite(doc: Doc, out: Canvas, o: CompositeOpts = {}): Canvas {
  const x = ctx2d(out);
  const r = o.region && regionClamp(doc, o.region);
  if (o.region && out.width === doc.w && out.height === doc.h && !staleGroupStyles(doc, doc.layers, o)) {
    if (!r) return out;
    if (r.w < doc.w || r.h < doc.h) {
      const s = surface(doc, { ...o, region: r });
      renderList(doc, doc.layers, s, { ...o, region: r });
      x.clearRect(r.x, r.y, r.w, r.h);
      x.drawImage(s, r.x, r.y);
      pool.put(s);
      return out;
    }
  }
  if (out.width !== doc.w || out.height !== doc.h) { out.width = doc.w; out.height = doc.h; }
  x.clearRect(0, 0, doc.w, doc.h);
  renderList(doc, doc.layers, out, { ...o, region: undefined });
  return out;
}

export function compositeNew(doc: Doc, o: CompositeOpts = {}): Canvas {
  return composite(doc, createCanvas(doc.w, doc.h), o);
}

/** Renders a single layer (with styles + mask) to a new doc-sized canvas, ignoring visibility of others. */
export function renderLayerAlone(doc: Doc, l: Layer): Canvas {
  const s = layerSurface(doc, l, {});
  const c = createCanvas(doc.w, doc.h);
  ctx2d(c).drawImage(s, 0, 0);
  pool.put(s);
  return c;
}
