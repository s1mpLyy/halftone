import { type Canvas, createCanvas, ctx2d, uid, type Rect, cloneCanvas, Emitter } from './util';
import type { AdjustType } from '../ops/adjust';
import type { PresetMark } from '../ops/presets';
import { History } from './history';

export const BLEND_MODES: [string, GlobalCompositeOperation][] = [
  ['Normal', 'source-over'], ['Darken', 'darken'], ['Multiply', 'multiply'], ['Color Burn', 'color-burn'],
  ['Lighten', 'lighten'], ['Screen', 'screen'], ['Color Dodge', 'color-dodge'], ['Linear Dodge (Add)', 'lighter'], ['Overlay', 'overlay'],
  ['Soft Light', 'soft-light'], ['Hard Light', 'hard-light'], ['Difference', 'difference'], ['Exclusion', 'exclusion'],
  ['Hue', 'hue'], ['Saturation', 'saturation'], ['Color', 'color'], ['Luminosity', 'luminosity'],
];

export interface TextData {
  text: string; font: string; size: number; color: string; bold: boolean; italic: boolean;
  align: 'left' | 'center' | 'right'; x: number; y: number; lineHeight: number; letterSpacing: number;
}
export interface PathPoint { x: number; y: number; ix: number; iy: number; ox: number; oy: number; }
export interface ShapeData {
  kind: 'rect' | 'ellipse' | 'polygon' | 'line' | 'path';
  x: number; y: number; w: number; h: number; sides: number; radius: number;
  points: PathPoint[]; closed: boolean;
  fill: string | null; stroke: string | null; strokeWidth: number;
}
export interface LayerStyles {
  dropShadow?: { enabled: boolean; color: string; opacity: number; angle: number; distance: number; size: number; };
  stroke?: { enabled: boolean; color: string; opacity: number; size: number; position: 'outside' | 'inside' | 'center'; };
  outerGlow?: { enabled: boolean; color: string; opacity: number; size: number; };
  innerGlow?: { enabled: boolean; color: string; opacity: number; size: number; };
  bevel?: { enabled: boolean; size: number; depth: number; angle: number; highlight: string; shadow: string; opacity: number; };
  colorOverlay?: { enabled: boolean; color: string; opacity: number; };
  innerShadow?: { enabled: boolean; color: string; opacity: number; angle: number; distance: number; size: number; };
  satin?: { enabled: boolean; color: string; opacity: number; angle: number; distance: number; size: number; invert: boolean; };
  gradientOverlay?: { enabled: boolean; opacity: number; style: GradientStyle; angle: number; scale: number; reverse: boolean; stops: GradientStop[]; };
  patternOverlay?: { enabled: boolean; opacity: number; scale: number; pattern: PatternData; };
}
export type GradientStyle = 'linear' | 'radial' | 'angle' | 'reflected' | 'diamond';
/** pos 0..1 along the gradient; opacity 0..1. */
export interface GradientStop { pos: number; color: string; opacity: number; }
/** A repeating tile. `data` is base64 of w*h*4 straight RGBA bytes (kept as a string so styles stay plain, cloneable JSON). */
export interface PatternData { id: string; name: string; w: number; h: number; data: string; }

export type LayerKind = 'raster' | 'group' | 'text' | 'shape' | 'adjustment';

export interface Layer {
  id: number;
  name: string;
  kind: LayerKind;
  canvas: Canvas;          // pixels (raster) or rendered cache (text/shape); doc-sized for text/shape
  x: number; y: number;    // offset of canvas in doc space
  visible: boolean;
  opacity: number;         // 0..1
  blend: GlobalCompositeOperation;
  locked: boolean;
  lockAlpha: boolean;
  clip: boolean;
  mask: Canvas | null;     // doc-sized alpha mask; alpha=255 reveals
  maskEnabled: boolean;
  children: Layer[];       // groups, bottom → top
  expanded: boolean;
  text: TextData | null;
  shape: ShapeData | null;
  adjust: { type: AdjustType; params: any } | null;
  styles: LayerStyles | null;
  /** Set on adjustment layers that a preset added. */
  preset: PresetMark | null;
  version: number;
}

/** True when the layer has at least one enabled layer style (its look can extend past edited pixels). */
export function hasStyles(l: Layer) {
  const s = l.styles; if (!s) return false;
  return Object.values(s).some((v: any) => v && v.enabled);
}

let gver = 1;
export const bump = (l: Layer) => { l.version = ++gver; };

export function newLayer(kind: LayerKind, w: number, h: number, name?: string): Layer {
  return {
    id: uid(), name: name || 'Layer', kind, canvas: createCanvas(kind === 'group' || kind === 'adjustment' ? 1 : w, kind === 'group' || kind === 'adjustment' ? 1 : h), x: 0, y: 0,
    visible: true, opacity: 1, blend: 'source-over', locked: false, lockAlpha: false, clip: false,
    mask: null, maskEnabled: true, children: [], expanded: true, text: null, shape: null, adjust: null, styles: null, preset: null,
    version: ++gver,
  };
}

// ---------- Text & shape rendering ----------
export function fontString(t: TextData) {
  return `${t.italic ? 'italic ' : ''}${t.bold ? 'bold ' : ''}${t.size}px ${JSON.stringify(t.font)}, sans-serif`;
}
export function textMetrics(t: TextData): Rect {
  const c = ctx2d(createCanvas(1, 1));
  c.font = fontString(t);
  try { (c as any).letterSpacing = `${t.letterSpacing}px`; } catch {}
  const lines = t.text.split('\n');
  const lh = t.size * t.lineHeight;
  const w = Math.max(4, ...lines.map(l => c.measureText(l).width));
  const x = t.align === 'left' ? t.x : t.align === 'center' ? t.x - w / 2 : t.x - w;
  return { x, y: t.y, w, h: Math.max(lh, lines.length * lh) };
}
export function drawText(c: CanvasRenderingContext2D, t: TextData) {
  c.save();
  c.font = fontString(t);
  try { (c as any).letterSpacing = `${t.letterSpacing}px`; } catch {}
  c.fillStyle = t.color; c.textAlign = t.align; c.textBaseline = 'top';
  const lh = t.size * t.lineHeight;
  t.text.split('\n').forEach((line, i) => c.fillText(line, t.x, t.y + i * lh + (lh - t.size) / 2));
  c.restore();
}
export function shapePath(s: ShapeData): Path2D {
  const p = new Path2D();
  const { x, y, w, h } = s;
  switch (s.kind) {
    case 'rect':
      if (s.radius > 0 && (p as any).roundRect) (p as any).roundRect(x, y, w, h, Math.min(s.radius, Math.abs(w) / 2, Math.abs(h) / 2));
      else p.rect(x, y, w, h);
      break;
    case 'ellipse': p.ellipse(x + w / 2, y + h / 2, Math.abs(w / 2), Math.abs(h / 2), 0, 0, Math.PI * 2); break;
    case 'polygon': {
      const n = Math.max(3, s.sides), cx = x + w / 2, cy = y + h / 2;
      for (let i = 0; i < n; i++) {
        const a = -Math.PI / 2 + (i / n) * Math.PI * 2;
        const px = cx + Math.cos(a) * w / 2, py = cy + Math.sin(a) * h / 2;
        i ? p.lineTo(px, py) : p.moveTo(px, py);
      }
      p.closePath();
      break;
    }
    case 'line': p.moveTo(x, y); p.lineTo(x + w, y + h); break;
    case 'path': {
      const pts = s.points;
      if (!pts.length) break;
      p.moveTo(pts[0].x, pts[0].y);
      const seg = (a: PathPoint, b: PathPoint) => p.bezierCurveTo(a.ox, a.oy, b.ix, b.iy, b.x, b.y);
      for (let i = 1; i < pts.length; i++) seg(pts[i - 1], pts[i]);
      if (s.closed && pts.length > 2) { seg(pts[pts.length - 1], pts[0]); p.closePath(); }
      break;
    }
  }
  return p;
}
export function drawShape(c: CanvasRenderingContext2D, s: ShapeData) {
  const p = shapePath(s);
  c.save();
  if (s.fill && s.kind !== 'line') { c.fillStyle = s.fill; c.fill(p); }
  if (s.stroke && s.strokeWidth > 0) { c.strokeStyle = s.stroke; c.lineWidth = s.strokeWidth; c.lineJoin = 'round'; c.lineCap = 'round'; c.stroke(p); }
  c.restore();
}

/** Re-renders the cached canvas of a text or shape layer. */
export function refreshVector(l: Layer, w: number, h: number) {
  if (l.kind !== 'text' && l.kind !== 'shape') return;
  // Always a new canvas: undo snapshots hold the old one by reference, so redrawing it in place
  // would change what undo restores.
  l.canvas = createCanvas(w, h);
  const c = ctx2d(l.canvas);
  if (l.text) drawText(c, l.text);
  if (l.shape) drawShape(c, l.shape);
  l.x = 0; l.y = 0;
  bump(l);
}

// ---------- Snapshots for undo ----------
interface NodeState { layer: Layer; state: Partial<Layer>; children: NodeState[]; }
export interface DocState {
  w: number; h: number; roots: NodeState[]; selection: Canvas | null; activeId: number;
  guidesH: number[]; guidesV: number[];
}

export interface DocEvents {
  change: Rect | void; // pixels / composite changed; a doc-space rect when only that area changed
  layers: void;        // structure or props changed
  selection: void;
  history: void;
  resize: void;
}

export class Doc {
  id = uid();
  name: string;
  w: number; h: number;
  layers: Layer[] = [];   // bottom → top
  activeId = 0;
  editMask = false;       // painting targets active layer's mask
  selection: Canvas | null = null;
  guidesH: number[] = []; guidesV: number[] = [];
  history: History;
  events = new Emitter<DocEvents>();
  dirty = false;
  fileHandleName = '';
  /** The file this image was opened from or last saved to, when the browser gives us a handle (File System Access). */
  fileHandle: FileSystemFileHandle | null = null;

  constructor(w: number, h: number, name = 'Untitled') {
    this.w = w; this.h = h; this.name = name;
    this.history = new History(this);
  }

  get active(): Layer | null { return this.find(this.activeId); }

  all(list = this.layers, out: Layer[] = []): Layer[] {
    for (const l of list) { out.push(l); if (l.kind === 'group') this.all(l.children, out); }
    return out;
  }
  find(id: number): Layer | null { return this.all().find(l => l.id === id) || null; }
  parentList(id: number, list = this.layers): Layer[] | null {
    for (const l of list) {
      if (l.id === id) return list;
      if (l.kind === 'group') { const r = this.parentList(id, l.children); if (r) return r; }
    }
    return null;
  }
  parentGroup(id: number): Layer | null {
    const walk = (list: Layer[], parent: Layer | null): Layer | null | undefined => {
      for (const l of list) {
        if (l.id === id) return parent;
        if (l.kind === 'group') { const r = walk(l.children, l); if (r !== undefined) return r; }
      }
      return undefined;
    };
    return walk(this.layers, null) ?? null;
  }
  isVisible(l: Layer): boolean {
    if (!l.visible) return false;
    const g = this.parentGroup(l.id);
    return g ? this.isVisible(g) : true;
  }

  capture(): DocState {
    const snap = (list: Layer[]): NodeState[] => list.map(l => {
      const { children, ...rest } = l;
      return { layer: l, state: { ...rest }, children: snap(children) };
    });
    return { w: this.w, h: this.h, roots: snap(this.layers), selection: this.selection, activeId: this.activeId, guidesH: [...this.guidesH], guidesV: [...this.guidesV] };
  }
  restore(s: DocState) {
    const sizeChanged = s.w !== this.w || s.h !== this.h;
    const rest = (nodes: NodeState[]): Layer[] => nodes.map(n => {
      Object.assign(n.layer, n.state);
      n.layer.children = rest(n.children);
      bump(n.layer);
      return n.layer;
    });
    this.w = s.w; this.h = s.h;
    this.layers = rest(s.roots);
    this.selection = s.selection;
    this.activeId = s.activeId;
    this.guidesH = [...s.guidesH]; this.guidesV = [...s.guidesV];
    if (!this.find(this.activeId) && this.layers.length) this.activeId = this.layers[this.layers.length - 1].id;
    if (sizeChanged) this.events.emit('resize');
    this.events.emit('layers'); this.events.emit('selection'); this.events.emit('change');
  }

  /** Runs fn and records a single undo step for any structural/property change it makes. */
  transact(label: string, fn: () => void | false) {
    const before = this.capture();
    const r = fn();
    if (r === false) return;
    const after = this.capture();
    if (this.history.pushSnapshot(label, before, after) === false) { this.events.emit('layers'); return; }
    this.dirty = true;
    this.events.emit('layers'); this.events.emit('change'); this.events.emit('selection');
  }

  addLayer(l: Layer, above: Layer | null = this.active) {
    let list = this.layers, idx = list.length;
    if (above) {
      if (above.kind === 'group' && above.expanded && l !== above) { list = above.children; idx = list.length; }
      else { list = this.parentList(above.id) || this.layers; idx = list.indexOf(above) + 1; }
    }
    list.splice(idx, 0, l);
    this.activeId = l.id;
  }
  removeLayer(l: Layer) {
    const list = this.parentList(l.id); if (!list) return;
    const i = list.indexOf(l);
    list.splice(i, 1);
    if (this.activeId === l.id) {
      const next = list[i] || list[i - 1] || this.parentGroup(l.id) || this.layers[this.layers.length - 1];
      this.activeId = next ? next.id : 0;
    }
  }

  newRasterLayer(name?: string): Layer {
    const n = this.all().filter(l => l.kind === 'raster').length + 1;
    return newLayer('raster', this.w, this.h, name || `Layer ${n}`);
  }

  setSelection(mask: Canvas | null, label = 'Selection') {
    this.transact(label, () => { this.selection = mask; });
  }
}

export function layerBounds(l: Layer): Rect { return { x: l.x, y: l.y, w: l.canvas.width, h: l.canvas.height }; }

/** Ensures a raster layer's canvas covers the given doc-space rect (expanding to doc bounds union). Returns true if replaced. */
export function ensureLayerCovers(l: Layer, r: Rect): boolean {
  const x0 = Math.min(l.x, Math.floor(r.x)), y0 = Math.min(l.y, Math.floor(r.y));
  const x1 = Math.max(l.x + l.canvas.width, Math.ceil(r.x + r.w)), y1 = Math.max(l.y + l.canvas.height, Math.ceil(r.y + r.h));
  if (x0 === l.x && y0 === l.y && x1 === l.x + l.canvas.width && y1 === l.y + l.canvas.height) return false;
  const c = createCanvas(x1 - x0, y1 - y0);
  ctx2d(c).drawImage(l.canvas, l.x - x0, l.y - y0);
  l.canvas = c; l.x = x0; l.y = y0;
  bump(l);
  return true;
}

export function duplicateLayer(l: Layer): Layer {
  const d: Layer = { ...l, id: uid(), name: l.name + ' copy', canvas: cloneCanvas(l.canvas), mask: l.mask ? cloneCanvas(l.mask) : null,
    text: l.text ? { ...l.text } : null, shape: l.shape ? { ...l.shape, points: l.shape.points.map(p => ({ ...p })) } : null,
    adjust: l.adjust ? { type: l.adjust.type, params: structuredClone(l.adjust.params) } : null,
    styles: l.styles ? structuredClone(l.styles) : null, children: [] };
  d.children = l.children.map(duplicateLayer);
  bump(d);
  return d;
}
