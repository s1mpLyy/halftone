import { app } from '../core/app';
import { BLEND_MODES, type Doc, type Layer, newLayer, bump, refreshVector, duplicateLayer } from '../core/doc';
import { createCanvas, ctx2d, el } from '../core/util';
import { adjustDef, ADJUSTMENTS } from '../ops/adjust';
import { hasStyles } from '../render/composite';
import { view } from '../render/view';
import { ICONS } from './icons';
import { adjustEditor, histogram } from './params';
import { layerStyleDialog, newAdjustmentLayer } from './dialogs';
import * as A from './actions';
const { addMask } = A;
import { colorInput, numberInput, checkbox, select } from './controls';
import { FONTS } from '../tools/vector';
import { popupMenu } from './menu';

const thumbCache = new WeakMap<Layer, { v: number; url: HTMLCanvasElement; m?: HTMLCanvasElement; mv?: number }>();
const TH = 34;

function thumb(doc: Doc, l: Layer): HTMLCanvasElement {
  const c = thumbCache.get(l);
  if (c && c.v === l.version) return c.url;
  const t = createCanvas(TH, TH), x = ctx2d(t);
  const k = Math.min(TH / doc.w, TH / doc.h), w = doc.w * k, h = doc.h * k;
  const ox = (TH - w) / 2, oy = (TH - h) / 2;
  // checker
  for (let yy = 0; yy < TH; yy += 5) for (let xx = 0; xx < TH; xx += 5) { x.fillStyle = ((xx + yy) / 5) % 2 ? '#cfcfcf' : '#fff'; x.fillRect(xx, yy, 5, 5); }
  x.fillStyle = 'rgba(0,0,0,0)';
  if (l.kind === 'adjustment') {
    x.fillStyle = '#2a2d33'; x.fillRect(0, 0, TH, TH);
  } else if (l.kind !== 'group') {
    // the bare layer pixels, scaled straight from the layer canvas (no doc-sized render for big images)
    x.save(); x.beginPath(); x.rect(ox, oy, w, h); x.clip();
    x.imageSmoothingQuality = 'high';
    x.drawImage(l.canvas, ox + l.x * k, oy + l.y * k, l.canvas.width * k, l.canvas.height * k);
    x.restore();
  }
  x.strokeStyle = 'rgba(0,0,0,.4)'; x.strokeRect(0.5, 0.5, TH - 1, TH - 1);
  thumbCache.set(l, { v: l.version, url: t });
  return t;
}
function maskThumb(doc: Doc, l: Layer): HTMLCanvasElement {
  const c = thumbCache.get(l);
  if (c?.m && c.mv === l.version) return c.m;
  const t = createCanvas(TH, TH), x = ctx2d(t);
  x.fillStyle = '#000'; x.fillRect(0, 0, TH, TH);
  const k = Math.min(TH / doc.w, TH / doc.h), w = doc.w * k, h = doc.h * k;
  const m = createCanvas(TH, TH), mx = ctx2d(m);
  mx.drawImage(l.mask!, (TH - w) / 2, (TH - h) / 2, w, h); mx.globalCompositeOperation = 'source-in'; mx.fillStyle = '#fff'; mx.fillRect(0, 0, TH, TH);
  x.drawImage(m, 0, 0);
  const e = thumbCache.get(l);
  if (e) { e.m = t; e.mv = l.version; }
  return t;
}

let dragId = 0;

export class LayersPanel {
  root = el('div', { class: 'panel layers' });
  private raf = 0;
  private unsub: (() => void) | null = null;
  constructor() {
    app.events.on('docs', () => this.attach());
    this.attach();
  }
  private attach() {
    this.unsub?.();
    const d = app.doc;
    if (d) { const a = d.events.on('layers', () => this.request()), b = d.events.on('history', () => this.request()); this.unsub = () => { a(); b(); }; }
    this.request();
  }
  /** While a layer name is being edited, re-renders wait (they would throw the text field away). */
  private renaming = false;
  request() { if (!this.raf && !this.renaming) this.raf = requestAnimationFrame(() => { this.raf = 0; this.render(); }); }

  render() {
    const d = app.doc; this.root.innerHTML = '';
    if (!d) { this.root.append(el('div', { class: 'empty' }, 'No image open')); return; }
    const a = d.active;
    // header: blend + opacity + locks
    const blend = el('select', { disabled: !a || a.kind === 'adjustment' && false }) as HTMLSelectElement;
    BLEND_MODES.forEach(([n, op]) => blend.append(el('option', { value: op, selected: a?.blend === op }, n)));
    blend.onchange = () => a && d.transact('Blend Mode', () => { a.blend = blend.value as GlobalCompositeOperation; });
    const op = el('input', { type: 'number', min: 0, max: 100, value: Math.round((a?.opacity ?? 1) * 100), class: 'num' }) as HTMLInputElement;
    const opR = el('input', { type: 'range', min: 0, max: 100, value: Math.round((a?.opacity ?? 1) * 100) }) as HTMLInputElement;
    let before: any = null;
    const setOp = (v: number, commit: boolean) => {
      if (!a) return; if (!before) before = d.capture();
      a.opacity = Math.max(0, Math.min(1, v / 100)); op.value = String(Math.round(v)); opR.value = String(Math.round(v)); view.invalidate();
      if (commit) { d.history.pushSnapshot('Opacity', before, d.capture()); before = null; }
    };
    opR.oninput = () => setOp(+opR.value, false); opR.onchange = () => setOp(+opR.value, true);
    op.onchange = () => setOp(+op.value, true);
    const lockBtn = (title: string, on: boolean, icon: string, fn: () => void) => el('button', { class: 'icon-btn sm' + (on ? ' on' : ''), title, html: icon, onclick: fn });
    this.root.append(el('div', { class: 'layers-head' },
      blend,
      el('label', { class: 'op' }, el('span', {}, 'Opacity'), opR, op),
      el('div', { class: 'locks' }, el('span', {}, 'Lock'),
        lockBtn('Lock transparent pixels', !!a?.lockAlpha, '<svg viewBox="0 0 24 24" width="16" height="16"><rect x="4" y="4" width="7" height="7" fill="currentColor"/><rect x="13" y="13" width="7" height="7" fill="currentColor"/><rect x="4" y="4" width="16" height="16" fill="none" stroke="currentColor"/></svg>', () => a && d.transact('Lock Transparency', () => { a.lockAlpha = !a.lockAlpha; })),
        lockBtn('Lock layer', !!a?.locked, ICONS.lock, () => a && d.transact('Lock Layer', () => { a.locked = !a.locked; }))),
    ));
    const list = el('div', { class: 'layer-list' });
    const row = (l: Layer, depth: number) => {
      const isActive = l.id === d.activeId;
      const eye = el('button', { class: 'icon-btn sm eye', html: l.visible ? ICONS.eye : ICONS.eyeOff, title: 'Show/hide', onclick: (e: Event) => { e.stopPropagation(); d.transact(l.visible ? 'Hide Layer' : 'Show Layer', () => { l.visible = !l.visible; }); } });
      const name = el('span', { class: 'lname' }, l.name);
      name.ondblclick = (e) => {
        e.stopPropagation();
        if (this.raf) { cancelAnimationFrame(this.raf); this.raf = 0; }
        this.renaming = true;
        const inp = el('input', { value: l.name, class: 'rename' }) as HTMLInputElement;
        name.replaceWith(inp); inp.focus(); inp.select();
        let finished = false;
        const finish = (save: boolean) => {
          if (finished) return; finished = true; this.renaming = false;
          const v = inp.value.trim();
          if (save && v && v !== l.name && d.all().includes(l)) d.transact('Rename Layer', () => { l.name = v; });
          this.request();
        };
        inp.onkeydown = ev => { ev.stopPropagation(); if (ev.key === 'Enter') finish(true); if (ev.key === 'Escape') finish(false); };
        inp.onblur = () => finish(true);
      };
      const pixThumb = l.kind === 'group' ? el('span', { class: 'gicon', html: ICONS.folder }) : l.kind === 'adjustment' ? el('span', { class: 'gicon', html: ICONS.adjust }) : thumb(d, l);
      const tWrap = el('span', { class: 'thumb' + (isActive && !d.editMask ? ' sel' : '') }, pixThumb);
      tWrap.onclick = (e) => { e.stopPropagation(); d.activeId = l.id; d.editMask = false; d.events.emit('layers'); app.events.emit('tool'); };
      let mWrap: HTMLElement | null = null;
      if (l.mask) {
        mWrap = el('span', { class: 'thumb mask' + (isActive && d.editMask ? ' sel' : '') + (l.maskEnabled ? '' : ' off'), title: 'Layer mask: click to paint on it (black hides, white shows). Shift-click to disable.' }, maskThumb(d, l));
        mWrap.onclick = (e) => {
          e.stopPropagation();
          if ((e as MouseEvent).shiftKey) { d.transact(l.maskEnabled ? 'Disable Mask' : 'Enable Mask', () => { l.maskEnabled = !l.maskEnabled; }); return; }
          d.activeId = l.id; d.editMask = true; d.events.emit('layers'); app.toast('Painting on the mask: black hides, white reveals');
        };
      }
      const exp = l.kind === 'group' ? el('button', { class: 'icon-btn xs caret' + (l.expanded ? ' open' : ''), html: '▸', onclick: (e: Event) => { e.stopPropagation(); l.expanded = !l.expanded; this.render(); } }) : el('span', { class: 'caret-sp' });
      const badges = el('span', { class: 'badges' },
        l.clip ? el('span', { class: 'badge', title: 'Clipped to the layer below' }, '↳') : null,
        hasStyles(l) ? el('span', { class: 'badge fx', title: 'Layer style', onclick: (e: Event) => { e.stopPropagation(); d.activeId = l.id; layerStyleDialog(); } }, 'fx') : null,
        l.locked ? el('span', { class: 'badge', html: ICONS.lock }) : null,
        l.kind === 'text' ? el('span', { class: 'badge' }, 'T') : null);
      const r = el('div', { class: 'layer-row' + (isActive ? ' active' : '') + (l.visible ? '' : ' hidden'), draggable: true, style: { paddingLeft: 4 + depth * 14 + 'px' } },
        eye, exp, l.clip ? el('span', { class: 'clip-ind' }, '↳') : null, tWrap, mWrap, name, badges);
      r.onclick = () => { if (d.activeId === l.id && !d.editMask) return; d.activeId = l.id; d.editMask = false; d.events.emit('layers'); app.events.emit('tool'); };
      r.oncontextmenu = (e) => { e.preventDefault(); d.activeId = l.id; d.events.emit('layers'); layerContextMenu(e.clientX, e.clientY); };
      r.ondragstart = (e) => { dragId = l.id; e.dataTransfer!.effectAllowed = 'move'; e.dataTransfer!.setData('text/plain', 'layer'); };
      r.ondragover = (e) => {
        if (!dragId) return; e.preventDefault();
        const b = r.getBoundingClientRect(), y = e.clientY - b.top;
        r.classList.remove('drop-above', 'drop-below', 'drop-into');
        r.classList.add(l.kind === 'group' && y > b.height * 0.3 && y < b.height * 0.7 ? 'drop-into' : y < b.height / 2 ? 'drop-above' : 'drop-below');
      };
      r.ondragleave = () => r.classList.remove('drop-above', 'drop-below', 'drop-into');
      r.ondrop = (e) => {
        e.preventDefault();
        const mode = r.classList.contains('drop-into') ? 'into' : r.classList.contains('drop-above') ? 'above' : 'below';
        r.classList.remove('drop-above', 'drop-below', 'drop-into');
        const src = d.find(dragId); dragId = 0;
        if (!src || src === l) return;
        // don't drop a group into itself
        const isDesc = (g: Layer, t: Layer): boolean => g.children.some(c => c === t || isDesc(c, t));
        if (src.kind === 'group' && isDesc(src, l)) return;
        d.transact('Move Layer', () => {
          const from = d.parentList(src.id)!; from.splice(from.indexOf(src), 1);
          if (mode === 'into') { l.children.push(src); l.expanded = true; }
          else { const to = d.parentList(l.id)!; const i = to.indexOf(l); to.splice(mode === 'above' ? i + 1 : i, 0, src); }
          d.activeId = src.id;
        });
      };
      list.append(r);
      if (l.kind === 'group' && l.expanded) for (const c of [...l.children].reverse()) row(c, depth + 1);
    };
    for (const l of [...d.layers].reverse()) row(l, 0);
    this.root.append(list);
    const btn = (icon: string, title: string, fn: (e: MouseEvent) => void) => el('button', { class: 'icon-btn', html: icon, title, onclick: fn });
    this.root.append(el('div', { class: 'layers-foot' },
      btn(ICONS.fx, 'Layer style', () => layerStyleDialog()),
      btn(ICONS.mask, 'Add layer mask (from selection if any)', () => addMask(true)),
      btn(ICONS.adjust, 'New adjustment layer', (e) => popupMenu(e.clientX, e.clientY - 300, ADJUSTMENTS.map(a => ({ label: a.label, action: () => newAdjustmentLayer(a.type) })))),
      btn(ICONS.folder, 'New group', () => d.transact('New Group', () => { const g = newLayer('group', 1, 1, 'Group ' + (d.all().filter(x => x.kind === 'group').length + 1)); d.addLayer(g); })),
      btn(ICONS.plus, 'New layer', () => d.transact('New Layer', () => d.addLayer(d.newRasterLayer()))),
      btn(ICONS.trash, 'Delete layer', () => a && d.transact('Delete Layer', () => d.removeLayer(a))),
    ));
    // keep the active row visible
    (list.querySelector('.active') as HTMLElement | null)?.scrollIntoView({ block: 'nearest' });
  }
}

export function layerContextMenu(x: number, y: number) {
  const d = app.doc!, l = d.active!;
  popupMenu(x, y, [
    { label: 'Duplicate Layer', action: () => d.transact('Duplicate Layer', () => { const c = duplicateLayer(l); d.addLayer(c, l); }) },
    { label: 'Delete Layer', action: () => d.transact('Delete Layer', () => d.removeLayer(l)) },
    { sep: true },
    { label: 'Layer Style…', action: layerStyleDialog },
    { label: l.clip ? 'Release Clipping Mask' : 'Create Clipping Mask', action: A.toggleClip },
    { label: l.mask ? 'Delete Layer Mask' : 'Add Layer Mask', action: () => (l.mask ? A.deleteMask() : addMask(true)) },
    l.mask ? { label: 'Apply Layer Mask', action: A.applyMask } : null,
    { label: 'Rasterize', action: A.rasterizeActive, enabled: l.kind === 'text' || l.kind === 'shape' },
    { sep: true },
    { label: 'Merge Down', action: A.mergeDownAction },
    { label: 'Merge Visible', action: A.mergeVisibleAction },
    { label: 'Flatten Image', action: A.flattenAction },
  ].filter(Boolean) as any);
}

// ---------------- History ----------------
export class HistoryPanel {
  root = el('div', { class: 'panel history' });
  private unsub: (() => void) | null = null;
  constructor() { app.events.on('docs', () => this.attach()); this.attach(); }
  private attach() { this.unsub?.(); const d = app.doc; if (d) this.unsub = d.events.on('history', () => this.render()); this.render(); }
  render() {
    const d = app.doc; this.root.innerHTML = '';
    if (!d) return;
    const h = d.history;
    const item = (label: string, i: number) => el('div', { class: 'hist-row' + (i === h.index ? ' active' : '') + (i > h.index ? ' future' : ''), onclick: () => h.jumpTo(i) }, label);
    const startLabel = h.hasTrimmedHistory ? 'Oldest available step' : 'Opened “' + d.name + '”';
    this.root.append(item(startLabel, 0), ...h.stack.map((c, i) => item(c.label, i + 1)));
    (this.root.querySelector('.active') as HTMLElement | null)?.scrollIntoView({ block: 'nearest' });
  }
}

// ---------------- Properties ----------------
export class PropertiesPanel {
  root = el('div', { class: 'panel props' });
  private unsub: (() => void) | null = null;
  private lastKey = '';
  constructor() { app.events.on('docs', () => this.attach()); this.attach(); }
  private attach() { this.unsub?.(); const d = app.doc; if (d) { const a = d.events.on('layers', () => this.maybe()), b = d.events.on('history', () => this.render()); this.unsub = () => { a(); b(); }; } this.render(); }
  private maybe() { const d = app.doc; const k = d ? `${d.activeId}|${d.active?.kind}|${d.w}x${d.h}` : ''; if (k !== this.lastKey) this.render(); }
  render() {
    const d = app.doc; this.root.innerHTML = '';
    if (!d) return;
    const l = d.active;
    this.lastKey = `${d.activeId}|${l?.kind}|${d.w}x${d.h}`;
    if (!l) { this.root.append(el('div', { class: 'hint' }, `${d.w} × ${d.h} px`)); return; }
    let before = d.capture();
    const commit = (label: string) => { d.history.pushSnapshot(label, before, d.capture()); before = d.capture(); };
    if (l.kind === 'adjustment' && l.adjust) {
      const def = adjustDef(l.adjust.type);
      const params = structuredClone(l.adjust.params);
      view.flush();
      const src = ctx2d(view.comp).getImageData(0, 0, Math.max(1, view.comp.width), Math.max(1, view.comp.height));
      this.root.append(el('div', { class: 'props-title' }, def.label),
        adjustEditor(l.adjust.type, params, histogram(src), () => { l.adjust = { type: l.adjust!.type, params: structuredClone(params) }; bump(l); view.invalidate(); }, () => commit('Edit ' + def.label)),
        el('div', { class: 'hint' }, 'Paint on the mask to limit where it applies.'));
      return;
    }
    if (l.kind === 'text' && l.text) {
      const t = { ...l.text };
      const upd = (label: string) => d.transact(label, () => { l.text = { ...t }; l.name = t.text.split('\n')[0].slice(0, 30) || 'Text'; refreshVector(l, d.w, d.h); });
      const ta = el('textarea', { class: 'props-text', value: t.text }) as HTMLTextAreaElement;
      ta.onkeydown = e => e.stopPropagation();
      ta.onchange = () => { t.text = ta.value; upd('Edit Text'); };
      const fontIn = el('input', { list: 'ht-fonts2', value: t.font, class: 'font-in' }) as HTMLInputElement;
      fontIn.onchange = () => { t.font = fontIn.value; upd('Font'); };
      this.root.append(el('div', { class: 'props-title' }, 'Text'), ta,
        el('label', { class: 'ctl' }, el('span', { class: 'lbl' }, 'Font'), fontIn, el('datalist', { id: 'ht-fonts2' }, ...FONTS.map(f => el('option', { value: f })))),
        numberInput('Size', t, 'size', 1, 2000, 1, () => upd('Font Size')),
        colorInput('Color', t, 'color', () => upd('Text Color')),
        checkbox('Bold', t, 'bold', () => upd('Bold')), checkbox('Italic', t, 'italic', () => upd('Italic')),
        select('Align', t, 'align', [['Left', 'left'], ['Center', 'center'], ['Right', 'right']], () => upd('Align')),
        numberInput('Line height', t, 'lineHeight', 0.5, 4, 0.05, () => upd('Line Height')),
        numberInput('X', t, 'x', -10000, 10000, 1, () => upd('Move Text')), numberInput('Y', t, 'y', -10000, 10000, 1, () => upd('Move Text')));
      return;
    }
    if (l.kind === 'shape' && l.shape) {
      const s: any = { ...l.shape, fillOn: !!l.shape.fill, strokeOn: !!l.shape.stroke, fillC: l.shape.fill || '#4ea1ff', strokeC: l.shape.stroke || '#000000' };
      const upd = (label: string) => d.transact(label, () => {
        l.shape = { ...l.shape!, x: s.x, y: s.y, w: s.w, h: s.h, radius: s.radius, sides: s.sides, strokeWidth: s.strokeWidth, fill: s.fillOn ? s.fillC : null, stroke: s.strokeOn ? s.strokeC : null };
        refreshVector(l, d.w, d.h);
      });
      this.root.append(el('div', { class: 'props-title' }, 'Shape'),
        checkbox('Fill', s, 'fillOn', () => upd('Fill')), colorInput('Fill color', s, 'fillC', () => upd('Fill')),
        checkbox('Stroke', s, 'strokeOn', () => upd('Stroke')), colorInput('Stroke color', s, 'strokeC', () => upd('Stroke')),
        numberInput('Stroke width', s, 'strokeWidth', 0, 500, 1, () => upd('Stroke')),
        ...(l.shape.kind !== 'path' ? [numberInput('X', s, 'x', -10000, 10000, 1, () => upd('Shape')), numberInput('Y', s, 'y', -10000, 10000, 1, () => upd('Shape')),
          numberInput('W', s, 'w', -10000, 10000, 1, () => upd('Shape')), numberInput('H', s, 'h', -10000, 10000, 1, () => upd('Shape'))] : []),
        ...(l.shape.kind === 'rect' ? [numberInput('Corner radius', s, 'radius', 0, 5000, 1, () => upd('Shape'))] : []),
        ...(l.shape.kind === 'polygon' ? [numberInput('Sides', s, 'sides', 3, 64, 1, () => upd('Shape'))] : []));
      return;
    }
    const info = el('div', { class: 'kv' },
      el('span', {}, 'Type'), el('span', {}, l.kind === 'raster' ? 'Pixel layer' : l.kind === 'group' ? 'Group' : l.kind),
      el('span', {}, 'Document'), el('span', {}, `${d.w} × ${d.h} px`),
      ...(l.kind === 'raster' ? [el('span', {}, 'Layer bounds'), el('span', {}, `${l.canvas.width} × ${l.canvas.height} at ${l.x}, ${l.y}`)] : []),
      el('span', {}, 'Mask'), el('span', {}, l.mask ? (l.maskEnabled ? 'Yes' : 'Disabled') : 'None'));
    this.root.append(el('div', { class: 'props-title' }, l.name), info);
  }
}
