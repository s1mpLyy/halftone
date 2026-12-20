import { app } from '../core/app';
import { Doc, type Layer, type LayerStyles, type PatternData, newLayer, bump } from '../core/doc';
import { BUILTIN_PATTERNS, PATTERN_MAX, bytesToBase64 } from '../core/fill';
import { applyPixelOp, cannotPaint, clipToSelection, paintTarget, pixelEdit } from '../core/edit';
import { resizeImage, resizeCanvas, rotateDoc, sizeProblem } from '../core/docops';
import { colorRange, combine, grow, shrink } from '../core/selection';
import { type Canvas, createCanvas, ctx2d, el, hexToRgb, debounce, clamp } from '../core/util';
import { ADJUSTMENTS, type AdjustType, adjustDef } from '../ops/adjust';
import { FILTERS, type FilterDef, bilinearSample } from '../ops/filters';
import { runOp } from '../ops/runner';
import { compositeNew } from '../render/composite';
import { view } from '../render/view';
import { checkbox, colorInput, numberInput, select, slider, segmented } from './controls';
import { dialog, alertDialog } from './dialog';
import { adjustEditor, histogram, paramsEditor } from './params';

// ---------------- New document ----------------
const PRESETS: [string, number, number][] = [['Custom', 0, 0], ['1920 × 1080 (HD)', 1920, 1080], ['3840 × 2160 (4K)', 3840, 2160], ['1080 × 1080 (Square post)', 1080, 1080], ['1080 × 1920 (Story)', 1080, 1920], ['1200 × 630 (Link preview)', 1200, 630], ['2480 × 3508 (A4 300 dpi)', 2480, 3508], ['800 × 600', 800, 600]];
export function newDocDialog() {
  const o = { w: 1280, h: 720, bg: 'white' as 'white' | 'transparent' | 'color', color: '#ffffff', name: 'Untitled', preset: PRESETS[0] };
  const wIn = numberInput('Width (px)', o, 'w', 1, 16000), hIn = numberInput('Height (px)', o, 'h', 1, 16000);
  const nameIn = el('input', { value: o.name, class: 'num wide' }) as HTMLInputElement;
  const body = [
    el('label', { class: 'row' }, el('span', {}, 'Name'), nameIn),
    select('Preset', o, 'preset', PRESETS.map(p => [p[0], p] as [string, any]), (p) => { if (p[1]) { o.w = p[1]; o.h = p[2]; (wIn.querySelector('input') as HTMLInputElement).value = String(p[1]); (hIn.querySelector('input') as HTMLInputElement).value = String(p[2]); } }),
    wIn, hIn,
    select('Background', o, 'bg', [['White', 'white'], ['Transparent', 'transparent'], ['Color…', 'color']]),
    colorInput('Background color', o, 'color'),
  ];
  dialog('New Image', body, { ok: 'Create', onOk: () => {
    const why = sizeProblem(Math.round(o.w), Math.round(o.h)); if (why) { app.toast(why, 'error'); return false; }
    const d = new Doc(Math.round(o.w), Math.round(o.h), nameIn.value || 'Untitled');
    const l = newLayer('raster', d.w, d.h, 'Background');
    if (o.bg !== 'transparent') { const x = ctx2d(l.canvas); x.fillStyle = o.bg === 'white' ? '#ffffff' : o.color; x.fillRect(0, 0, d.w, d.h); }
    d.layers.push(l); d.activeId = l.id; d.dirty = false;
    app.openDoc(d);
  } });
}

// ---------------- Image / canvas size ----------------
export function imageSizeDialog() {
  const d = app.doc!; const o = { w: d.w, h: d.h, keep: true, pct: 100, smooth: true };
  const ratio = d.w / d.h;
  const wI = el('input', { type: 'number', value: o.w, min: 1, max: 30000, class: 'num wide' }) as HTMLInputElement;
  const hI = el('input', { type: 'number', value: o.h, min: 1, max: 30000, class: 'num wide' }) as HTMLInputElement;
  const pI = el('input', { type: 'number', value: 100, min: 1, max: 1000, class: 'num wide' }) as HTMLInputElement;
  wI.oninput = () => { o.w = +wI.value; if (o.keep) { o.h = Math.max(1, Math.round(o.w / ratio)); hI.value = String(o.h); } pI.value = String(Math.round((o.w / d.w) * 100)); };
  hI.oninput = () => { o.h = +hI.value; if (o.keep) { o.w = Math.max(1, Math.round(o.h * ratio)); wI.value = String(o.w); } pI.value = String(Math.round((o.h / d.h) * 100)); };
  pI.oninput = () => { const k = +pI.value / 100; o.w = Math.max(1, Math.round(d.w * k)); o.h = Math.max(1, Math.round(d.h * k)); wI.value = String(o.w); hI.value = String(o.h); };
  dialog('Image Size', [
    el('label', { class: 'row' }, el('span', {}, 'Width (px)'), wI), el('label', { class: 'row' }, el('span', {}, 'Height (px)'), hI),
    el('label', { class: 'row' }, el('span', {}, 'Scale (%)'), pI),
    checkbox('Keep proportions', o, 'keep'), checkbox('Smooth resampling', o, 'smooth'),
  ], { onOk: () => {
    const w = Math.round(o.w), h = Math.round(o.h);
    const why = sizeProblem(w, h); if (why) { app.toast(why, 'error'); return false; }
    if (w !== d.w || h !== d.h) { resizeImage(d, w, h, o.smooth); view.fit(); }
  } });
}
export function canvasSizeDialog() {
  const d = app.doc!; const o = { w: d.w, h: d.h, ax: 0.5, ay: 0.5 };
  const grid = el('div', { class: 'anchor' });
  const draw = () => { grid.innerHTML = ''; for (const ay of [0, 0.5, 1]) for (const ax of [0, 0.5, 1]) grid.append(el('button', { class: 'anchor-btn' + (o.ax === ax && o.ay === ay ? ' on' : ''), onclick: () => { o.ax = ax; o.ay = ay; draw(); } })); };
  draw();
  dialog('Canvas Size', [numberInput('Width (px)', o, 'w', 1, 30000), numberInput('Height (px)', o, 'h', 1, 30000), el('div', { class: 'row' }, el('span', {}, 'Anchor'), grid)],
    { onOk: () => { resizeCanvas(d, Math.round(o.w), Math.round(o.h), o.ax, o.ay); view.fit(); } });
}
export function rotateDialog() {
  const o = { deg: 15, expand: true };
  dialog('Rotate Canvas', [numberInput('Angle (°)', o, 'deg', -360, 360, 0.1), checkbox('Enlarge canvas to fit', o, 'expand')],
    { onOk: () => { rotateDoc(app.doc!, o.deg, o.expand); view.fit(); } });
}

// ---------------- Pixel ops with preview ----------------
function previewer(label: string, run: (img: ImageData) => Promise<ImageData>) {
  const d = app.doc!, l = d.active!, target = paintTarget(d);
  const why = cannotPaint(d, l, target);
  if (why) { app.toast(why, 'error'); return null; }
  const canPreview = target === 'pixels';
  const src = canPreview ? ctx2d(l.canvas).getImageData(0, 0, l.canvas.width, l.canvas.height) : null;
  let sel: Canvas | null = null;
  if (d.selection && canPreview) { sel = createCanvas(l.canvas.width, l.canvas.height); ctx2d(sel).drawImage(d.selection, -l.x, -l.y); }
  let token = 0, enabled = true;
  const update = debounce(async () => {
    if (!canPreview) return;
    const t = ++token;
    if (!enabled) { view.live = null; view.invalidate(); return; }
    const out = await run(src!);
    if (t !== token || !enabled) return;
    const c = createCanvas(l.canvas.width, l.canvas.height), x = ctx2d(c);
    x.putImageData(out, 0, 0);
    if (sel) {
      x.globalCompositeOperation = 'destination-in'; x.drawImage(sel, 0, 0);
      x.globalCompositeOperation = 'destination-over';
      const orig = createCanvas(c.width, c.height); ctx2d(orig).putImageData(src!, 0, 0);
      const ox = ctx2d(orig); ox.globalCompositeOperation = 'destination-out'; ox.drawImage(sel, 0, 0);
      x.drawImage(orig, 0, 0);
    }
    view.live = { layerId: l.id, target: 'pixels', canvas: c, alpha: 1, op: 'source-over', replace: c, replaceX: l.x, replaceY: l.y };
    view.invalidate();
  }, 120);
  return {
    d, l, target, src,
    update,
    setEnabled(v: boolean) { enabled = v; update(); },
    clear() { token++; view.live = null; view.invalidate(); },
    async apply() { this.clear(); await applyPixelOp(d, l, target, label, run); },
  };
}

export function adjustDialog(type: AdjustType) {
  const def = adjustDef(type);
  const params = def.defaults();
  const pv = previewer(def.label, img => runOp('adjust', type, params, img));
  if (!pv) return;
  if (!def.params.length && type !== 'curves') { pv.apply(); return; }
  const o = { preview: true };
  const editor = adjustEditor(type, params, histogram(pv.src), () => pv.update(), () => {});
  dialog(def.label, [editor, checkbox('Preview', o, 'preview', v => pv.setEnabled(v))], {
    onOk: async () => { await pv.apply(); }, onCancel: () => pv.clear(),
  });
  pv.update();
}

export function filterDialog(f: FilterDef) {
  const params: any = Object.fromEntries(f.params.map(p => [p.key, p.def]));
  const pv = previewer(f.label.replace('…', ''), img => runOp('filter', f.type, params, img));
  if (!pv) return;
  const o = { preview: true };
  dialog(f.label.replace('…', ''), [paramsEditor(f.params, params, () => pv.update()), checkbox('Preview', o, 'preview', v => pv.setEnabled(v))], {
    onOk: async () => { await pv.apply(); }, onCancel: () => pv.clear(),
  });
  pv.update();
}
export const lastFilter: { f: FilterDef | null; params: any } = { f: null, params: null };

// ---------------- Adjustment layers ----------------
export function newAdjustmentLayer(type: AdjustType) {
  const d = app.doc!; const def = adjustDef(type);
  d.transact('New ' + def.label + ' Layer', () => {
    const l = newLayer('adjustment', 1, 1, def.label);
    l.adjust = { type, params: def.defaults() };
    l.mask = createCanvas(d.w, d.h);
    const mx = ctx2d(l.mask);
    if (d.selection) mx.drawImage(d.selection, 0, 0); else { mx.fillStyle = '#000'; mx.fillRect(0, 0, d.w, d.h); }
    d.addLayer(l);
  });
  if (d.selection) d.setSelection(null, 'Deselect');
}

// ---------------- Layer styles ----------------
export function defaultStyles(): Required<LayerStyles> {
  return {
    dropShadow: { enabled: false, color: '#000000', opacity: 0.6, angle: 120, distance: 8, size: 12 },
    stroke: { enabled: false, color: '#000000', opacity: 1, size: 3, position: 'outside' },
    outerGlow: { enabled: false, color: '#ffe08a', opacity: 0.75, size: 16 },
    innerGlow: { enabled: false, color: '#ffffff', opacity: 0.6, size: 10 },
    bevel: { enabled: false, size: 8, depth: 100, angle: 120, highlight: '#ffffff', shadow: '#000000', opacity: 0.6 },
    colorOverlay: { enabled: false, color: '#ff8a3d', opacity: 1 },
    innerShadow: { enabled: false, color: '#000000', opacity: 0.6, angle: 120, distance: 5, size: 8 },
    satin: { enabled: false, color: '#000000', opacity: 0.4, angle: 20, distance: 10, size: 14, invert: false },
    gradientOverlay: { enabled: false, opacity: 1, style: 'linear', angle: 90, scale: 100, reverse: false, stops: [{ pos: 0, color: '#000000', opacity: 1 }, { pos: 1, color: '#ffffff', opacity: 1 }] },
    patternOverlay: { enabled: false, opacity: 1, scale: 100, pattern: BUILTIN_PATTERNS[0] },
  };
}

/** Reads an image file into a pattern tile (scaled down to PATTERN_MAX on its longest side). */
async function patternFromFile(f: File): Promise<PatternData> {
  const bmp = await createImageBitmap(f);
  const k = Math.min(1, PATTERN_MAX / Math.max(bmp.width, bmp.height));
  const w = Math.max(1, Math.round(bmp.width * k)), h = Math.max(1, Math.round(bmp.height * k));
  const c = createCanvas(w, h), x = ctx2d(c); x.imageSmoothingQuality = 'high'; x.drawImage(bmp, 0, 0, w, h); bmp.close();
  const name = f.name.replace(/\.[^.]+$/, '') || 'Pattern';
  return { id: 'halftone-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8), name, w, h, data: bytesToBase64(x.getImageData(0, 0, w, h).data) };
}
export function layerStyleDialog() {
  const d = app.doc!, l = d.active;
  if (!l || l.kind === 'adjustment') { app.toast('Select a layer or group', 'error'); return; }
  const before = d.capture();
  const st: Required<LayerStyles> = { ...defaultStyles(), ...structuredClone(l.styles || {}) } as any;
  const upd = () => { l.styles = structuredClone(st); bump(l); view.invalidate(); };
  const sec = (title: string, o: any, kids: HTMLElement[]) => el('fieldset', { class: 'fx' }, el('legend', {}, checkbox(title, o, 'enabled', upd)), ...kids);
  const S = (label: string, o: any, k: string, min: number, max: number, step = 1) => slider(label, o, k, min, max, step, upd);
  const C = (label: string, o: any, k: string) => colorInput(label, o, k, upd);
  const body = el('div', { class: 'fx-grid' },
    sec('Drop Shadow', st.dropShadow, [C('Color', st.dropShadow, 'color'), S('Opacity', st.dropShadow, 'opacity', 0, 1, 0.01), S('Angle', st.dropShadow, 'angle', -180, 180), S('Distance', st.dropShadow, 'distance', 0, 200), S('Size', st.dropShadow, 'size', 0, 150)]),
    sec('Stroke', st.stroke, [C('Color', st.stroke, 'color'), S('Size', st.stroke, 'size', 1, 100), S('Opacity', st.stroke, 'opacity', 0, 1, 0.01), select('Position', st.stroke, 'position', [['Outside', 'outside'], ['Inside', 'inside'], ['Center', 'center']], upd)]),
    sec('Outer Glow', st.outerGlow, [C('Color', st.outerGlow, 'color'), S('Opacity', st.outerGlow, 'opacity', 0, 1, 0.01), S('Size', st.outerGlow, 'size', 1, 150)]),
    sec('Inner Glow', st.innerGlow, [C('Color', st.innerGlow, 'color'), S('Opacity', st.innerGlow, 'opacity', 0, 1, 0.01), S('Size', st.innerGlow, 'size', 1, 150)]),
    sec('Bevel', st.bevel, [S('Size', st.bevel, 'size', 1, 100), S('Depth', st.bevel, 'depth', 1, 500), S('Angle', st.bevel, 'angle', -180, 180), C('Highlight', st.bevel, 'highlight'), C('Shadow', st.bevel, 'shadow'), S('Opacity', st.bevel, 'opacity', 0, 1, 0.01)]),
    sec('Color Overlay', st.colorOverlay, [C('Color', st.colorOverlay, 'color'), S('Opacity', st.colorOverlay, 'opacity', 0, 1, 0.01)]),
    sec('Inner Shadow', st.innerShadow, [C('Color', st.innerShadow, 'color'), S('Opacity', st.innerShadow, 'opacity', 0, 1, 0.01), S('Angle', st.innerShadow, 'angle', -180, 180), S('Distance', st.innerShadow, 'distance', 0, 200), S('Size', st.innerShadow, 'size', 0, 150)]),
    sec('Satin', st.satin, [C('Color', st.satin, 'color'), S('Opacity', st.satin, 'opacity', 0, 1, 0.01), S('Angle', st.satin, 'angle', -180, 180), S('Distance', st.satin, 'distance', 1, 250), S('Size', st.satin, 'size', 0, 250), checkbox('Invert', st.satin, 'invert', upd)]),
    gradientSection(st.gradientOverlay, sec, S, upd),
    patternSection(st.patternOverlay, sec, S, upd),
  );
  dialog('Layer Style', body, { wide: true,
    onOk: () => { upd(); d.history.pushSnapshot('Layer Style', before, d.capture()); d.events.emit('layers'); },
    onCancel: () => { d.restore(before); } });
}

type Sec = (title: string, o: any, kids: HTMLElement[]) => HTMLElement;
type Sl = (label: string, o: any, k: string, min: number, max: number, step?: number) => HTMLElement;
function gradientSection(g: Required<LayerStyles>['gradientOverlay'], sec: Sec, S: Sl, upd: () => void) {
  if (!g.stops?.length) g.stops = [{ pos: 0, color: '#000000', opacity: 1 }, { pos: 1, color: '#ffffff', opacity: 1 }];
  g.stops.sort((a, b) => a.pos - b.pos);
  // the dialog edits the two end colours; any stops in between (from a PSD) are kept as they are
  const ends = { start: g.stops[0].color, end: g.stops[g.stops.length - 1].color };
  const setEnds = () => {
    if (g.stops.length < 2) g.stops.push({ pos: 1, color: ends.end, opacity: 1 });
    g.stops[0].color = ends.start; g.stops[g.stops.length - 1].color = ends.end; upd();
  };
  const mid = g.stops.length > 2 ? el('div', { class: 'hint' }, `${g.stops.length - 2} colour stop${g.stops.length > 3 ? 's' : ''} in between kept`) : null;
  return sec('Gradient Overlay', g, [
    colorInput('From', ends, 'start', setEnds), colorInput('To', ends, 'end', setEnds), ...(mid ? [mid] : []),
    select('Style', g, 'style', [['Linear', 'linear'], ['Radial', 'radial'], ['Angle', 'angle'], ['Reflected', 'reflected'], ['Diamond', 'diamond']], upd),
    S('Angle', g, 'angle', -180, 180), S('Scale', g, 'scale', 10, 150), S('Opacity', g, 'opacity', 0, 1, 0.01), checkbox('Reverse', g, 'reverse', upd),
  ]);
}
function patternSection(p: Required<LayerStyles>['patternOverlay'], sec: Sec, S: Sl, upd: () => void) {
  const wrap = el('div', { class: 'fx-pattern' });
  const build = () => {
    const opts: [string, PatternData][] = BUILTIN_PATTERNS.map(b => [b.name, b]);
    const cur = BUILTIN_PATTERNS.find(b => b.id === p.pattern?.id);
    if (cur) p.pattern = cur; else if (p.pattern) opts.unshift([p.pattern.name || 'Pattern', p.pattern]);
    const file = el('input', { type: 'file', accept: 'image/*', style: 'display:none' }) as HTMLInputElement;
    file.addEventListener('change', async () => {
      const f = file.files?.[0]; if (!f) return;
      try { p.pattern = await patternFromFile(f); p.enabled = true; upd(); build(); }
      catch { app.toast('That image couldn’t be read', 'error'); }
    });
    wrap.replaceChildren(select('Pattern', p, 'pattern', opts, upd), el('button', { class: 'btn', onclick: () => file.click() }, 'Load image…'), file);
  };
  build();
  return sec('Pattern Overlay', p, [wrap, S('Scale', p, 'scale', 1, 1000), S('Opacity', p, 'opacity', 0, 1, 0.01)]);
}

// ---------------- Selection dialogs ----------------
export function colorRangeDialog() {
  const d = app.doc!;
  const img = ctx2d(compositeNew(d)).getImageData(0, 0, d.w, d.h);
  const o = { fuzz: 40, color: app.fg, mode: 'new' as any };
  const prev = createCanvas(240, Math.round((240 * d.h) / d.w)); prev.className = 'cr-prev';
  let mask: Canvas | null = null;
  const draw = debounce(() => {
    const c = hexToRgb(o.color);
    mask = colorRange(img, c.r, c.g, c.b, o.fuzz * 2.55);
    const x = ctx2d(prev); x.fillStyle = '#000'; x.fillRect(0, 0, prev.width, prev.height);
    const w = createCanvas(d.w, d.h), wx = ctx2d(w); wx.drawImage(mask, 0, 0); wx.globalCompositeOperation = 'source-in'; wx.fillStyle = '#fff'; wx.fillRect(0, 0, d.w, d.h);
    x.drawImage(w, 0, 0, prev.width, prev.height);
  }, 80);
  prev.addEventListener('click', e => {
    const r = prev.getBoundingClientRect(), px = Math.floor(((e.clientX - r.left) / r.width) * d.w), py = Math.floor(((e.clientY - r.top) / r.height) * d.h);
    const i = (py * d.w + px) * 4; o.color = '#' + [img.data[i], img.data[i + 1], img.data[i + 2]].map(v => v.toString(16).padStart(2, '0')).join('');
    (colorEl.querySelector('input') as HTMLInputElement).value = o.color; draw();
  });
  const colorEl = colorInput('Color', o, 'color', draw);
  dialog('Color Range', [colorEl, slider('Fuzziness', o, 'fuzz', 1, 100, 1, draw), el('div', { class: 'hint' }, 'Click the preview to pick a color'), prev,
    select('Mode', o, 'mode', [['New selection', 'new'], ['Add', 'add'], ['Subtract', 'subtract'], ['Intersect', 'intersect']])],
    { onOk: () => { if (mask) d.setSelection(combine(d.w, d.h, d.selection, mask, o.mode), 'Color Range'); } });
  draw();
}

// ---------------- Fill / stroke ----------------
export function fillDialog() {
  const d = app.doc!, l = d.active, target = paintTarget(d);
  const why = cannotPaint(d, l, target); if (why) { app.toast(why, 'error'); return; }
  const o = { what: 'fg', color: '#808080', opacity: 1, blend: 'source-over' as GlobalCompositeOperation, preserve: false };
  dialog('Fill', [select('Contents', o, 'what', [['Foreground color', 'fg'], ['Background color', 'bg'], ['Color…', 'color'], ['50% gray', 'gray'], ['Black', 'black'], ['White', 'white']]),
    colorInput('Color', o, 'color'), slider('Opacity', o, 'opacity', 0.01, 1, 0.01), checkbox('Preserve transparency', o, 'preserve')],
  { onOk: () => {
    const col = { fg: app.fg, bg: app.bg, color: o.color, gray: '#808080', black: '#000000', white: '#ffffff' }[o.what]!;
    const f = createCanvas(d.w, d.h), x = ctx2d(f); x.fillStyle = target === 'mask' ? '#000' : col; x.fillRect(0, 0, d.w, d.h);
    clipToSelection(d, f);
    const hide = target === 'mask' && hexToRgb(col).r < 128;
    pixelEdit(d, l!, target, { x: 0, y: 0, w: d.w, h: d.h }, 'Fill', c => { c.globalAlpha = o.opacity; c.globalCompositeOperation = hide ? 'destination-out' : o.preserve ? 'source-atop' : 'source-over'; c.drawImage(f, 0, 0); });
  } });
}
export function strokeDialog() {
  const d = app.doc!, l = d.active;
  if (!d.selection) { app.toast('Make a selection first', 'error'); return; }
  const why = cannotPaint(d, l, 'pixels'); if (why) { app.toast(why, 'error'); return; }
  const o = { width: 4, color: app.fg, where: 'center' };
  dialog('Stroke Selection', [numberInput('Width (px)', o, 'width', 1, 250), colorInput('Color', o, 'color'), select('Location', o, 'where', [['Inside', 'inside'], ['Center', 'center'], ['Outside', 'outside']])], { onOk: async () => {
    const sel = d.selection!;
    const w = o.width;
    const outer = o.where === 'inside' ? sel : grow(sel, o.where === 'center' ? w / 2 : w);
    const inner = o.where === 'outside' ? sel : shrink(d.w, d.h, sel, o.where === 'center' ? w / 2 : w);
    const ring = createCanvas(d.w, d.h), x = ctx2d(ring);
    x.drawImage(outer, 0, 0); if (inner) { x.globalCompositeOperation = 'destination-out'; x.drawImage(inner, 0, 0); }
    x.globalCompositeOperation = 'source-in'; x.fillStyle = o.color; x.fillRect(0, 0, d.w, d.h);
    pixelEdit(d, l!, 'pixels', { x: 0, y: 0, w: d.w, h: d.h }, 'Stroke', c => c.drawImage(ring, 0, 0));
  } });
}

// ---------------- Liquify ----------------
export function liquifyDialog() {
  const d = app.doc!, l = d.active;
  const why = cannotPaint(d, l, 'pixels'); if (why || d.editMask) { app.toast(why || 'Liquify works on layer pixels', 'error'); return; }
  const L = l!;
  const W = L.canvas.width, H = L.canvas.height;
  const k = Math.min(1, 760 / W, 480 / H);
  const pw = Math.max(1, Math.round(W * k)), ph = Math.max(1, Math.round(H * k));
  const small = createCanvas(pw, ph); const sx = ctx2d(small); sx.imageSmoothingQuality = 'high'; sx.drawImage(L.canvas, 0, 0, pw, ph);
  const src = sx.getImageData(0, 0, pw, ph);
  const fx = new Float32Array(pw * ph), fy = new Float32Array(pw * ph);
  const out = new ImageData(pw, ph);
  const cv = createCanvas(pw, ph); cv.className = 'liq-canvas';
  const o = { tool: 'push', size: 80, strength: 0.5 };
  const render = () => {
    for (let y = 0; y < ph; y++) for (let x = 0; x < pw; x++) { const i = y * pw + x; bilinearSample(src.data, pw, ph, x + fx[i], y + fy[i], out.data, i * 4); }
    const c = ctx2d(cv); c.clearRect(0, 0, pw, ph);
    c.fillStyle = '#ddd'; c.fillRect(0, 0, pw, ph);
    const t = createCanvas(pw, ph); ctx2d(t).putImageData(out, 0, 0); c.drawImage(t, 0, 0);
  };
  const sampleField = (f: Float32Array, x: number, y: number) => {
    x = clamp(x, 0, pw - 1.001); y = clamp(y, 0, ph - 1.001);
    const x0 = x | 0, y0 = y | 0, ax = x - x0, ay = y - y0, i = y0 * pw + x0;
    return (f[i] * (1 - ax) + f[i + 1] * ax) * (1 - ay) + (f[i + pw] * (1 - ax) + f[i + pw + 1] * ax) * ay;
  };
  let last: { x: number; y: number } | null = null;
  const stamp = (cx: number, cy: number, dx: number, dy: number) => {
    const r = (o.size * k) / 2, s = o.strength;
    const x0 = Math.max(0, Math.floor(cx - r)), x1 = Math.min(pw - 1, Math.ceil(cx + r)), y0 = Math.max(0, Math.floor(cy - r)), y1 = Math.min(ph - 1, Math.ceil(cy + r));
    const ofx = o.tool === 'push' ? fx.slice() : fx, ofy = o.tool === 'push' ? fy.slice() : fy;
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
      const dd = Math.hypot(x - cx, y - cy) / r; if (dd >= 1) continue;
      const w = (1 - dd * dd) ** 2 * s, i = y * pw + x;
      if (o.tool === 'push') { fx[i] = sampleField(ofx, x - dx * w, y - dy * w) - dx * w; fy[i] = sampleField(ofy, x - dx * w, y - dy * w) - dy * w; }
      else if (o.tool === 'bloat' || o.tool === 'pucker') { const sg = o.tool === 'bloat' ? -1 : 1; fx[i] += sg * (x - cx) * w * 0.08; fy[i] += sg * (y - cy) * w * 0.08; }
      else if (o.tool === 'twirl') { const a = 0.06 * w, px = x - cx + fx[i], py = y - cy + fy[i]; const nx = px * Math.cos(a) - py * Math.sin(a), ny = px * Math.sin(a) + py * Math.cos(a); fx[i] = nx - (x - cx); fy[i] = ny - (y - cy); }
      else if (o.tool === 'restore') { fx[i] *= 1 - w * 0.3; fy[i] *= 1 - w * 0.3; }
    }
  };
  cv.addEventListener('pointerdown', e => {
    try { cv.setPointerCapture(e.pointerId); } catch { /* pointer already gone */ }
    const r = cv.getBoundingClientRect(); last = { x: ((e.clientX - r.left) / r.width) * pw, y: ((e.clientY - r.top) / r.height) * ph };
    let hold = 0;
    const tick = () => { if (!last || o.tool === 'push') return; stamp(last.x, last.y, 0, 0); render(); hold = requestAnimationFrame(tick); };
    tick();
    const mv = (ev: PointerEvent) => {
      const p = { x: ((ev.clientX - r.left) / r.width) * pw, y: ((ev.clientY - r.top) / r.height) * ph };
      if (o.tool === 'push' && last) stamp(p.x, p.y, p.x - last.x, p.y - last.y);
      last = p; if (o.tool === 'push') render();
    };
    const up = () => { cancelAnimationFrame(hold); last = null; cv.removeEventListener('pointermove', mv); cv.removeEventListener('pointerup', up); };
    cv.addEventListener('pointermove', mv); cv.addEventListener('pointerup', up);
  });
  render();
  dialog('Liquify', [
    segmented(o, 'tool', [['Push', 'push'], ['Twirl', 'twirl'], ['Pucker', 'pucker'], ['Bloat', 'bloat'], ['Restore', 'restore']]),
    slider('Brush size', o, 'size', 5, 800), slider('Strength', o, 'strength', 0.05, 1, 0.01),
    el('div', { class: 'liq-wrap' }, cv),
  ], { wide: true, ok: 'Apply', onOk: async () => {
    const full = ctx2d(L.canvas).getImageData(0, 0, W, H);
    await applyPixelOp(d, L, 'pixels', 'Liquify', img => {
      const res = new ImageData(W, H);
      for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
        const qx = x * k, qy = y * k;
        const dx = sampleField(fx, qx, qy) / k, dy = sampleField(fy, qx, qy) / k;
        bilinearSample(full.data, W, H, x + dx, y + dy, res.data, (y * W + x) * 4);
      }
      void img; return res;
    });
  } });
}

// ---------------- Help ----------------
export function shortcutsDialog() {
  const rows: [string, string][] = [
    ['V', 'Move'], ['M', 'Marquee'], ['L', 'Lasso'], ['W', 'Magic wand'], ['C', 'Crop'], ['I', 'Eyedropper'], ['J', 'Healing'], ['S', 'Clone stamp'], ['B', 'Brush / pencil'], ['E', 'Eraser'],
    ['G', 'Gradient / bucket'], ['R', 'Blur / sharpen / smudge'], ['O', 'Dodge / burn'], ['T', 'Text'], ['P', 'Pen'], ['U', 'Shapes'], ['H', 'Hand'], ['Z', 'Zoom'],
    ['Shift + tool key', 'Cycle tools in a group'], ['[ / ]', 'Brush size'], ['X', 'Swap colors'], ['D', 'Default colors'], ['Space + drag', 'Pan'], ['Ctrl + wheel', 'Zoom'],
    ['Ctrl+Z / Ctrl+Shift+Z', 'Undo / redo'], ['Ctrl+T', 'Free transform'], ['Ctrl+A / Ctrl+D', 'Select all / deselect'], ['Ctrl+Shift+I', 'Invert selection'], ['Ctrl+J', 'Duplicate layer'],
    ['Ctrl+Shift+N', 'New layer'], ['Ctrl+E', 'Merge down'], ['Ctrl+0 / Ctrl+1', 'Fit / 100%'], ['Ctrl+O / Ctrl+S', 'Open / save project'], ['Delete', 'Clear selection'],
  ];
  alertDialog('Keyboard shortcuts', el('table', { class: 'keys' }, ...rows.map(([k, v]) => el('tr', {}, el('td', {}, el('kbd', {}, k)), el('td', {}, v)))));
}
export function aboutDialog() {
  alertDialog('About Halftone', el('div', {},
    el('p', {}, 'Halftone is a photo editor that runs entirely in your browser. Your images never leave this device: there is no server, account or upload.'),
    el('p', {}, 'Open-source parts: ag-psd (PSD files), UTIF.js (TIFF), gifenc (GIF).')));
}

export { ADJUSTMENTS, FILTERS };
