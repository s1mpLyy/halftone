import { app } from '../core/app';
import type { Doc } from '../core/doc';
import { type Canvas, type Rect, createCanvas, ctx2d, clamp, rectUnion } from '../core/util';
import { outline } from '../core/selection';
import { composite, groupStylesStale, type LiveStroke } from './composite';
import type { PointerInfo, Tool } from '../tools/tool';

const RULER = 20;
/** Docs at least this big re-render progressively in tiles after a full invalidation. */
const PROGRESSIVE_MIN_PX = 4_000_000;
const TILE = 1024;
/** Time a frame may spend on progressive tiles before handing control back. */
const FRAME_BUDGET_MS = 30;

export class View {
  root!: HTMLElement;
  canvas!: Canvas;
  ctx!: CanvasRenderingContext2D;
  rulerTop!: Canvas; rulerLeft!: Canvas; corner!: HTMLElement;
  cw = 0; ch = 0; dpr = 1;
  comp: Canvas = createCanvas(1, 1);
  compDirty = true;
  /** Doc-space area of `comp` that is stale while compDirty is false (re-rendered alone next frame). */
  compDirtyRect: Rect | null = null;
  /** `comp` holds another doc or size: the next full render must finish in one go. */
  private compForeign = true;
  /** Tiles of `comp` still to re-render (large docs re-render progressively, visible tiles first). */
  private stale = new Set<number>();
  live: LiveStroke | null = null;
  /**
   * Screen-resolution copy of `comp` used when zoomed out, so a frame draws ~2 MP instead of the
   * whole image. Display only: exports and pixel reads still use `comp`.
   */
  private disp: { c: Canvas; scale: number; valid: boolean } = { c: createCanvas(1, 1), scale: 0, valid: false };
  getTool: () => Tool | null = () => null;
  private raf = 0;
  private pattern: CanvasPattern | null = null;
  private ants: { ver: Canvas | null; path: Path2D | null } = { ver: null, path: null };
  private antsOffset = 0;
  private pointer: { sx: number; sy: number } | null = null;
  private pressed = false;
  /** History position when the current stroke began (a pinch takes the stroke back). */
  private strokeStart = 0;
  private lastTouch: PointerEvent | null = null;
  /** How long a lone finger waits for a second one before it counts as a tool stroke (ms). */
  static TOUCH_HOLD = 90;
  /** Moving a lone finger this far (px) starts the stroke at once. */
  static TOUCH_SLOP = 12;
  private panning: { sx: number; sy: number; px: number; py: number } | null = null;
  spaceDown = false;
  private draggingGuide: { axis: 'h' | 'v'; index: number } | null = null;
  private unsub: (() => void)[] = [];
  /** Extra screen-space overlay drawn after the tool overlay (e.g. text editor). */
  extraOverlay: ((ctx: CanvasRenderingContext2D) => void) | null = null;

  get doc(): Doc | null { return app.doc; }
  get zoom() { return app.doc ? app.view.zoom : 1; }

  mount(root: HTMLElement) {
    this.root = root;
    root.classList.add('workspace');
    this.corner = document.createElement('div'); this.corner.className = 'ruler-corner';
    this.rulerTop = createCanvas(1, RULER); this.rulerTop.className = 'ruler ruler-top';
    this.rulerLeft = createCanvas(RULER, 1); this.rulerLeft.className = 'ruler ruler-left';
    this.canvas = createCanvas(1, 1); this.canvas.className = 'view-canvas';
    this.canvas.tabIndex = 0;
    root.append(this.corner, this.rulerTop, this.rulerLeft, this.canvas);
    this.ctx = this.canvas.getContext('2d')!;
    new ResizeObserver(() => this.resize()).observe(root);
    this.bindEvents();
    setInterval(() => { if (this.doc?.selection) { this.antsOffset = (this.antsOffset + 1) % 8; this.request(); } }, 120);
    app.events.on('docs', () => this.attachDoc());
    app.events.on('view', () => { this.layoutRulers(); this.request(); });
    app.events.on('render', () => this.request());
    this.resize();
  }

  private attachDoc() {
    this.unsub.forEach(f => f()); this.unsub = [];
    const d = this.doc;
    this.compDirty = true; this.compForeign = true;
    this.live = null;
    if (d) {
      this.unsub.push(d.events.on('change', r => this.invalidate(r || undefined)));
      this.unsub.push(d.events.on('selection', () => this.request()));
      this.unsub.push(d.events.on('resize', () => { this.compDirty = true; this.compForeign = true; this.request(); }));
      if (!app.views.has(d.id)) this.fit();
    }
    this.request();
  }

  resize() {
    const r = this.root.getBoundingClientRect();
    this.dpr = window.devicePixelRatio || 1;
    const rs = app.showRulers ? RULER : 0;
    this.cw = Math.max(1, r.width - rs); this.ch = Math.max(1, r.height - rs);
    this.canvas.width = Math.round(this.cw * this.dpr); this.canvas.height = Math.round(this.ch * this.dpr);
    this.canvas.style.width = this.cw + 'px'; this.canvas.style.height = this.ch + 'px';
    this.layoutRulers();
    this.request();
  }
  private layoutRulers() {
    const rs = app.showRulers ? RULER : 0;
    this.canvas.style.left = rs + 'px'; this.canvas.style.top = rs + 'px';
    for (const e of [this.rulerTop, this.rulerLeft, this.corner]) e.style.display = rs ? '' : 'none';
    this.rulerTop.width = Math.round(this.cw * this.dpr); this.rulerTop.height = RULER * this.dpr;
    this.rulerTop.style.width = this.cw + 'px'; this.rulerTop.style.height = RULER + 'px'; this.rulerTop.style.left = rs + 'px';
    this.rulerLeft.height = Math.round(this.ch * this.dpr); this.rulerLeft.width = RULER * this.dpr;
    this.rulerLeft.style.height = this.ch + 'px'; this.rulerLeft.style.width = RULER + 'px'; this.rulerLeft.style.top = rs + 'px';
    const was = this.cw; void was;
  }

  // ---- coordinates ----
  private get vs() { return app.doc ? app.view : { zoom: 1, panX: 0, panY: 0 }; }
  toDoc(sx: number, sy: number) { const v = this.vs; return { x: (sx - v.panX) / v.zoom, y: (sy - v.panY) / v.zoom }; }
  toScreen(x: number, y: number) { const v = this.vs; return { x: x * v.zoom + v.panX, y: y * v.zoom + v.panY }; }

  /** Shows the whole picture, leaving free the given space at the right and the bottom. */
  fit(right = 0, bottom = 0) {
    const d = this.doc; if (!d) return;
    const v = app.view;
    const w = this.cw - right, h = this.ch - bottom, z = Math.min((w - 40) / d.w, (h - 40) / d.h, 1);
    v.zoom = z > 0 ? z : 1;
    v.panX = (w - d.w * v.zoom) / 2; v.panY = (h - d.h * v.zoom) / 2;
    app.events.emit('view');
  }
  /** While a panel lies over the picture, shows the whole picture beside or above it. Returns what puts the old position back. */
  makeRoomFor(panel: HTMLElement): () => void {
    const c = this.canvas.getBoundingClientRect(), p = panel.getBoundingClientRect(), id = this.doc?.id, old = { ...app.view };
    const over = p.left < c.right && p.right > c.left && p.top < c.bottom && p.bottom > c.top;
    const right = over && p.left - c.left > 120 ? c.right - p.left : 0, bottom = over && !right && p.top - c.top > 80 ? c.bottom - p.top : 0;
    if (id === undefined || !(right || bottom)) return () => {};
    this.fit(right, bottom);
    return () => { const v = app.views.get(id); if (v) { Object.assign(v, old); app.events.emit('view'); } };
  }
  setZoom(z: number, sx = this.cw / 2, sy = this.ch / 2) {
    if (!this.doc) return;
    const v = app.view;
    z = clamp(z, 0.01, 64);
    const p = this.toDoc(sx, sy);
    v.zoom = z; v.panX = sx - p.x * z; v.panY = sy - p.y * z;
    app.events.emit('view');
  }
  zoomStep(dir: 1 | -1, sx?: number, sy?: number) {
    const steps = [0.01, 0.02, 0.03, 0.05, 0.0833, 0.125, 0.1667, 0.25, 0.333, 0.5, 0.667, 1, 1.5, 2, 3, 4, 5, 6, 8, 12, 16, 24, 32, 64];
    const z = this.zoom;
    const next = dir > 0 ? steps.find(s => s > z * 1.001) : [...steps].reverse().find(s => s < z * 0.999);
    this.setZoom(next ?? z, sx, sy);
  }
  actualPixels() { this.setZoom(1); }

  request() { if (!this.raf) this.raf = requestAnimationFrame(() => { this.raf = 0; this.draw(); }); }
  /** Marks the composite stale: all of it, or only a doc-space rect when the caller knows what changed. */
  invalidate(rect?: Rect) {
    if (rect && !this.compDirty) this.compDirtyRect = rectUnion(this.compDirtyRect, rect);
    else this.compDirty = true;
    this.request();
  }

  // ---- drawing ----
  private checker(): CanvasPattern {
    if (this.pattern) return this.pattern;
    const c = createCanvas(16, 16), x = ctx2d(c);
    x.fillStyle = '#ffffff'; x.fillRect(0, 0, 16, 16);
    x.fillStyle = '#d9d9d9'; x.fillRect(0, 0, 8, 8); x.fillRect(8, 8, 8, 8);
    return (this.pattern = this.ctx.createPattern(c, 'repeat')!);
  }

  draw() {
    const c = this.ctx, d = this.doc;
    c.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    c.fillStyle = getComputedStyle(document.documentElement).getPropertyValue('--canvas-bg') || '#1b1d22';
    c.fillRect(0, 0, this.cw, this.ch);
    if (!d) { this.drawRulers(); return; }
    const v = app.view;
    const useDisp = this.updateComp(0);
    if (this.stale.size) this.schedulePump();
    const sx = v.panX, sy = v.panY, sw = d.w * v.zoom, sh = d.h * v.zoom;
    c.save();
    c.shadowColor = 'rgba(0,0,0,.45)'; c.shadowBlur = 12;
    c.fillStyle = this.checker(); c.fillRect(sx, sy, sw, sh);
    c.restore();
    c.save();
    c.imageSmoothingEnabled = v.zoom < 2;
    c.imageSmoothingQuality = 'high';
    if (useDisp) c.drawImage(this.disp.c, 0, 0, this.disp.c.width, this.disp.c.height, sx, sy, this.disp.c.width / this.dpr, this.disp.c.height / this.dpr);
    else c.drawImage(this.comp, sx, sy, sw, sh);
    c.restore();
    // pixel grid at high zoom
    if (v.zoom >= 12) {
      c.save(); c.strokeStyle = 'rgba(128,128,128,.35)'; c.lineWidth = 1; c.beginPath();
      const x0 = Math.max(0, Math.floor(-sx / v.zoom)), x1 = Math.min(d.w, Math.ceil((this.cw - sx) / v.zoom));
      const y0 = Math.max(0, Math.floor(-sy / v.zoom)), y1 = Math.min(d.h, Math.ceil((this.ch - sy) / v.zoom));
      for (let x = x0; x <= x1; x++) { const px = Math.round(sx + x * v.zoom) + 0.5; c.moveTo(px, sy + y0 * v.zoom); c.lineTo(px, sy + y1 * v.zoom); }
      for (let y = y0; y <= y1; y++) { const py = Math.round(sy + y * v.zoom) + 0.5; c.moveTo(sx + x0 * v.zoom, py); c.lineTo(sx + x1 * v.zoom, py); }
      c.stroke(); c.restore();
    }
    if (app.showGrid) this.drawGrid();
    this.drawSelection();
    if (app.showGuides) this.drawGuides();
    const tool = this.getTool();
    if (tool?.overlay) { c.save(); tool.overlay(c, this); c.restore(); }
    this.extraOverlay?.(c);
    this.drawBrushCursor();
    this.drawRulers();
  }

  /**
   * Brings `comp` up to date. Small docs render in one go. Large docs mark every tile stale on a full
   * invalidation; stale tiles are then rendered in `budget` ms slices between frames (tiles in view
   * first), so the UI never blocks for seconds. Known small changes (brush dabs) render right away.
   * budget 0 skips stale tiles. Returns whether the frame should draw the downsampled display copy.
   */
  private updateComp(budget: number): boolean {
    const d = this.doc!, comp = this.comp;
    const scale = app.view.zoom * this.dpr, useDisp = scale < 0.75;
    const sized = comp.width === d.w && comp.height === d.h;
    // an edit inside a group with layer styles can move the group's shadow or glow anywhere
    if (this.compDirtyRect && groupStylesStale(d, { live: this.live })) { this.compDirtyRect = null; this.compDirty = true; }
    const allStale = this.stale.size === Math.ceil(d.w / TILE) * Math.ceil(d.h / TILE);
    if (!sized || ((this.compDirty || (allStale && budget === Infinity)) && (this.compForeign || budget === Infinity || d.w * d.h < PROGRESSIVE_MIN_PX))) {
      composite(d, comp, { live: this.live });
      this.stale.clear(); this.disp.valid = false;
    } else if (this.compDirty) {
      const n = Math.ceil(d.w / TILE) * Math.ceil(d.h / TILE);
      for (let i = 0; i < n; i++) this.stale.add(i);
    }
    this.compDirty = false; this.compForeign = false;
    const dispOk = () => useDisp && this.disp.valid && this.disp.scale === scale;
    if (useDisp && !dispOk()) this.rebuildDisp(scale);
    if (this.compDirtyRect) {
      composite(d, comp, { live: this.live, region: this.compDirtyRect });
      if (dispOk()) this.updateDisp(this.compDirtyRect);
      this.compDirtyRect = null;
    }
    if (this.stale.size && budget > 0) {
      const cols = Math.ceil(d.w / TILE), t0 = performance.now();
      const a = this.toDoc(0, 0), b = this.toDoc(this.cw, this.ch), cx = (a.x + b.x) / 2, cy = (a.y + b.y) / 2;
      const order = [...this.stale].map(i => {
        const r = { x: (i % cols) * TILE, y: Math.floor(i / cols) * TILE, w: TILE, h: TILE };
        const vis = r.x < b.x && r.x + TILE > a.x && r.y < b.y && r.y + TILE > a.y;
        return { i, r, k: (vis ? 0 : 1e12) + Math.hypot(r.x + TILE / 2 - cx, r.y + TILE / 2 - cy) };
      }).sort((p, q) => p.k - q.k);
      for (const { i, r } of order) {
        composite(d, comp, { live: this.live, region: r });
        if (dispOk()) this.updateDisp(r);
        this.stale.delete(i);
        if (performance.now() - t0 > budget) break;
      }
    }
    return useDisp;
  }
  private pump = 0;
  /** Renders stale tiles in time slices off the frame callback, redrawing after each slice. */
  private schedulePump() {
    if (this.pump) return;
    this.pump = window.setTimeout(() => {
      this.pump = 0;
      if (!this.doc || !this.stale.size) return;
      this.updateComp(FRAME_BUDGET_MS);
      this.request();
    }, 0);
  }
  /** Number of stale tiles inside the viewport (0 once everything on screen is current). */
  visibleStale(): number {
    const d = this.doc; if (!d || !this.stale.size) return 0;
    const cols = Math.ceil(d.w / TILE), a = this.toDoc(0, 0), b = this.toDoc(this.cw, this.ch);
    let n = 0;
    for (const i of this.stale) { const x = (i % cols) * TILE, y = Math.floor(i / cols) * TILE; if (x < b.x && x + TILE > a.x && y < b.y && y + TILE > a.y) n++; }
    return n;
  }
  /** Finishes any progressive render now, so `comp` matches the document (for code that reads it). */
  flush() {
    if (!this.doc) return;
    this.updateComp(Infinity);
  }

  private rebuildDisp(scale: number) {
    const d = this.comp, c = this.disp.c;
    const w = Math.max(1, Math.round(d.width * scale)), h = Math.max(1, Math.round(d.height * scale));
    if (c.width !== w || c.height !== h) { c.width = w; c.height = h; }
    const x = c.getContext('2d')!;
    x.setTransform(1, 0, 0, 1, 0, 0); x.clearRect(0, 0, w, h);
    x.imageSmoothingEnabled = true; x.imageSmoothingQuality = 'high';
    x.drawImage(d, 0, 0, w, h);
    this.disp.scale = scale; this.disp.valid = true;
  }
  /** Re-downsamples only the display pixels covering a changed doc rect. */
  private updateDisp(r: Rect) {
    const c = this.disp.c, kx = c.width / this.comp.width, ky = c.height / this.comp.height;
    const x0 = Math.max(0, Math.floor(r.x * kx) - 1), y0 = Math.max(0, Math.floor(r.y * ky) - 1);
    const x1 = Math.min(c.width, Math.ceil((r.x + r.w) * kx) + 1), y1 = Math.min(c.height, Math.ceil((r.y + r.h) * ky) + 1);
    if (x1 <= x0 || y1 <= y0) return;
    const x = c.getContext('2d')!;
    x.imageSmoothingEnabled = true; x.imageSmoothingQuality = 'high';
    x.clearRect(x0, y0, x1 - x0, y1 - y0);
    x.drawImage(this.comp, x0 / kx, y0 / ky, (x1 - x0) / kx, (y1 - y0) / ky, x0, y0, x1 - x0, y1 - y0);
  }

  private drawGrid() {
    const c = this.ctx, d = this.doc!, v = app.view, g = app.gridSize;
    if (g * v.zoom < 4) return;
    c.save(); c.strokeStyle = 'rgba(80,160,255,.35)'; c.lineWidth = 1; c.beginPath();
    for (let x = 0; x <= d.w; x += g) { const p = Math.round(v.panX + x * v.zoom) + 0.5; c.moveTo(p, v.panY); c.lineTo(p, v.panY + d.h * v.zoom); }
    for (let y = 0; y <= d.h; y += g) { const p = Math.round(v.panY + y * v.zoom) + 0.5; c.moveTo(v.panX, p); c.lineTo(v.panX + d.w * v.zoom, p); }
    c.stroke(); c.restore();
  }
  private drawGuides() {
    const c = this.ctx, d = this.doc!, v = app.view;
    c.save(); c.strokeStyle = '#21d4d4'; c.lineWidth = 1; c.beginPath();
    for (const g of d.guidesV) { const p = Math.round(v.panX + g * v.zoom) + 0.5; c.moveTo(p, 0); c.lineTo(p, this.ch); }
    for (const g of d.guidesH) { const p = Math.round(v.panY + g * v.zoom) + 0.5; c.moveTo(0, p); c.lineTo(this.cw, p); }
    c.stroke(); c.restore();
  }
  private drawSelection() {
    const d = this.doc!, sel = d.selection;
    if (!sel) return;
    if (this.ants.ver !== sel) this.ants = { ver: sel, path: outline(sel).path };
    const c = this.ctx, v = app.view;
    c.save();
    c.translate(v.panX, v.panY); c.scale(v.zoom, v.zoom);
    c.lineWidth = 1 / v.zoom;
    c.strokeStyle = '#fff'; c.stroke(this.ants.path!);
    c.setLineDash([4 / v.zoom, 4 / v.zoom]); c.lineDashOffset = -this.antsOffset / v.zoom;
    c.strokeStyle = '#000'; c.stroke(this.ants.path!);
    c.restore();
  }
  private drawBrushCursor() {
    const t = this.getTool(); if (!t?.brushRadius || !this.pointer || this.spaceDown) return;
    const r = t.brushRadius() * this.zoom;
    if (r < 2) return;
    const c = this.ctx;
    c.save(); c.beginPath(); c.arc(this.pointer.sx, this.pointer.sy, r, 0, Math.PI * 2);
    c.strokeStyle = 'rgba(0,0,0,.7)'; c.lineWidth = 1.5; c.stroke();
    c.strokeStyle = 'rgba(255,255,255,.9)'; c.lineWidth = 0.75; c.stroke(); c.restore();
  }
  private drawRulers() {
    if (!app.showRulers) return;
    const d = this.doc, z = d ? app.view.zoom : 1, pan = d ? app.view : { panX: 0, panY: 0 };
    const steps = [1, 2, 5, 10, 20, 25, 50, 100, 200, 250, 500, 1000, 2000, 5000];
    const step = steps.find(s => s * z >= 50) || 10000;
    const draw = (cv: Canvas, horiz: boolean) => {
      const x = ctx2d(cv), len = horiz ? this.cw : this.ch;
      x.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
      x.fillStyle = '#25282e'; x.fillRect(0, 0, horiz ? len : RULER, horiz ? RULER : len);
      x.strokeStyle = '#6b7079'; x.fillStyle = '#9aa0aa'; x.font = '9px system-ui, sans-serif'; x.lineWidth = 1;
      const off = horiz ? pan.panX : pan.panY;
      const start = Math.floor(-off / z / step) * step;
      x.beginPath();
      for (let v = start; v * z + off < len; v += step / 5) {
        const p = Math.round(v * z + off) + 0.5;
        const major = Math.abs(v / step - Math.round(v / step)) < 1e-6;
        const tick = major ? RULER : 5;
        if (horiz) { x.moveTo(p, RULER); x.lineTo(p, RULER - tick); } else { x.moveTo(RULER, p); x.lineTo(RULER - tick, p); }
        if (major) {
          if (horiz) x.fillText(String(Math.round(v)), p + 2, 9);
          else { x.save(); x.translate(9, p + 2); x.rotate(-Math.PI / 2); x.textAlign = 'right'; x.fillText(String(Math.round(v)), 0, 0); x.restore(); }
        }
      }
      x.stroke();
      if (this.pointer) {
        const p = horiz ? this.pointer.sx : this.pointer.sy;
        x.strokeStyle = '#4ea1ff'; x.beginPath();
        if (horiz) { x.moveTo(p, 0); x.lineTo(p, RULER); } else { x.moveTo(0, p); x.lineTo(RULER, p); }
        x.stroke();
      }
    };
    draw(this.rulerTop, true); draw(this.rulerLeft, false);
  }

  // ---- input ----
  private info(e: PointerEvent | MouseEvent): PointerInfo {
    const r = this.canvas.getBoundingClientRect();
    const sx = e.clientX - r.left, sy = e.clientY - r.top;
    const p = this.toDoc(sx, sy);
    const pe = e as PointerEvent;
    let pressure = pe.pointerType === 'pen' ? (pe.pressure || 0.5) : 1;
    return { x: p.x, y: p.y, sx, sy, button: e.button, shift: e.shiftKey, alt: e.altKey, ctrl: e.ctrlKey || e.metaKey, pressure, e: pe };
  }
  /** Snap a doc point to guides / grid when enabled. */
  snapPoint(x: number, y: number): { x: number; y: number } {
    const d = this.doc; if (!d || !app.snap) return { x, y };
    const th = 6 / this.zoom;
    const cand = (v: number, lines: number[]) => { let best = v, bd = th; for (const l of lines) { const dd = Math.abs(l - v); if (dd < bd) { bd = dd; best = l; } } return best; };
    const vx = [0, d.w, ...(app.showGuides ? d.guidesV : [])], hy = [0, d.h, ...(app.showGuides ? d.guidesH : [])];
    if (app.showGrid) { const g = app.gridSize; vx.push(Math.round(x / g) * g); hy.push(Math.round(y / g) * g); }
    return { x: cand(x, vx), y: cand(y, hy) };
  }

  private bindEvents() {
    const cv = this.canvas;
    cv.addEventListener('contextmenu', e => e.preventDefault());
    // pointerdown focuses the canvas itself; the mousedown default would also take focus away from
    // an editor a tool just opened (the text tool's box)
    cv.addEventListener('mousedown', e => e.preventDefault());
    const down = (e: PointerEvent) => {
      if (!this.doc) return;
      const p = this.info(e);
      if (e.button === 1 || this.spaceDown || (e.button === 0 && this.getTool()?.id === 'hand')) {
        this.panning = { sx: e.clientX, sy: e.clientY, px: app.view.panX, py: app.view.panY };
        capture(cv, e.pointerId); return;
      }
      // grabbing a guide
      if (app.showGuides && this.getTool()?.id === 'move') {
        const g = this.hitGuide(p.sx, p.sy);
        if (g) { this.draggingGuide = g; capture(cv, e.pointerId); return; }
      }
      if (e.button !== 0 && e.button !== 2) return;
      this.pressed = true;
      this.strokeStart = this.doc.history.index;
      capture(cv, e.pointerId);
      this.getTool()?.down?.(p);
      this.request();
    };
    const move = (e: PointerEvent, coalesced = true) => {
      const p = this.info(e);
      this.pointer = { sx: p.sx, sy: p.sy };
      app.events.emit('render');
      document.dispatchEvent(new CustomEvent('ht-pointer', { detail: { x: p.x, y: p.y } }));
      if (this.panning) {
        const v = app.view; v.panX = this.panning.px + e.clientX - this.panning.sx; v.panY = this.panning.py + e.clientY - this.panning.sy;
        app.events.emit('view'); return;
      }
      if (this.draggingGuide) {
        const d = this.doc!, g = this.draggingGuide;
        if (g.axis === 'h') d.guidesH[g.index] = Math.round(p.y); else d.guidesV[g.index] = Math.round(p.x);
        this.request(); return;
      }
      const t = this.getTool();
      if (this.pressed) {
        const evs = coalesced && (e as any).getCoalescedEvents ? (e as any).getCoalescedEvents() as PointerEvent[] : [e];
        for (const ce of evs.length ? evs : [e]) t?.move?.(this.info(ce));
      } else t?.hover?.(p);
      this.updateCursor();
      this.request();
    };
    const end = (e: PointerEvent) => {
      if (this.panning) { this.panning = null; return; }
      if (this.draggingGuide) {
        const d = this.doc!, g = this.draggingGuide; const p = this.info(e);
        const out = g.axis === 'h' ? p.sy < 0 : p.sx < 0;
        if (out) (g.axis === 'h' ? d.guidesH : d.guidesV).splice(g.index, 1);
        this.draggingGuide = null; this.request(); return;
      }
      if (!this.pressed) return;
      this.pressed = false;
      this.getTool()?.up?.(this.info(e));
      this.request();
    };

    // ---- touch: one finger uses the tool, two fingers pinch-zoom and pan ----
    // A one-finger touch is held back for a moment, so the first finger of a pinch doesn't paint.
    // Its events are replayed to the tool as soon as it's clearly a one-finger stroke (or a tap).
    const touches = new Map<number, { x: number; y: number }>();
    let pending: { id: number; evs: PointerEvent[]; timer: number } | null = null;
    let pinch: { d: number; z: number; mx: number; my: number; px: number; py: number } | null = null;
    let touchLocked = false; // after a pinch, ignore leftover fingers until all are lifted
    const flush = () => {
      if (!pending) return;
      const { evs, timer } = pending; pending = null; clearTimeout(timer);
      down(evs[0]);
      for (let i = 1; i < evs.length; i++) move(evs[i], false);
    };
    const mid = () => {
      const [a, b] = [...touches.values()], r = cv.getBoundingClientRect();
      return { mx: (a.x + b.x) / 2 - r.left, my: (a.y + b.y) / 2 - r.top, d: Math.max(1, Math.hypot(a.x - b.x, a.y - b.y)) };
    };
    const startPinch = () => {
      if (pending) { clearTimeout(pending.timer); pending = null; }
      // a stroke that already started is taken back, so the pinch leaves the image untouched
      if (this.pressed && this.doc) {
        const h = this.doc.history, at = this.strokeStart;
        this.pressed = false;
        const last = this.lastTouch;
        if (last) this.getTool()?.up?.(this.info(last));
        if (h.index > at) { while (h.index > at) h.undo(); h.stack.length = h.index; this.doc.events.emit('history'); }
      }
      this.panning = null; this.draggingGuide = null;
      const m = mid(), v = app.view;
      pinch = { ...m, z: this.zoom, px: v.panX, py: v.panY };
      touchLocked = true;
    };
    const pinchMove = () => {
      if (!pinch || !this.doc) return;
      const m = mid(), v = app.view;
      const z = clamp(pinch.z * m.d / pinch.d, 0.01, 64);
      // keep the image point that was under the fingers' midpoint under the new midpoint
      const dx = (pinch.mx - pinch.px) / pinch.z, dy = (pinch.my - pinch.py) / pinch.z;
      v.zoom = z; v.panX = m.mx - dx * z; v.panY = m.my - dy * z;
      app.events.emit('view');
    };

    cv.addEventListener('pointerdown', e => {
      cv.focus();
      if (e.pointerType !== 'touch') { down(e); return; }
      touches.set(e.pointerId, { x: e.clientX, y: e.clientY });
      capture(cv, e.pointerId);
      if (!this.doc) return;
      if (touches.size === 2) { startPinch(); return; }
      if (touches.size > 2 || touchLocked) return;
      this.lastTouch = e;
      pending = { id: e.pointerId, evs: [e], timer: window.setTimeout(flush, View.TOUCH_HOLD) };
    });
    cv.addEventListener('pointermove', e => {
      if (e.pointerType !== 'touch') { move(e); return; }
      if (!touches.has(e.pointerId)) return;
      touches.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (pinch) { if (touches.size >= 2) pinchMove(); return; }
      if (touchLocked) return;
      this.lastTouch = e;
      if (pending && pending.id === e.pointerId) {
        pending.evs.push(e);
        // a clear drag starts right away
        const f = pending.evs[0];
        if (Math.hypot(e.clientX - f.clientX, e.clientY - f.clientY) > View.TOUCH_SLOP) flush();
        return;
      }
      move(e);
    });
    const touchEnd = (e: PointerEvent) => {
      if (e.pointerType !== 'touch') { end(e); return; }
      if (!touches.delete(e.pointerId)) return;
      if (pinch) { if (touches.size < 2) pinch = null; }
      else if (!touchLocked) {
        if (pending && pending.id === e.pointerId) { if (e.type === 'pointercancel') { clearTimeout(pending.timer); pending = null; } else flush(); }
        end(e);
      }
      if (touches.size === 0) { touchLocked = false; this.pointer = null; this.request(); }
    };
    cv.addEventListener('pointerup', touchEnd);
    cv.addEventListener('pointercancel', touchEnd);
    cv.addEventListener('pointerleave', e => { if (e.pointerType === 'touch') return; this.pointer = null; this.request(); });
    cv.addEventListener('dblclick', e => { if (this.doc) this.getTool()?.dblclick?.(this.info(e)); });
    cv.addEventListener('wheel', e => {
      e.preventDefault();
      if (!this.doc) return;
      const p = this.info(e);
      if (e.ctrlKey || e.metaKey || e.altKey) {
        const f = Math.exp(-e.deltaY * (e.deltaMode ? 0.05 : 0.0025));
        this.setZoom(this.zoom * f, p.sx, p.sy);
      } else {
        const v = app.view;
        if (e.shiftKey) v.panX -= e.deltaY; else { v.panX -= e.deltaX; v.panY -= e.deltaY; }
        app.events.emit('view');
      }
    }, { passive: false });

    // drag guides out of rulers
    const rulerDrag = (axis: 'h' | 'v') => (e: PointerEvent) => {
      const d = this.doc; if (!d) return;
      const list = axis === 'h' ? d.guidesH : d.guidesV;
      list.push(-1000);
      this.draggingGuide = { axis, index: list.length - 1 };
      app.showGuides = true;
      capture(cv, e.pointerId);
    };
    this.rulerTop.addEventListener('pointerdown', rulerDrag('h'));
    this.rulerLeft.addEventListener('pointerdown', rulerDrag('v'));
  }
  private hitGuide(sx: number, sy: number) {
    const d = this.doc!, v = app.view;
    for (let i = 0; i < d.guidesV.length; i++) if (Math.abs(v.panX + d.guidesV[i] * v.zoom - sx) < 4) return { axis: 'v' as const, index: i };
    for (let i = 0; i < d.guidesH.length; i++) if (Math.abs(v.panY + d.guidesH[i] * v.zoom - sy) < 4) return { axis: 'h' as const, index: i };
    return null;
  }
  updateCursor() {
    const t = this.getTool();
    let c = 'default';
    if (this.spaceDown || t?.id === 'hand') c = this.panning ? 'grabbing' : 'grab';
    else if (t?.brushRadius && t.brushRadius() * this.zoom >= 2) c = 'crosshair';
    else if (t?.cursor) c = t.cursor();
    else c = 'crosshair';
    if (this.canvas.style.cursor !== c) this.canvas.style.cursor = c;
  }
}

/** setPointerCapture throws if the pointer is already gone (very quick taps); losing capture is harmless. */
function capture(el: Element, id: number) { try { el.setPointerCapture(id); } catch { /* ignore */ } }

export const view = new View();
