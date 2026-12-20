import { app } from '../core/app';
import { type Doc, type Layer, type PathPoint, type ShapeData, type TextData, newLayer, refreshVector, textMetrics, fontString } from '../core/doc';
import { el, normRect } from '../core/util';
import { view } from '../render/view';
import { checkbox, colorInput, numberInput, segmented, select, slider } from '../ui/controls';
import { ICONS } from '../ui/icons';
import type { PointerInfo, Tool } from './tool';

// ---------------- Text ----------------
export const FONTS = ['Inter', 'Arial', 'Helvetica', 'Georgia', 'Times New Roman', 'Courier New', 'Verdana', 'Trebuchet MS', 'Tahoma', 'Impact', 'Comic Sans MS', 'Palatino', 'Garamond', 'system-ui', 'serif', 'sans-serif', 'monospace', 'cursive'];
let localFontsLoaded = false;
export async function loadLocalFonts(): Promise<boolean> {
  if (localFontsLoaded) return true;
  const q = (window as any).queryLocalFonts;
  if (!q) { app.toast('This browser can’t list installed fonts. Type a font name instead.', 'error'); return false; }
  try {
    const fonts = await q();
    const fams = new Set<string>(fonts.map((f: any) => f.family));
    for (const f of fams) if (!FONTS.includes(f)) FONTS.push(f);
    FONTS.sort((a, b) => a.localeCompare(b));
    localFontsLoaded = true;
    app.toast(`Loaded ${fams.size} installed fonts`);
    return true;
  } catch { app.toast('Font access was not allowed', 'error'); return false; }
}

export const textOpts: Omit<TextData, 'text' | 'x' | 'y' | 'color'> = { font: 'Arial', size: 48, bold: false, italic: false, align: 'left', lineHeight: 1.2, letterSpacing: 0 };

export class TextTool implements Tool {
  id = 'text'; label = 'Text'; icon = ICONS.text; key = 'T'; group = 'text';
  editing: { layer: Layer; ta: HTMLTextAreaElement; before: any; isNew: boolean; doc: Doc; off: () => void } | null = null;
  cursor = () => 'text';
  private textLayerAt(x: number, y: number): Layer | null {
    const d = app.doc!;
    const ls = d.all().filter(l => l.kind === 'text' && d.isVisible(l)).reverse();
    for (const l of ls) { const r = textMetrics(l.text!); if (x >= r.x - 4 && x <= r.x + r.w + 4 && y >= r.y - 4 && y <= r.y + r.h + 4) return l; }
    return null;
  }
  down(p: PointerInfo) {
    if (this.editing) { this.commit(); return; }
    const d = app.doc!;
    const hit = this.textLayerAt(p.x, p.y);
    const before = d.capture();
    let l: Layer, isNew = false;
    if (hit) { l = hit; d.activeId = l.id; }
    else {
      l = newLayer('text', d.w, d.h, 'Text');
      l.text = { ...textOpts, text: '', x: Math.round(p.x), y: Math.round(p.y - textOpts.size * textOpts.lineHeight / 2), color: app.fg };
      d.addLayer(l); isNew = true;
      refreshVector(l, d.w, d.h);
      d.events.emit('layers');
    }
    this.startEdit(l, before, isNew);
  }
  startEdit(l: Layer, before: any, isNew: boolean) {
    const ta = el('textarea', { class: 'text-editor', spellcheck: false }) as HTMLTextAreaElement;
    ta.value = l.text!.text;
    view.root.append(ta);
    // switching or closing the image finishes the edit in the image it started in
    const off = app.events.on('docs', () => { if (this.editing && app.doc !== this.editing.doc) this.commit(); });
    this.editing = { layer: l, ta, before, isNew, doc: app.doc!, off };
    this.position();
    ta.addEventListener('input', () => { l.text = { ...l.text!, text: ta.value }; l.name = ta.value.split('\n')[0].slice(0, 30) || 'Text'; refreshVector(l, app.doc!.w, app.doc!.h); this.position(); view.invalidate(); });
    ta.addEventListener('keydown', e => {
      e.stopPropagation();
      if (e.key === 'Escape' || (e.key === 'Enter' && (e.ctrlKey || e.metaKey))) { e.preventDefault(); this.commit(); }
    });
    // focus now, so keys typed right after the click land in the editor (input can run before a timer)
    ta.focus(); ta.select();
    setTimeout(() => { if (this.editing?.ta === ta && document.activeElement !== ta) ta.focus(); }, 0);
    view.extraOverlay = (c) => {
      const r = textMetrics(l.text!), a = view.toScreen(r.x, r.y), z = view.zoom;
      c.strokeStyle = '#4ea1ff'; c.setLineDash([3, 3]); c.strokeRect(a.x - 3, a.y - 3, r.w * z + 6, r.h * z + 6); c.setLineDash([]);
    };
    app.events.emit('options');
  }
  position() {
    if (!this.editing) return;
    const { layer, ta } = this.editing, t = layer.text!, r = textMetrics(t), z = view.zoom;
    const a = view.toScreen(r.x, r.y);
    const rs = app.showRulers ? 20 : 0;
    Object.assign(ta.style, {
      left: a.x + rs + 'px', top: a.y + rs + 'px', width: Math.max(40, r.w * z + t.size * z) + 'px', height: Math.max(t.size * z * t.lineHeight, r.h * z) + t.size * z + 'px',
      font: fontString({ ...t, size: t.size * z }), lineHeight: t.size * t.lineHeight * z + 'px', textAlign: t.align, caretColor: t.color, letterSpacing: t.letterSpacing * z + 'px',
    });
  }
  commit() {
    const e = this.editing; if (!e) return;
    this.editing = null;
    e.off(); e.ta.remove(); view.extraOverlay = null;
    const d = e.doc;
    if (!app.docs.includes(d)) return;
    if (!e.layer.text!.text.trim()) {
      if (e.isNew) { d.removeLayer(e.layer); d.restore(e.before); }
      else { d.removeLayer(e.layer); d.history.pushSnapshot('Delete Text', e.before, d.capture()); }
    } else d.history.pushSnapshot(e.isNew ? 'New Text Layer' : 'Edit Text', e.before, d.capture());
    d.events.emit('layers'); d.events.emit('history'); view.invalidate();
  }
  deactivate() { this.commit(); }
  keydown(e: KeyboardEvent) { if (this.editing && e.key === 'Escape') { this.commit(); return true; } return false; }
  overlay() { this.position(); }
  /** Apply an option change to the active text layer, if any. */
  private applyToActive(patch: Partial<TextData>) {
    const d = app.doc; if (!d) return;
    const l = this.editing?.layer || (d.active?.kind === 'text' ? d.active : null);
    if (!l) return;
    const fn = () => { l.text = { ...l.text!, ...patch }; refreshVector(l, d.w, d.h); };
    if (this.editing) { fn(); this.position(); view.invalidate(); } else d.transact('Text Style', fn);
  }
  options() {
    const o: any = textOpts;
    const active = app.doc?.active?.kind === 'text' ? app.doc.active.text! : null;
    if (active) Object.assign(o, { font: active.font, size: active.size, bold: active.bold, italic: active.italic, align: active.align, lineHeight: active.lineHeight, letterSpacing: active.letterSpacing });
    const fontList = el('datalist', { id: 'ht-fonts' }, ...FONTS.map(f => el('option', { value: f })));
    const fontIn = el('input', { list: 'ht-fonts', value: o.font, class: 'font-in' }) as HTMLInputElement;
    fontIn.addEventListener('change', () => { o.font = fontIn.value; this.applyToActive({ font: o.font }); });
    return el('div', { class: 'opts' },
      el('label', { class: 'ctl' }, el('span', { class: 'lbl' }, 'Font'), fontIn, fontList),
      el('button', { class: 'btn', title: 'Load fonts installed on this device', onclick: async () => { if (await loadLocalFonts()) app.events.emit('tool'); } }, 'Device fonts…'),
      numberInput('Size', o, 'size', 1, 2000, 1, v => this.applyToActive({ size: v })),
      checkbox('Bold', o, 'bold', v => this.applyToActive({ bold: v })),
      checkbox('Italic', o, 'italic', v => this.applyToActive({ italic: v })),
      segmented(o, 'align', [['L', 'left', 'Align left'], ['C', 'center', 'Center'], ['R', 'right', 'Align right']], v => this.applyToActive({ align: v })),
      numberInput('Line', o, 'lineHeight', 0.5, 4, 0.05, v => this.applyToActive({ lineHeight: v })),
      numberInput('Tracking', o, 'letterSpacing', -50, 200, 0.5, v => this.applyToActive({ letterSpacing: v })),
      el('button', { class: 'btn', onclick: () => this.applyToActive({ color: app.fg }) }, 'Use foreground color'),
      el('span', { class: 'hint' }, 'Click to type, Esc or Ctrl+Enter to finish'));
  }
}

// ---------------- Shapes ----------------
export const shapeOpts = { fillOn: true, fill: '#4ea1ff', strokeOn: false, stroke: '#000000', strokeWidth: 4, radius: 0, sides: 6, useFg: true };

function styleFromOpts(): Pick<ShapeData, 'fill' | 'stroke' | 'strokeWidth'> {
  return { fill: shapeOpts.fillOn ? (shapeOpts.useFg ? app.fg : shapeOpts.fill) : null, stroke: shapeOpts.strokeOn ? shapeOpts.stroke : null, strokeWidth: shapeOpts.strokeWidth };
}

function shapeOptionsUI(kind: ShapeData['kind']) {
  const apply = () => {
    const d = app.doc; const l = d?.active;
    if (!d || l?.kind !== 'shape') return;
    d.transact('Shape Style', () => { l.shape = { ...l.shape!, ...styleFromOpts(), radius: shapeOpts.radius, sides: shapeOpts.sides }; refreshVector(l, d.w, d.h); });
  };
  return el('div', { class: 'opts' },
    checkbox('Fill', shapeOpts, 'fillOn', apply), checkbox('= foreground', shapeOpts, 'useFg', apply), colorInput('', shapeOpts, 'fill', apply),
    checkbox('Stroke', shapeOpts, 'strokeOn', apply), colorInput('', shapeOpts, 'stroke', apply), numberInput('Width', shapeOpts, 'strokeWidth', 0, 500, 1, apply),
    kind === 'rect' ? numberInput('Radius', shapeOpts, 'radius', 0, 2000, 1, apply) : null,
    kind === 'polygon' ? numberInput('Sides', shapeOpts, 'sides', 3, 64, 1, apply) : null);
}

export class ShapeTool implements Tool {
  group = 'shape';
  start: { x: number; y: number } | null = null; layer: Layer | null = null; before: any = null;
  constructor(public id: string, public label: string, public icon: string, public kind: ShapeData['kind'], public key = 'U') {}
  cursor = () => 'crosshair';
  down(p: PointerInfo) {
    const d = app.doc!;
    const s = view.snapPoint(p.x, p.y);
    this.start = { x: s.x, y: s.y };
    this.before = d.capture();
    const names: Record<string, string> = { rect: 'Rectangle', ellipse: 'Ellipse', polygon: 'Polygon', line: 'Line', path: 'Path' };
    const l = newLayer('shape', d.w, d.h, names[this.kind]);
    const st = styleFromOpts();
    l.shape = { kind: this.kind, x: s.x, y: s.y, w: 0, h: 0, sides: shapeOpts.sides, radius: shapeOpts.radius, points: [], closed: true, ...st,
      ...(this.kind === 'line' ? { stroke: st.stroke || app.fg, fill: null, strokeWidth: Math.max(1, shapeOpts.strokeWidth) } : {}) };
    d.addLayer(l);
    this.layer = l;
    d.events.emit('layers');
  }
  move(p: PointerInfo) {
    if (!this.start || !this.layer) return;
    const d = app.doc!;
    let { x, y } = view.snapPoint(p.x, p.y);
    if (this.kind === 'line') {
      if (p.shift) { const ang = Math.round(Math.atan2(y - this.start.y, x - this.start.x) / (Math.PI / 4)) * (Math.PI / 4), r = Math.hypot(x - this.start.x, y - this.start.y); x = this.start.x + Math.cos(ang) * r; y = this.start.y + Math.sin(ang) * r; }
      this.layer.shape = { ...this.layer.shape!, x: this.start.x, y: this.start.y, w: x - this.start.x, h: y - this.start.y };
    } else {
      if (p.shift) { const s = Math.max(Math.abs(x - this.start.x), Math.abs(y - this.start.y)); x = this.start.x + Math.sign(x - this.start.x || 1) * s; y = this.start.y + Math.sign(y - this.start.y || 1) * s; }
      let r = normRect(this.start.x, this.start.y, x, y);
      if (p.alt) { const dx = x - this.start.x, dy = y - this.start.y; r = normRect(this.start.x - dx, this.start.y - dy, x, y); }
      this.layer.shape = { ...this.layer.shape!, ...r };
    }
    refreshVector(this.layer, d.w, d.h);
    view.invalidate();
  }
  up() {
    const d = app.doc!, l = this.layer; this.start = null; this.layer = null;
    if (!l) return;
    const s = l.shape!;
    if (Math.abs(s.w) < 1 && Math.abs(s.h) < 1) { d.restore(this.before); return; }
    d.history.pushSnapshot('New ' + l.name, this.before, d.capture());
    d.events.emit('layers');
  }
  options() { return shapeOptionsUI(this.kind); }
}

// ---------------- Pen (bezier paths) ----------------
export class PenTool implements Tool {
  id = 'pen'; label = 'Pen'; icon = ICONS.pen; key = 'P'; group = 'shape';
  layer: Layer | null = null; before: any = null;
  drag: { mode: 'new' | 'anchor' | 'handle'; i: number; which?: 'i' | 'o' } | null = null;
  hoverPt: { x: number; y: number } | null = null;
  cursor = () => 'crosshair';
  private editable(): Layer | null { const l = app.doc?.active; return l?.kind === 'shape' && l.shape?.kind === 'path' ? l : null; }
  activate() { this.layer = null; }
  deactivate() { this.finish(); }
  private hit(p: PointerInfo, l: Layer) {
    const pts = l.shape!.points;
    for (let i = 0; i < pts.length; i++) {
      const q = pts[i];
      for (const [which, x, y] of [['o', q.ox, q.oy], ['i', q.ix, q.iy]] as const) {
        const s = view.toScreen(x, y); if (Math.hypot(s.x - p.sx, s.y - p.sy) < 6 && (x !== q.x || y !== q.y)) return { mode: 'handle' as const, i, which };
      }
      const s = view.toScreen(q.x, q.y); if (Math.hypot(s.x - p.sx, s.y - p.sy) < 7) return { mode: 'anchor' as const, i };
    }
    return null;
  }
  down(p: PointerInfo) {
    const d = app.doc!;
    const ed = this.layer || this.editable();
    if (ed) {
      const h = this.hit(p, ed);
      if (h) {
        if (this.layer && h.mode === 'anchor' && h.i === 0 && ed.shape!.points.length > 2 && !ed.shape!.closed) {
          ed.shape = { ...ed.shape!, closed: true }; refreshVector(ed, d.w, d.h); this.finish(); return;
        }
        if (!this.layer) { this.before = d.capture(); this.layer = ed; }
        this.drag = h; return;
      }
    }
    if (!this.layer || this.layer.shape!.closed) {
      this.finish();
      this.before = d.capture();
      const l = newLayer('shape', d.w, d.h, 'Path');
      const st = styleFromOpts();
      l.shape = { kind: 'path', x: 0, y: 0, w: 0, h: 0, sides: 3, radius: 0, points: [], closed: false, fill: st.fill, stroke: st.stroke || (st.fill ? null : app.fg), strokeWidth: st.strokeWidth };
      d.addLayer(l); this.layer = l; d.events.emit('layers');
    }
    const pt: PathPoint = { x: p.x, y: p.y, ix: p.x, iy: p.y, ox: p.x, oy: p.y };
    this.layer.shape = { ...this.layer.shape!, points: [...this.layer.shape!.points, pt] };
    this.drag = { mode: 'new', i: this.layer.shape!.points.length - 1 };
    refreshVector(this.layer, d.w, d.h); view.invalidate();
  }
  move(p: PointerInfo) {
    const l = this.layer, dr = this.drag; if (!l || !dr) return;
    const pts = l.shape!.points.map(q => ({ ...q })), q = pts[dr.i];
    if (dr.mode === 'new') { q.ox = p.x; q.oy = p.y; q.ix = 2 * q.x - p.x; q.iy = 2 * q.y - p.y; }
    else if (dr.mode === 'anchor') { const dx = p.x - q.x, dy = p.y - q.y; q.x += dx; q.y += dy; q.ix += dx; q.iy += dy; q.ox += dx; q.oy += dy; }
    else if (dr.which === 'o') { q.ox = p.x; q.oy = p.y; if (!p.alt) { q.ix = 2 * q.x - p.x; q.iy = 2 * q.y - p.y; } }
    else { q.ix = p.x; q.iy = p.y; if (!p.alt) { q.ox = 2 * q.x - p.x; q.oy = 2 * q.y - p.y; } }
    l.shape = { ...l.shape!, points: pts };
    refreshVector(l, app.doc!.w, app.doc!.h); view.invalidate();
  }
  up() { this.drag = null; }
  hover(p: PointerInfo) { this.hoverPt = { x: p.x, y: p.y }; }
  finish() {
    const l = this.layer; this.layer = null;
    if (!l) return;
    const d = app.doc!;
    if (l.shape!.points.length < 2 && d.find(l.id)) { d.restore(this.before); return; }
    d.history.pushSnapshot('Path', this.before, d.capture());
    d.events.emit('layers'); view.request();
  }
  keydown(e: KeyboardEvent) {
    if (e.key === 'Enter' || e.key === 'Escape') { this.finish(); return true; }
    return false;
  }
  overlay(c: CanvasRenderingContext2D) {
    const l = this.layer || this.editable(); if (!l) return;
    const pts = l.shape!.points;
    c.lineWidth = 1;
    for (let i = 0; i < pts.length; i++) {
      const q = pts[i], s = view.toScreen(q.x, q.y), si = view.toScreen(q.ix, q.iy), so = view.toScreen(q.ox, q.oy);
      c.strokeStyle = '#4ea1ff'; c.beginPath(); c.moveTo(si.x, si.y); c.lineTo(s.x, s.y); c.lineTo(so.x, so.y); c.stroke();
      c.fillStyle = '#fff'; c.strokeStyle = '#4ea1ff';
      for (const h of [si, so]) { c.beginPath(); c.arc(h.x, h.y, 3, 0, 7); c.fill(); c.stroke(); }
      c.fillStyle = i === 0 ? '#4ea1ff' : '#fff'; c.fillRect(s.x - 4, s.y - 4, 8, 8); c.strokeRect(s.x - 4, s.y - 4, 8, 8);
    }
    if (this.layer && this.hoverPt && pts.length && !l.shape!.closed) {
      const a = view.toScreen(pts[pts.length - 1].x, pts[pts.length - 1].y), b = view.toScreen(this.hoverPt.x, this.hoverPt.y);
      c.setLineDash([4, 4]); c.strokeStyle = '#4ea1ff'; c.beginPath(); c.moveTo(a.x, a.y); c.lineTo(b.x, b.y); c.stroke(); c.setLineDash([]);
    }
  }
  options() { return el('div', { class: 'opts' }, shapeOptionsUI('path'), el('span', { class: 'hint' }, 'Click for corners, drag for curves, click the first point to close, Enter to finish. Select a path layer to edit its points.')); }
}

export const rectTool = () => new ShapeTool('rect', 'Rectangle', ICONS.rect, 'rect');
export const ellipseTool = () => new ShapeTool('ellipse', 'Ellipse', ICONS.ellipse, 'ellipse');
export const polygonTool = () => new ShapeTool('polygon', 'Polygon', ICONS.polygon, 'polygon');
export const lineTool = () => new ShapeTool('line', 'Line', ICONS.line, 'line');
void slider; void select;
