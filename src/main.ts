import './styles.css';
import { app } from './core/app';
import { Doc, newLayer, refreshVector } from './core/doc';
import { el, ctx2d } from './core/util';
import { view } from './render/view';
import { TOOL_GROUPS, getTool, setTool, toolForKey, groupCurrent, tools } from './tools/registry';
import { brushOpts, pencilOpts, eraserOpts, cloneOpts, healOpts, spotOpts, dodgeOpts, burnOpts, blurOpts, sharpenOpts, smudgeOpts } from './tools/paint';
import { ICONS } from './ui/icons';
import { menubar, type MenuItem, popupMenu } from './ui/menu';
import { LayersPanel, HistoryPanel, PropertiesPanel } from './ui/panels';
import * as A from './ui/actions';
import * as D from './ui/dialogs';
import { presetsDialog, savePreset } from './ui/presets';
import { ADJUSTMENTS } from './ops/adjust';
import { FILTERS } from './ops/filters';
import { openFiles, pickFiles, placeFiles, exportDialog, saveAs, copy, paste, pasteBlob, clearSelectionPixels } from './io/files';
import { deserialize } from './io/project';
import { writeSession, readSession, clearSession, loadRecents, recentFiles, clearRecents, persistIfInstalled } from './io/storage';
import { openWithPicker, openHandles, save, saveAsPicker, fmtFromName } from './io/fsa';
import { initPWA, canInstall, install, isUpdating } from './pwa';
import { pickColorDialog } from './ui/colorpicker';
import { dialogOpen, dialog } from './ui/dialog';
import { closeMenus } from './ui/menu';
import { aiModel, setAiModel, MODEL_URLS } from './ai/segment';
import { sampleRow, showTips, hideTips, openSample } from './ui/firstrun';

/** Model used by Select > Subject, the Object Selection tool and Remove background. */
const aiModelMenu = (): MenuItem => ({ label: 'AI quality', submenu: () => [
  { label: 'Fast (built in)', checked: () => aiModel() === 'fast', action: () => setAiModel('fast') },
  { label: 'High detail (178 MB, first use)', checked: () => aiModel() === 'quality', action: () => setAiModel('quality') },
] });

view.getTool = getTool;

// ---------------- layout ----------------
const root = document.getElementById('app')!;
const toolbar = el('div', { class: 'toolbar' });
const optionsBar = el('div', { class: 'optionsbar' });
const tabs = el('div', { class: 'tabs' });
const work = el('div', { class: 'work' });
const status = el('div', { class: 'statusbar' });
const side = el('div', { class: 'side' });
const toasts = el('div', { class: 'toasts' });

const hasDoc = () => !!app.doc;
const saveAsDefault = () => (app.doc?.fileHandle && fmtFromName(app.doc.fileHandle.name)) || 'halftone';
const hasSel = () => !!app.doc?.selection;
const has = (f: () => boolean) => () => hasDoc() && f();

const MENUS: { label: string; items: () => MenuItem[] }[] = [
  { label: 'File', items: () => [
    { label: 'New…', shortcut: 'Ctrl+Alt+N', action: D.newDocDialog },
    { label: 'Open…', shortcut: 'Ctrl+O', action: openWithPicker },
    { label: 'Open recent', enabled: () => recentFiles().length > 0, submenu: [
      ...recentFiles().map(r => ({ label: r.name, action: () => openHandles([r.handle]) })),
      { sep: true }, { label: 'Clear recent files', action: clearRecents },
    ] },
    { label: 'Place as layer…', enabled: hasDoc, action: async () => placeFiles(await pickFiles()) },
    { sep: true },
    { label: app.doc?.fileHandle ? `Save to ${app.doc.fileHandle.name}` : 'Save', shortcut: 'Ctrl+S', enabled: hasDoc, action: () => save(app.doc!) },
    { label: 'Save as…', shortcut: 'Ctrl+Shift+S', enabled: hasDoc, action: () => saveAsPicker(app.doc!, saveAsDefault()) },
    { label: 'Save as PSD…', enabled: hasDoc, action: () => saveAsPicker(app.doc!, 'psd') },
    { label: 'Export…', shortcut: 'Ctrl+Alt+S', enabled: hasDoc, action: () => exportDialog('png') },
    { label: 'Quick export', enabled: hasDoc, submenu: (['png', 'jpeg', 'webp', 'gif', 'bmp', 'tiff', 'svg', 'pdf'] as const).map(f => ({ label: f.toUpperCase(), action: () => saveAs(app.doc!, f) })) },
    { sep: true },
    { label: 'Close', shortcut: 'Ctrl+W', enabled: hasDoc, action: A.closeDoc },
    ...(canInstall() ? [{ sep: true }, { label: 'Install Halftone…', action: install }] as MenuItem[] : []),
  ] },
  { label: 'Edit', items: () => {
    const h = app.doc?.history;
    return [
      { label: 'Undo' + (h?.canUndo ? ' ' + h.stack[h.index - 1].label : ''), shortcut: 'Ctrl+Z', enabled: !!h?.canUndo, action: () => h!.undo() },
      { label: 'Redo' + (h?.canRedo ? ' ' + h.stack[h.index].label : ''), shortcut: 'Ctrl+Shift+Z', enabled: !!h?.canRedo, action: () => h!.redo() },
      { sep: true },
      { label: 'Cut', shortcut: 'Ctrl+X', enabled: hasDoc, action: () => copy(false, true) },
      { label: 'Copy', shortcut: 'Ctrl+C', enabled: hasDoc, action: () => copy(false) },
      { label: 'Copy merged', shortcut: 'Ctrl+Shift+C', enabled: hasDoc, action: () => copy(true) },
      { label: 'Paste', shortcut: 'Ctrl+V', action: paste },
      { label: 'Clear', shortcut: 'Delete', enabled: hasDoc, action: () => clearSelectionPixels() },
      { sep: true },
      { label: 'Fill…', shortcut: 'Shift+F5', enabled: hasDoc, action: D.fillDialog },
      { label: 'Stroke…', enabled: has(hasSel), action: D.strokeDialog },
      { sep: true },
      { label: 'Free Transform', shortcut: 'Ctrl+T', enabled: hasDoc, action: A.freeTransform },
      { label: 'Transform layer', enabled: hasDoc, submenu: [
        { label: 'Flip horizontal', action: A.flipLayerH }, { label: 'Flip vertical', action: A.flipLayerV },
        { label: 'Rotate 90° clockwise', action: () => A.rotateLayer90(90) }, { label: 'Rotate 90° counter-clockwise', action: () => A.rotateLayer90(-90) }, { label: 'Rotate 180°', action: () => A.rotateLayer90(180) },
      ] },
      { sep: true },
      { label: 'Keyboard shortcuts', action: D.shortcutsDialog },
    ];
  } },
  { label: 'Image', items: () => [
    { label: 'Presets…', enabled: hasDoc, action: () => presetsDialog() },
    { label: 'Adjustments', enabled: hasDoc, submenu: ADJUSTMENTS.map(a => ({ label: a.label + (a.params.length || a.type === 'curves' ? '…' : ''), action: () => D.adjustDialog(a.type) })) },
    { sep: true },
    { label: 'Image Size…', shortcut: 'Ctrl+Alt+I', enabled: hasDoc, action: D.imageSizeDialog },
    { label: 'Canvas Size…', shortcut: 'Ctrl+Alt+C', enabled: hasDoc, action: D.canvasSizeDialog },
    { label: 'Rotate', enabled: hasDoc, submenu: [
      { label: '90° clockwise', action: A.rotateCW }, { label: '90° counter-clockwise', action: A.rotateCCW }, { label: '180°', action: A.rotate180 },
      { label: 'Arbitrary…', action: D.rotateDialog }, { sep: true }, { label: 'Flip horizontal', action: A.flipH }, { label: 'Flip vertical', action: A.flipV },
    ] },
    { label: 'Crop to selection', enabled: has(hasSel), action: A.cropToSelection },
    { label: 'Trim transparent edges', enabled: hasDoc, action: A.trimAction },
  ] },
  { label: 'Layer', items: () => {
    const l = app.doc?.active;
    return [
      { label: 'New layer', shortcut: 'Ctrl+Shift+N', enabled: hasDoc, action: A.newLayerAction },
      { label: 'New group', enabled: hasDoc, action: A.newGroupAction },
      { label: 'Group layer', shortcut: 'Ctrl+G', enabled: hasDoc, action: A.groupLayersAction },
      { label: 'Ungroup', shortcut: 'Ctrl+Shift+G', enabled: () => l?.kind === 'group', action: A.ungroupAction },
      { label: 'New adjustment layer', enabled: hasDoc, submenu: ADJUSTMENTS.map(a => ({ label: a.label, action: () => D.newAdjustmentLayer(a.type) })) },
      { label: 'Save adjustments as preset…', enabled: hasDoc, action: savePreset },
      { label: 'Duplicate layer', shortcut: 'Ctrl+J', enabled: !!l, action: A.duplicateAction },
      { label: 'Layer via copy', enabled: !!l, action: () => A.layerViaCopy(false) },
      { label: 'Layer via cut', shortcut: 'Ctrl+Shift+J', enabled: !!l, action: () => A.layerViaCopy(true) },
      { label: 'Delete layer', enabled: !!l, action: A.deleteLayerAction },
      { label: 'Remove background', enabled: l?.kind === 'raster', action: A.removeBackground },
      aiModelMenu(),
      { sep: true },
      { label: 'Layer style…', enabled: !!l, action: D.layerStyleDialog },
      { label: 'Layer mask', enabled: !!l, submenu: [
        { label: 'Reveal all', action: () => A.addMask(false), enabled: !l?.mask }, { label: 'Hide all', action: A.hideAllMask, enabled: !l?.mask },
        { label: 'Reveal selection', action: () => A.addMask(true), enabled: !l?.mask && hasSel() },
        { label: 'Apply', action: A.applyMask, enabled: !!l?.mask }, { label: 'Delete', action: A.deleteMask, enabled: !!l?.mask },
        { label: l?.maskEnabled === false ? 'Enable' : 'Disable', enabled: !!l?.mask, action: () => app.doc!.transact('Toggle Mask', () => { l!.maskEnabled = !l!.maskEnabled; }) },
      ] },
      { label: l?.clip ? 'Release clipping mask' : 'Create clipping mask', shortcut: 'Ctrl+Alt+G', enabled: !!l, action: A.toggleClip },
      { label: 'Rasterize', enabled: l?.kind === 'text' || l?.kind === 'shape', action: A.rasterizeActive },
      { sep: true },
      { label: 'Arrange', enabled: !!l, submenu: [
        { label: 'Bring to front', shortcut: 'Ctrl+Shift+]', action: () => A.arrange('front') }, { label: 'Bring forward', shortcut: 'Ctrl+]', action: () => A.arrange('forward') },
        { label: 'Send backward', shortcut: 'Ctrl+[', action: () => A.arrange('backward') }, { label: 'Send to back', shortcut: 'Ctrl+Shift+[', action: () => A.arrange('back') },
      ] },
      { label: 'Merge down', shortcut: 'Ctrl+E', enabled: !!l, action: A.mergeDownAction },
      { label: 'Merge visible', shortcut: 'Ctrl+Shift+E', enabled: hasDoc, action: A.mergeVisibleAction },
      { label: 'Flatten image', enabled: hasDoc, action: A.flattenAction },
    ];
  } },
  { label: 'Select', items: () => [
    { label: 'All', shortcut: 'Ctrl+A', enabled: hasDoc, action: A.selectAll },
    { label: 'Deselect', shortcut: 'Ctrl+D', enabled: has(hasSel), action: A.deselect },
    { label: 'Inverse', shortcut: 'Ctrl+Shift+I', enabled: hasDoc, action: A.invertSel },
    { label: 'Layer pixels', enabled: hasDoc, action: A.selectLayerAlpha },
    { label: 'Color range…', enabled: hasDoc, action: D.colorRangeDialog },
    { label: 'Subject', enabled: hasDoc, action: A.selectSubject },
    aiModelMenu(),
    { sep: true },
    { label: 'Modify', enabled: has(hasSel), submenu: [{ label: 'Feather…', shortcut: 'Shift+F6', action: A.featherSel }, { label: 'Expand…', action: A.growSel }, { label: 'Contract…', action: A.shrinkSel }, { label: 'Border…', action: A.borderSel }] },
  ] },
  { label: 'Filter', items: () => {
    const groups = [...new Set(FILTERS.map(f => f.group))];
    return [
      ...groups.map(g => ({ label: g, enabled: hasDoc, submenu: FILTERS.filter(f => f.group === g).map(f => ({ label: f.label, action: () => D.filterDialog(f) })) } as MenuItem)),
      { sep: true },
      { label: 'Liquify…', shortcut: 'Ctrl+Shift+X', enabled: hasDoc, action: D.liquifyDialog },
    ];
  } },
  { label: 'View', items: () => [
    { label: 'Zoom in', shortcut: 'Ctrl++', enabled: hasDoc, action: () => view.zoomStep(1) },
    { label: 'Zoom out', shortcut: 'Ctrl+-', enabled: hasDoc, action: () => view.zoomStep(-1) },
    { label: 'Fit on screen', shortcut: 'Ctrl+0', enabled: hasDoc, action: () => view.fit() },
    { label: 'Actual pixels', shortcut: 'Ctrl+1', enabled: hasDoc, action: () => view.actualPixels() },
    { sep: true },
    { label: 'Rulers', shortcut: 'Ctrl+R', checked: () => app.showRulers, action: () => { app.showRulers = !app.showRulers; view.resize(); } },
    { label: 'Grid', shortcut: "Ctrl+'", checked: () => app.showGrid, action: () => { app.showGrid = !app.showGrid; view.request(); } },
    { label: 'Guides', shortcut: 'Ctrl+;', checked: () => app.showGuides, action: () => { app.showGuides = !app.showGuides; view.request(); } },
    { label: 'Snap', checked: () => app.snap, action: () => { app.snap = !app.snap; } },
    { label: 'Grid size', submenu: [8, 16, 32, 50, 64, 100].map(n => ({ label: n + ' px', checked: () => app.gridSize === n, action: () => { app.gridSize = n; view.request(); } })) },
    { sep: true },
    { label: 'New guide…', enabled: hasDoc, action: A.addGuide },
    { label: 'Clear guides', enabled: hasDoc, action: A.clearGuides },
  ] },
  { label: 'Help', items: () => [{ label: 'Getting started tips', action: () => showTips(work, D.shortcutsDialog, true) }, { label: 'Keyboard shortcuts', action: D.shortcutsDialog }, { label: 'About Halftone', action: D.aboutDialog }] },
];
const menus = menubar(MENUS);

const brand = el('div', { class: 'brand', html: ICONS.logo + '<span>Halftone</span>' });
// Phones and touch screens: one menu button instead of the menu bar, undo/redo buttons
// (there's no keyboard), and a button that slides the side panels in.
const menuBtn = el('button', { class: 'icon-btn top-btn menu-btn', html: ICONS.menu, title: 'Menu', 'aria-label': 'Menu' });
menuBtn.onclick = () => {
  if (document.querySelector('.menu-pop')) { closeMenus(); return; }
  const r = menuBtn.getBoundingClientRect();
  popupMenu(r.left, r.bottom + 2, MENUS.map(m => ({ label: m.label, submenu: m.items })));
};
const presetsBtn = el('button', { class: 'top-presets', html: ICONS.presets + '<span>Presets</span>', title: 'Presets: ready-made looks for your photo', 'aria-label': 'Presets', onclick: () => { closeMenus(); presetsDialog(); } }) as HTMLButtonElement;
const undoBtn = el('button', { class: 'icon-btn top-btn undo-btn', html: ICONS.undo, title: 'Undo (Ctrl+Z)', 'aria-label': 'Undo', onclick: () => app.doc?.history.undo() }) as HTMLButtonElement;
const redoBtn = el('button', { class: 'icon-btn top-btn redo-btn', html: ICONS.redo, title: 'Redo (Ctrl+Shift+Z)', 'aria-label': 'Redo', onclick: () => app.doc?.history.redo() }) as HTMLButtonElement;
const panelsBtn = el('button', { class: 'icon-btn top-btn panels-btn', html: ICONS.panels, title: 'Layers and properties', 'aria-label': 'Layers and properties' });
const setSideOpen = (open: boolean) => { root.classList.toggle('side-open', open); panelsBtn.classList.toggle('on', open); };
panelsBtn.onclick = () => setSideOpen(!root.classList.contains('side-open'));
const scrim = el('div', { class: 'side-scrim', onclick: () => setSideOpen(false) });
const top = el('div', { class: 'topbar' }, menuBtn, brand, menus, el('div', { class: 'top-grow' }), presetsBtn, undoBtn, redoBtn, panelsBtn);
const renderUndo = () => { const h = app.doc?.history; undoBtn.disabled = !h?.canUndo; redoBtn.disabled = !h?.canRedo; presetsBtn.disabled = !app.doc; };

const layersPanel = new LayersPanel(), historyPanel = new HistoryPanel(), propsPanel = new PropertiesPanel();
const section = (title: string, body: HTMLElement, grow = false) => {
  const s = el('section', { class: 'side-sec' + (grow ? ' grow' : '') });
  const h = el('header', {}, title);
  h.onclick = () => s.classList.toggle('collapsed');
  s.append(h, body); return s;
};
side.append(section('Properties', propsPanel.root), section('History', historyPanel.root), section('Layers', layersPanel.root, true));

const center = el('div', { class: 'center' }, tabs, work);
root.append(top, optionsBar, el('div', { class: 'main' }, toolbar, center, scrim, side), status, toasts);
view.mount(work);

// ---------------- toolbar ----------------
function renderToolbar() {
  toolbar.innerHTML = '';
  TOOL_GROUPS.forEach((g, gi) => {
    const cur = tools.get(groupCurrent.get(gi)!)!;
    const b = el('button', { class: 'tool-btn' + (g.some(t => t.id === app.toolId) ? ' on' : ''), title: `${cur.label}${cur.key ? ` (${cur.key})` : ''}${g.length > 1 ? ' · right-click for more' : ''}`, html: cur.icon + (g.length > 1 ? '<i class="more"></i>' : '') });
    b.onclick = () => setTool(cur.id);
    const showGroup = (e: MouseEvent) => {
      e.preventDefault(); if (g.length < 2) return;
      const r = b.getBoundingClientRect(), items = g.map(t => ({ label: t.label + (t.key ? `  (${t.key})` : ''), checked: () => t.id === app.toolId, action: () => setTool(t.id) }));
      // the toolbar runs along the bottom on phones: open the group above it
      if (getComputedStyle(toolbar).flexDirection === 'row') popupMenu(r.left, r.top - 4, items, { above: true });
      else popupMenu(r.right + 4, r.top, items);
    };
    b.oncontextmenu = showGroup;
    let lp: any; b.onpointerdown = (e) => { lp = setTimeout(() => showGroup(e), 450); }; b.onpointerup = b.onpointerleave = () => clearTimeout(lp);
    toolbar.append(b);
  });
  const fg = el('button', { class: 'sw fg', style: { background: app.fg }, title: 'Foreground color' });
  const bg = el('button', { class: 'sw bg', style: { background: app.bg }, title: 'Background color' });
  fg.onclick = async () => { const c = await pickColorDialog(app.fg, 'Foreground color'); if (c) app.setColors(c); };
  bg.onclick = async () => { const c = await pickColorDialog(app.bg, 'Background color'); if (c) app.setColors(undefined, c); };
  const swap = el('button', { class: 'icon-btn xs swap', html: ICONS.swap, title: 'Swap colors (X)', onclick: () => app.setColors(app.bg, app.fg) });
  const def = el('button', { class: 'icon-btn xs def', title: 'Default colors (D)', html: '<svg viewBox="0 0 16 16" width="12" height="12"><rect x="1" y="1" width="8" height="8" fill="#000" stroke="#fff"/><rect x="6" y="6" width="8" height="8" fill="#fff" stroke="#000"/></svg>', onclick: () => app.setColors('#000000', '#ffffff') });
  toolbar.append(el('div', { class: 'swatches' }, bg, fg, swap, def));
}
app.events.on('tool', renderToolbar);
app.events.on('colors', renderToolbar);
renderToolbar();

// ---------------- options bar ----------------
function renderOptions() {
  optionsBar.innerHTML = '';
  const t = getTool();
  if (!t) return;
  optionsBar.append(el('span', { class: 'opt-tool', html: t.icon }), el('span', { class: 'opt-name' }, t.label));
  if (t.options) optionsBar.append(t.options());
  const d = app.doc;
  if (d?.editMask && d.active?.mask) optionsBar.append(el('span', { class: 'mask-pill', title: 'Click the layer thumbnail to paint pixels again' }, 'Editing mask'));
}
app.events.on('tool', renderOptions);
app.events.on('options', () => { if (app.toolId === 'transform' || app.toolId === 'text') renderOptions(); });
renderOptions();

// ---------------- tabs & status ----------------
function renderTabs() {
  tabs.innerHTML = '';
  for (const d of app.docs) {
    const t = el('div', { class: 'tab' + (d === app.doc ? ' active' : ''), title: d.fileHandle?.name || d.fileHandleName || d.name }, el('span', {}, d.name + (d.dirty ? ' •' : '')),
      el('button', { class: 'icon-btn xs', html: ICONS.close, title: 'Close', onclick: (e: Event) => { e.stopPropagation(); A.closeDoc(d); } }));
    t.onclick = () => app.setDoc(d);
    tabs.append(t);
  }
  tabs.append(el('button', { class: 'tab-new', title: 'New image', onclick: D.newDocDialog }, '+'));
  work.classList.toggle('empty', !app.doc);
  document.title = app.doc ? `${app.doc.name}${app.doc.dirty ? ' •' : ''} · Halftone` : 'Halftone · Photo Editor';
  welcome.style.display = app.doc ? 'none' : '';
  if (app.doc) showTips(work, D.shortcutsDialog); else hideTips(false);
}
const welcome = el('div', { class: 'welcome' },
  el('div', { class: 'wl-logo', html: ICONS.logo.replace(/width="22" height="22"/, 'width="64" height="64"') }),
  el('h1', {}, 'Halftone'),
  el('p', {}, 'A photo editor that runs entirely in your browser. Nothing is uploaded.'),
  el('div', { class: 'wl-actions' },
    el('button', { class: 'btn primary big', onclick: openWithPicker }, 'Open image…'),
    el('button', { class: 'btn big', onclick: D.newDocDialog }, 'New image…')),
  el('p', { class: 'hint' }, 'Or drop files anywhere, or paste an image with Ctrl+V. Opens PNG, JPEG, WebP, GIF, BMP, TIFF, SVG, PSD, PSB and more.'),
  el('h2', { class: 'wl-sub' }, 'No photo handy? Try a sample'),
  sampleRow(() => demoDoc()));
work.append(welcome);

let cursorPos = '';
document.addEventListener('ht-pointer', (e: any) => { cursorPos = `${Math.floor(e.detail.x)}, ${Math.floor(e.detail.y)}`; renderStatus(); });
function renderStatus() {
  const d = app.doc;
  status.textContent = '';
  if (!d) return;
  const zoomIn = el('input', { class: 'zoom-in', value: Math.round(view.zoom * 1000) / 10 + '%' }) as HTMLInputElement;
  zoomIn.onchange = () => { const v = parseFloat(zoomIn.value); if (v > 0) view.setZoom(v / 100); };
  zoomIn.onkeydown = e => e.stopPropagation();
  status.append(zoomIn, el('span', {}, `${d.w} × ${d.h} px`), el('span', {}, cursorPos), el('span', { class: 'grow' }), el('span', { class: 'hint' }, d.history.canUndo ? `Last: ${d.history.stack[d.history.index - 1].label}` : ''));
}
let docUnsub: (() => void)[] = [];
app.events.on('docs', () => {
  docUnsub.forEach(f => f()); docUnsub = [];
  const d = app.doc;
  if (d) {
    docUnsub.push(d.events.on('history', () => { renderTabs(); renderStatus(); renderUndo(); }));
    let pill = false;
    docUnsub.push(d.events.on('layers', () => {
      if (d.editMask && !d.active?.mask) d.editMask = false;
      const now = !!(d.editMask && d.active?.mask);
      if (now !== pill) { pill = now; renderOptions(); }
    }));
  }
  renderTabs(); renderStatus(); renderOptions(); renderUndo();
});
app.events.on('view', renderStatus);
renderTabs(); renderUndo();

// ---------------- toasts ----------------
// Errors stay longer (they're longer and need reading) and close on click.
app.events.on('toast', t => {
  const err = t.kind === 'error';
  const n = el('div', { class: 'toast ' + (t.kind || 'info'), role: err ? 'alert' : 'status', title: 'Click to dismiss' }, t.text);
  const ms = err ? Math.max(6000, Math.min(12000, t.text.length * 60)) : 3200;
  const out = () => { n.classList.add('out'); setTimeout(() => n.remove(), 500); };
  n.onclick = out;
  toasts.append(n);
  setTimeout(out, ms);
});

// ---------------- keyboard ----------------
const SIZE_OPTS: Record<string, any> = { brush: brushOpts, pencil: pencilOpts, eraser: eraserOpts, clone: cloneOpts, heal: healOpts, spotHeal: spotOpts, dodge: dodgeOpts, burn: burnOpts, blurTool: blurOpts, sharpenTool: sharpenOpts, smudge: smudgeOpts };
function isTyping(e: KeyboardEvent) { const t = e.target as HTMLElement; return t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable); }

document.addEventListener('keydown', e => {
  if (dialogOpen() || isTyping(e)) return;
  if (e.key === 'Escape' && document.querySelector('.menu-pop')) { e.preventDefault(); closeMenus(); return; }
  const ctrl = e.ctrlKey || e.metaKey, k = e.key.toLowerCase(), d = app.doc;
  if (e.key === ' ' && !view.spaceDown) { view.spaceDown = true; view.updateCursor(); e.preventDefault(); return; }
  // tool gets first chance (Enter/Escape/arrows)
  if (!ctrl && getTool()?.keydown?.(e)) { e.preventDefault(); return; }
  const run = (f: () => void) => { e.preventDefault(); closeMenus(); f(); };
  if (ctrl) {
    const S = e.shiftKey, Al = e.altKey;
    if (k === 'z' && !S) return run(() => d?.history.undo());
    if ((k === 'z' && S) || k === 'y') return run(() => d?.history.redo());
    if (k === 'o') return run(openWithPicker);
    if (k === 'n' && S) return run(() => d && A.newLayerAction());
    if (k === 'n') return run(D.newDocDialog);
    if (k === 's' && Al) return run(() => d && exportDialog('png'));
    if (k === 's' && S) return run(() => d && saveAsPicker(d, saveAsDefault()));
    if (k === 's') return run(() => d && save(d));
    if (k === 'w') return run(A.closeDoc);
    if (!d) return;
    if (k === 'a') return run(A.selectAll);
    if (k === 'd') return run(A.deselect);
    if (k === 'i' && S) return run(A.invertSel);
    if (k === 'i' && Al) return run(D.imageSizeDialog);
    if (k === 'c' && Al) return run(D.canvasSizeDialog);
    if (k === 'c') return run(() => copy(S));
    if (k === 'x' && S) return run(D.liquifyDialog);
    if (k === 'x') return run(() => copy(false, true));
    if (k === 'v') return; // handled by the paste event so images from other apps work
    if (k === 't') return run(A.freeTransform);
    if (k === 'j' && S) return run(() => A.layerViaCopy(true));
    if (k === 'j') return run(() => (d.selection ? A.layerViaCopy(false) : A.duplicateAction()));
    if (k === 'e' && S) return run(A.mergeVisibleAction);
    if (k === 'e') return run(A.mergeDownAction);
    if (k === 'g' && Al) return run(A.toggleClip);
    if (k === 'g' && S) return run(A.ungroupAction);
    if (k === 'g') return run(A.groupLayersAction);
    if (k === '0') return run(() => view.fit());
    if (k === '1') return run(() => view.actualPixels());
    if (k === '=' || k === '+') return run(() => view.zoomStep(1));
    if (k === '-') return run(() => view.zoomStep(-1));
    if (k === 'r') return run(() => { app.showRulers = !app.showRulers; view.resize(); });
    if (k === "'") return run(() => { app.showGrid = !app.showGrid; view.request(); });
    if (k === ';') return run(() => { app.showGuides = !app.showGuides; view.request(); });
    if (e.key === ']') return run(() => A.arrange(S ? 'front' : 'forward'));
    if (e.key === '[') return run(() => A.arrange(S ? 'back' : 'backward'));
    return;
  }
  if (e.key === 'F5' && e.shiftKey) return run(() => d && D.fillDialog());
  if (e.key === 'F6' && e.shiftKey) return run(() => d && A.featherSel());
  if (e.key === 'Delete' || e.key === 'Backspace') return run(() => d && clearSelectionPixels());
  if (e.key === 'Escape' && d?.selection) return run(A.deselect);
  if (k === 'x' && !e.altKey) return run(() => app.setColors(app.bg, app.fg));
  if (k === 'd' && !e.altKey) return run(() => app.setColors('#000000', '#ffffff'));
  if (e.key === '[' || e.key === ']') {
    const o = SIZE_OPTS[app.toolId]; if (!o) return;
    return run(() => { const f = e.key === ']' ? 1.15 : 1 / 1.15; o.size = Math.max(1, Math.min(1000, Math.round(o.size * f + (e.key === ']' ? 1 : -1) * (o.size < 10 ? 1 : 0)))); app.events.emit('tool'); view.request(); });
  }
  if (/^[a-z]$/.test(k) && !e.altKey) {
    const id = toolForKey(k, e.shiftKey);
    if (id) return run(() => setTool(id));
  }
});
document.addEventListener('keyup', e => { if (e.key === ' ') { view.spaceDown = false; view.updateCursor(); } });

// ---------------- drop & paste ----------------
document.addEventListener('dragover', e => { if (e.dataTransfer?.types.includes('Files')) { e.preventDefault(); root.classList.add('dropping'); } });
document.addEventListener('dragleave', e => { if (!e.relatedTarget) root.classList.remove('dropping'); });
document.addEventListener('drop', e => {
  root.classList.remove('dropping');
  const files = [...(e.dataTransfer?.files || [])];
  if (!files.length) return;
  e.preventDefault();
  // dropping onto the canvas of an open image adds layers; elsewhere opens new tabs
  if (app.doc && (e.target as HTMLElement).closest('.work') && !e.shiftKey) { placeFiles(files); return; }
  // Ask for file handles now (they're only available during the event) so Save can write back to the dropped files.
  const items = [...(e.dataTransfer?.items || [])].filter(i => i.kind === 'file');
  const handles = items.length === files.length && items.every(i => i.getAsFileSystemHandle) ? Promise.all(items.map(i => i.getAsFileSystemHandle!())) : null;
  (async () => {
    const hs = handles && await handles.catch(() => null);
    if (hs && hs.every(h => h?.kind === 'file')) openFiles(files, hs as FileSystemFileHandle[]);
    else openFiles(files);
  })();
});
document.addEventListener('paste', e => {
  if (isTyping(e as any) || dialogOpen()) return;
  const item = [...(e.clipboardData?.items || [])].find(i => i.type.startsWith('image/'));
  e.preventDefault();
  if (item) { const f = item.getAsFile(); if (f) pasteBlob(f); }
  else paste();
});

// ---------------- autosave ----------------
// Every 20 s while anything is unsaved, the open images go to the Origin Private File System
// (IndexedDB where OPFS can't be written). Once everything is saved, the copy is dropped.
let saving = false, stored = false;
setInterval(async () => {
  if (saving) return;
  const dirty = app.docs.some(d => d.dirty);
  if (!dirty && !stored) return;
  saving = true;
  try {
    if (dirty) { await writeSession(app.docs); stored = true; persistIfInstalled(); }
    else { await clearSession(); stored = false; }
  } catch (err) { console.warn('autosave failed', err); } finally { saving = false; }
}, 20000);
window.addEventListener('beforeunload', e => { if (app.docs.some(d => d.dirty) && !isUpdating()) { e.preventDefault(); e.returnValue = ''; } });

(async () => {
  loadRecents();
  const s = await readSession();
  if (!s?.docs?.length) return;
  stored = true;
  const when = new Date(s.savedAt).toLocaleString();
  dialog('Restore your work?', el('p', {}, `Halftone kept a copy of ${s.docs.length} open image${s.docs.length > 1 ? 's' : ''} from ${when}.`), {
    ok: 'Restore', cancel: 'Discard',
    onOk: async () => {
      for (let i = 0; i < s.docs.length; i++) {
        try { const d = await deserialize(s.docs[i]); d.dirty = true; d.fileHandle = s.handles[i] || null; if (d.fileHandle) d.fileHandleName = d.fileHandle.name; app.openDoc(d); }
        catch (err) { console.error(err); }
      }
    },
    onCancel: () => { clearSession(); stored = false; },
  });
})();

// ---------------- sample document ----------------
function demoDoc() {
  const d = new Doc(1200, 800, 'Sample');
  const bg = newLayer('raster', d.w, d.h, 'Background');
  const x = ctx2d(bg.canvas);
  const g = x.createLinearGradient(0, 0, 0, d.h); g.addColorStop(0, '#1d3b6b'); g.addColorStop(0.55, '#f08a5d'); g.addColorStop(1, '#2a1b3d');
  x.fillStyle = g; x.fillRect(0, 0, d.w, d.h);
  x.fillStyle = '#ffd38a'; x.beginPath(); x.arc(820, 430, 110, 0, Math.PI * 2); x.fill();
  x.fillStyle = '#1a1426';
  x.beginPath(); x.moveTo(0, 620); for (let i = 0; i <= 12; i++) x.lineTo(i * 100, 560 + Math.sin(i * 1.7) * 60); x.lineTo(d.w, d.h); x.lineTo(0, d.h); x.fill();
  d.layers.push(bg);
  const t = newLayer('text', d.w, d.h, 'Halftone');
  t.text = { text: 'Halftone', font: 'Georgia', size: 120, color: '#ffffff', bold: true, italic: false, align: 'left', x: 80, y: 90, lineHeight: 1.2, letterSpacing: 2 };
  t.styles = { dropShadow: { enabled: true, color: '#000000', opacity: 0.5, angle: 120, distance: 8, size: 16 } };
  refreshVector(t, d.w, d.h);
  d.layers.push(t); d.activeId = bg.id; d.dirty = false;
  app.openDoc(d);
}

setTool('brush');
import * as IO from './io/files';
import * as PSD from './io/psd';
import { compositeNew } from './render/composite';
import * as DOCOPS from './core/docops';
import * as DOCM from './core/doc';
import * as RENDER from './render/composite';
import * as FSA from './io/fsa';
import * as STORAGE from './io/storage';
import * as PROJECT from './io/project';
import * as PRESETS from './core/presets';
(window as any).__halftone = { app, view, demoDoc, openSample: (id: string) => openSample(id, demoDoc), showTips: () => showTips(work, D.shortcutsDialog, true), A, D, AI: { aiModel, setAiModel, MODEL_URLS }, IO, PSD, DOCOPS, FSA, STORAGE, PROJECT, PRESETS, DOCM, RENDER, setTool, ADJUSTMENTS, FILTERS, newLayer, refreshVector, compositeNew };
initPWA();
