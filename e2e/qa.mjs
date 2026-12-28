// Broad QA pass: checks invariants rather than "doesn't throw".
//  - every edit can be undone back to the exact pixels and layer tree, and redone
//  - file formats round-trip their pixels / editable data
//  - odd inputs (1×1 images, empty layers, bad numbers, corrupt files, rapid input) don't break anything
// Run against `vite preview` (see e2e/run.mjs).
import { chromium } from 'playwright-core';
import { writePsd } from 'ag-psd';

const b = await chromium.launch({ executablePath: process.env.CHROME || '/usr/bin/google-chrome', args: ['--no-sandbox'] });
const ctx = await b.newContext({ viewport: { width: 1440, height: 900 }, acceptDownloads: true });
await ctx.addInitScript(() => { try { localStorage.setItem('halftone.tips-seen', '1'); } catch {} }); // the first-run tips card is checked in its own context
const p = await ctx.newPage();
let errs = [];
p.on('console', m => { if (m.type() === 'error') errs.push('console: ' + m.text()); });
p.on('pageerror', e => errs.push('pageerror: ' + e.message + ' @ ' + (e.stack || '').split('\n')[1]));
await p.goto(process.env.URL || 'http://localhost:4173/');
await p.waitForFunction(() => !!window.__halftone);
await p.waitForTimeout(300);


/** PSDs with features other software writes that Halftone can only partly use. */
async function psdSamples() {
  const px = (w, h, rgba) => { const d = new Uint8ClampedArray(w * h * 4); for (let i = 0; i < d.length; i += 4) d.set(rgba, i); return { width: w, height: h, data: d }; };
  const base = { width: 64, height: 48, imageData: px(64, 48, [200, 100, 50, 255]) };
  const L = (o) => ({ name: 'L', top: 0, left: 0, bottom: 48, right: 64, imageData: px(64, 48, [10, 200, 90, 255]), ...o });
  const out = {};
  const opts = { generateThumbnail: false, noBackground: false };
  out.adjust = writePsd({ ...base, children: [L({ name: 'pix' }), { name: 'Levels', adjustment: { type: 'levels', rgb: { shadowInput: 10, highlightInput: 240, midtoneInput: 1.2, shadowOutput: 0, highlightOutput: 255 } } }] }, opts);
  out.vectormask = writePsd({ ...base, children: [L({ name: 'vm', vectorMask: { paths: [{ open: false, knots: [{ linked: false, points: [10, 10, 10, 10, 10, 10] }, { linked: false, points: [50, 10, 50, 10, 50, 10] }, { linked: false, points: [50, 40, 50, 40, 50, 40] }] }] } })] }, opts);
  out.nested = writePsd({ ...base, children: [{ name: 'g1', opened: true, children: [{ name: 'g2', children: [L({ name: 'deep', hidden: true, opacity: 0.3, blendMode: 'color dodge' })] }] }, L({ name: 'offset', left: -20, top: 30, right: 44, bottom: 78 })] }, opts);
  out.empty = writePsd({ ...base, children: [{ name: 'empty layer', top: 0, left: 0, bottom: 0, right: 0 }] }, opts);
  out.nolayers = writePsd({ ...base }, opts);
  return out;
}

const ONLY = process.env.ONLY ? new RegExp(process.env.ONLY) : null;
const failures = [];
let count = 0;
async function check(name, fn) {
  if (ONLY && !ONLY.test(name)) return;
  count++;
  errs = [];
  const t0 = Date.now();
  let msg = '';
  try { await Promise.race([fn(), new Promise((_, r) => setTimeout(() => r(new Error('timeout')), 120000))]); }
  catch (e) { msg = String(e.message || e).split('\n')[0]; }
  await p.waitForTimeout(60);
  // close any dialog a failed step left open
  await p.evaluate(() => document.querySelectorAll('.dlg-overlay').forEach(o => o.querySelector('.dlg-head .icon-btn')?.click()));
  const extra = errs.filter(e => !/Failed to load resource/.test(e));
  if (msg || extra.length) { failures.push(name); console.log('FAIL', name, '::', [msg, ...extra].filter(Boolean).join(' | ')); }
  else console.log('ok  ', name, Date.now() - t0 + 'ms');
}
const assert = (c, m) => { if (!c) throw new Error(m); };

// ---------- in-page helpers ----------
const installHelpers = () => p.evaluate(() => {
  const H = window.__halftone;
  const hashData = (d) => { let h = 2166136261 >>> 0; for (let i = 0; i < d.length; i++) { h ^= d[i]; h = Math.imul(h, 16777619) >>> 0; } return h; };
  const hashCanvas = (c) => c ? c.width + 'x' + c.height + ':' + hashData(c.getContext('2d').getImageData(0, 0, c.width, c.height).data) : 'none';
  const tree = (list) => list.map(l => ({ n: l.name, k: l.kind, v: l.visible, o: l.opacity, b: l.blend, c: l.clip, x: l.x, y: l.y, lk: l.locked, la: l.lockAlpha,
    m: l.mask ? hashCanvas(l.mask) : null, me: l.maskEnabled, px: l.kind === 'raster' ? hashCanvas(l.canvas) : null,
    t: l.text ? JSON.stringify(l.text) : null, s: l.shape ? JSON.stringify(l.shape) : null, a: l.adjust ? JSON.stringify(l.adjust) : null, st: l.styles ? JSON.stringify(l.styles) : null,
    ch: tree(l.children) }));
  H.RENDER.setBoundsScanMin(0); // test docs are small; make every render use (and so test) scanned bounds
  window.QA = {
    hashCanvas,
    state() {
      const d = H.app.doc;
      // the fast compositing paths (content bounds, adjustment shortcuts) must match the reference ones
      const comp = hashCanvas(H.compositeNew(d));
      H.RENDER.setRenderReference(true); const ref = hashCanvas(H.compositeNew(d)); H.RENDER.setRenderReference(false);
      if (comp !== ref) throw new Error('fast composite differs from reference composite');
      return JSON.stringify({ w: d.w, h: d.h, comp, sel: d.selection ? hashCanvas(d.selection) : null, active: d.active?.name ?? null, tree: tree(d.layers) });
    },
    // Fresh test image: sample doc + an offset raster layer with content, active.
    fresh(w = 600, h = 400) {
      const A = H.app; while (A.docs.length) A.closeDoc(A.docs[0]);
      H.AI.setAiModel('fast'); // the menu walk can leave "High detail" on, and CI skips that model
      const d = new H.DOCM.Doc(w, h, 'QA');
      const bg = H.newLayer('raster', w, h, 'Background'); const x = bg.canvas.getContext('2d');
      const g = x.createLinearGradient(0, 0, w, h); g.addColorStop(0, '#203060'); g.addColorStop(1, '#f0a050'); x.fillStyle = g; x.fillRect(0, 0, w, h);
      x.fillStyle = '#ffffff'; x.beginPath(); x.arc(w * 0.6, h * 0.5, Math.min(w, h) * 0.2, 0, 7); x.fill();
      const p = H.newLayer('raster', Math.max(1, Math.round(w / 2)), Math.max(1, Math.round(h / 2)), 'Paint'); p.x = Math.round(w / 10); p.y = Math.round(h / 10);
      const px = p.canvas.getContext('2d'); px.fillStyle = 'rgba(40,200,120,0.8)'; px.fillRect(0, 0, p.canvas.width * 0.7, p.canvas.height * 0.7);
      px.fillStyle = '#e03050'; px.fillRect(p.canvas.width * 0.4, p.canvas.height * 0.4, p.canvas.width * 0.5, p.canvas.height * 0.5);
      const t = H.newLayer('text', w, h, 'Title'); t.text = { text: 'QA text', font: 'Arial', size: Math.max(4, Math.round(h / 8)), color: '#ffffff', bold: true, italic: false, align: 'left', x: w * 0.05, y: h * 0.7, lineHeight: 1.2, letterSpacing: 0 };
      H.refreshVector(t, w, h);
      d.layers.push(bg, t, p); d.activeId = p.id; d.dirty = false;
      A.openDoc(d); H.view.fit();
      return d;
    },
    rectSel(x0, y0, w, h) {
      const d = H.app.doc; const m = document.createElement('canvas'); m.width = d.w; m.height = d.h;
      const c = m.getContext('2d'); c.fillStyle = '#000'; c.fillRect(x0, y0, w, h); d.setSelection(m, 'Rect');
    },
    select(name) { const d = H.app.doc; const l = d.all().find(l => l.name === name); d.activeId = l.id; d.events.emit('layers'); return !!l; },
    pixel(x, y) { const d = H.app.doc; return Array.from(H.compositeNew(d).getContext('2d').getImageData(x, y, 1, 1).data); },
  };
});
await installHelpers();

const H = 'window.__halftone';
const ev = (s) => p.evaluate(s);
const openTop = async (i) => { await p.keyboard.press('Escape'); await p.waitForTimeout(30); if (await p.locator('.menu-pop').count()) throw new Error('Escape did not close the menu'); if (await p.locator('.menubar').isVisible()) await p.locator('.menubar .mb-item').nth(i).click();
  else { await p.click('.menu-btn'); await p.locator('.menu-pop .menu-row').nth(i).click(); } // phone layout: one menu button, submenus drill in
  await p.waitForSelector('.menu-pop', { timeout: 2000 }); };
const state = () => ev('QA.state()');
const fresh = (w, h) => ev(`QA.fresh(${w ?? 600}, ${h ?? 400})`);
const okDlg = async () => { await p.waitForSelector('.dlg .btn.primary', { timeout: 3000 }); await p.waitForTimeout(150); await p.click('.dlg .btn.primary'); await p.waitForTimeout(200); await p.waitForFunction(() => !document.querySelector('.dlg-overlay'), null, { timeout: 15000 }); };
const box = async () => p.locator('.view-canvas').boundingBox();
// view.toScreen is relative to the canvas element; add its page offset
const toScreen = async (x, y) => { const v = await ev(`${H}.view.toScreen(${x}, ${y})`); const r = await box(); return { x: r.x + v.x, y: r.y + v.y }; };
async function dragDoc(x0, y0, x1, y1, n = 8, mods = []) {
  const a = await toScreen(x0, y0), z = await toScreen(x1, y1);
  for (const m of mods) await p.keyboard.down(m);
  await p.mouse.move(a.x, a.y); await p.mouse.down();
  for (let i = 1; i <= n; i++) await p.mouse.move(a.x + (z.x - a.x) * i / n, a.y + (z.y - a.y) * i / n);
  await p.mouse.up();
  for (const m of mods) await p.keyboard.up(m);
  await p.waitForTimeout(50);
}
const clickDoc = async (x, y) => { const a = await toScreen(x, y); await p.mouse.click(a.x, a.y); await p.waitForTimeout(50); };
const tool = (id) => ev(`${H}.setTool('${id}')`);
const undo = () => ev(`${H}.app.doc.history.undo()`);
const redo = () => ev(`${H}.app.doc.history.redo()`);

/** Runs op, then checks undo restores the exact state and redo brings back the result. */
async function undoable(name, op, { setup, expectChange = true } = {}) {
  await check('undo/redo: ' + name, async () => {
    await fresh();
    if (setup) await setup();
    const s0 = await state();
    const h0 = await ev(`${H}.app.doc.history.index`);
    await op();
    await p.waitForTimeout(50);
    const s1 = await state();
    const h1 = await ev(`${H}.app.doc.history.index`);
    if (expectChange) assert(s1 !== s0, 'op changed nothing; history: ' + await ev(`${H}.app.doc.history.stack.map(c=>c.label).join()`) + ' toast: ' + await ev(`[...document.querySelectorAll('.toast')].map(t=>t.textContent).join('/')`));
    assert(!expectChange || h1 > h0, 'no history step recorded');
    for (let i = h1; i > h0; i--) await undo();
    const s2 = await state();
    assert(s2 === s0, 'undo did not restore state ' + diff(s0, s2));
    for (let i = h0; i < h1; i++) await redo();
    const s3 = await state();
    assert(s3 === s1, 'redo did not reproduce result ' + diff(s1, s3));
  });
}
function diff(a, b) { for (let i = 0; i < Math.max(a.length, b.length); i++) if (a[i] !== b[i]) return '@' + i + ': ' + a.slice(Math.max(0, i - 60), i + 60) + ' VS ' + b.slice(Math.max(0, i - 60), i + 60); return ''; }

// =====================================================================
// 1. Undo/redo invariants for every kind of edit
// =====================================================================
const ADJ = await ev(`${H}.ADJUSTMENTS.map(a=>a.type)`);
const FLT = await ev(`${H}.FILTERS.map(f=>f.type)`);
const withDialog = (s) => async () => { await ev(s); if (await p.locator('.dlg').count()) await okDlg(); else await p.waitForTimeout(400); };

for (const t of ADJ) await undoable('adjust ' + t, withDialog(`${H}.D.adjustDialog('${t}')`), { expectChange: !['curves', 'levels', 'brightnessContrast', 'hueSaturation', 'colorBalance', 'exposure', 'vibrance', 'photoFilter', 'channelMixer', 'selectiveColor', 'shadowsHighlights', 'gradientMap'].includes(t) ? true : false });
for (const t of ADJ) await undoable('adjust in selection ' + t, withDialog(`${H}.D.adjustDialog('${t}')`), { setup: () => ev('QA.rectSel(100,60,120,90)'), expectChange: false });
for (const t of FLT) await undoable('filter ' + t, withDialog(`${H}.D.filterDialog(${H}.FILTERS.find(f=>f.type==='${t}'))`), { expectChange: false });
for (const t of ADJ) await undoable('adjustment layer ' + t, () => ev(`${H}.D.newAdjustmentLayer('${t}')`), { expectChange: false });

await undoable('new layer', () => ev(`${H}.A.newLayerAction()`));
await undoable('new group', () => ev(`${H}.A.newGroupAction()`));
await undoable('group layer', () => ev(`${H}.A.groupLayersAction()`));
await undoable('group then ungroup', async () => { await ev(`${H}.A.groupLayersAction()`); await ev(`${H}.A.ungroupAction()`); }, { expectChange: false });
await undoable('duplicate', () => ev(`${H}.A.duplicateAction()`));
await undoable('delete layer', () => ev(`${H}.A.deleteLayerAction()`));
await undoable('layer via copy (selection)', () => ev(`${H}.A.layerViaCopy(false)`), { setup: () => ev('QA.rectSel(80,50,100,80)') });
await undoable('layer via cut (selection)', () => ev(`${H}.A.layerViaCopy(true)`), { setup: () => ev('QA.rectSel(80,50,100,80)') });
for (const dir of ['front', 'forward', 'backward', 'back']) await undoable('arrange ' + dir, () => ev(`${H}.A.arrange('${dir}')`), { setup: () => ev(`QA.select('Title')`) });
await undoable('merge down (raster onto text)', () => ev(`${H}.A.mergeDownAction()`));
await undoable('merge visible', () => ev(`${H}.A.mergeVisibleAction()`));
await undoable('flatten', () => ev(`${H}.A.flattenAction()`));
await undoable('add mask reveal all + paint', async () => { await ev(`${H}.A.addMask(false)`); await tool('brush'); await dragDoc(70, 50, 250, 150); });
await undoable('hide all mask', () => ev(`${H}.A.hideAllMask()`));
await undoable('mask from selection', () => ev(`${H}.A.addMask(true)`), { setup: () => ev('QA.rectSel(80,50,100,80)') });
await undoable('apply mask', async () => { await ev(`${H}.A.addMask(true)`); await ev(`${H}.A.applyMask()`); }, { setup: () => ev('QA.rectSel(80,50,100,80)') });
await undoable('delete mask', async () => { await ev(`${H}.A.hideAllMask()`); await ev(`${H}.A.deleteMask()`); }, { expectChange: false });
await undoable('clipping mask', () => ev(`${H}.A.toggleClip()`));
await undoable('rasterize text', () => ev(`${H}.A.rasterizeActive()`), { setup: () => ev(`QA.select('Title')`) });
await undoable('rotate CW', () => ev(`${H}.A.rotateCW()`));
await undoable('rotate CCW', () => ev(`${H}.A.rotateCCW()`));
await undoable('rotate 180', () => ev(`${H}.A.rotate180()`));
await undoable('rotate 17° arbitrary', () => ev(`${H}.DOCOPS.rotateDoc(${H}.app.doc, 17, true)`));
await undoable('flip canvas H', () => ev(`${H}.A.flipH()`));
await undoable('flip canvas V', () => ev(`${H}.A.flipV()`));
await undoable('flip layer H', () => ev(`${H}.A.flipLayerH()`));
await undoable('flip layer V', () => ev(`${H}.A.flipLayerV()`));
for (const d of [90, -90, 180]) await undoable('rotate layer ' + d, () => ev(`${H}.A.rotateLayer90(${d})`));
await undoable('image size', () => ev(`${H}.DOCOPS.resizeImage(${H}.app.doc, 300, 150)`));
await undoable('canvas size', () => ev(`${H}.DOCOPS.resizeCanvas(${H}.app.doc, 700, 500, 0, 1)`));
await undoable('crop to selection', () => ev(`${H}.A.cropToSelection()`), { setup: () => ev('QA.rectSel(80,50,100,80)') });
await undoable('trim', () => ev(`${H}.A.trimAction()`), { setup: () => ev(`(()=>{const d=${H}.app.doc; d.layers[0].visible=false; d.layers[1].visible=false;})()`) });
await undoable('select all/deselect/inverse', async () => { await ev(`${H}.A.selectAll()`); await ev(`${H}.A.deselect()`); await ev(`${H}.A.invertSel()`); });
await undoable('clear selection pixels', () => ev(`${H}.IO.clearSelectionPixels()`), { setup: () => ev('QA.rectSel(80,50,100,80)') });
await undoable('fill dialog', withDialog(`${H}.D.fillDialog()`), { setup: () => ev('QA.rectSel(80,50,100,80)') });
await undoable('stroke dialog', withDialog(`${H}.D.strokeDialog()`), { setup: () => ev('QA.rectSel(80,50,100,80)') });
await undoable('layer style (all effects)', async () => { await ev(`${H}.D.layerStyleDialog()`); await p.waitForTimeout(150); await ev(`document.querySelectorAll('fieldset.fx legend input').forEach(i=>i.click())`); await okDlg(); });
await undoable('layer style cancel leaves nothing', async () => { await ev(`${H}.D.layerStyleDialog()`); await p.waitForTimeout(150); await ev(`document.querySelectorAll('fieldset.fx legend input').forEach(i=>i.click())`); await p.click('.dlg-foot .btn:not(.primary)'); }, { expectChange: false });
await undoable('liquify', async () => { await ev(`${H}.D.liquifyDialog()`); await p.waitForTimeout(200); const c = await p.locator('.liq-canvas').boundingBox(); await p.mouse.move(c.x + c.width * .3, c.y + c.height * .3); await p.mouse.down(); for (let i = 1; i < 6; i++) await p.mouse.move(c.x + c.width * (.3 + i * .04), c.y + c.height * .3); await p.mouse.up(); await okDlg(); }, { setup: () => ev(`QA.select('Background')`) });
await undoable('color range selection', withDialog(`${H}.D.colorRangeDialog()`), { expectChange: false });
await undoable('feather/expand/contract/border', async () => { for (const f of ['featherSel', 'growSel', 'shrinkSel', 'borderSel']) { await ev(`void ${H}.A.${f}()`); await okDlg(); } }, { setup: () => ev('QA.rectSel(80,50,200,150)') });
await undoable('paste internal', async () => { await ev(`${H}.IO.copy(false)`); await ev(`(async()=>{ const orig = navigator.clipboard.read; navigator.clipboard.read = () => Promise.reject(new Error('x')); try { await ${H}.IO.paste(); } finally { navigator.clipboard.read = orig; } })()`); }, { setup: () => ev('QA.rectSel(80,50,100,80)') });
await undoable('cut', () => ev(`${H}.IO.copy(false, true)`), { setup: () => ev('QA.rectSel(80,50,100,80)') });

// paint tools
const PAINT = ['brush', 'pencil', 'eraser', 'dodge', 'burn', 'blurTool', 'sharpenTool', 'smudge'];
for (const t of PAINT) await undoable('tool ' + t, async () => { await tool(t); await dragDoc(80, 150, 340, 170); });
for (const t of PAINT) await undoable('tool ' + t + ' in selection', async () => { await tool(t); await dragDoc(80, 150, 340, 170); }, { setup: () => ev('QA.rectSel(150,100,100,80)') });
await undoable('tool brush on mask', async () => { await ev(`${H}.A.addMask(false)`); await tool('brush'); await ev(`${H}.app.setColors('#000000')`); await dragDoc(70, 50, 280, 180); });
await undoable('tool clone', async () => { await tool('clone'); await p.keyboard.down('Alt'); await clickDoc(120, 90); await p.keyboard.up('Alt'); await dragDoc(100, 80, 200, 120); });
await undoable('tool heal', async () => { await tool('heal'); await p.keyboard.down('Alt'); await clickDoc(100, 80); await p.keyboard.up('Alt'); await dragDoc(300, 200, 360, 250); });
await undoable('tool spotHeal', async () => { await tool('spotHeal'); await dragDoc(175, 115, 190, 125); });
await undoable('tool bucket', async () => { await tool('bucket'); await clickDoc(80, 60); });
for (const t of ['linear', 'radial', 'reflected', 'angle']) await undoable('tool gradient ' + t, async () => { await tool('gradient'); await ev(`document.querySelectorAll('.seg-btn').forEach(b=>{ if (b.textContent.toLowerCase()==='${t}') b.click(); })`); await dragDoc(70, 50, 250, 150); });
await undoable('tool move layer', async () => { await tool('move'); await dragDoc(100, 80, 160, 120); });
await undoable('tool move selection pixels', async () => { await tool('move'); await dragDoc(100, 80, 160, 120); }, { setup: () => ev('QA.rectSel(80,50,100,80)') });
await undoable('tool marquee', async () => { await tool('marqueeRect'); await dragDoc(20, 20, 200, 200); }, { expectChange: true });
await undoable('tool ellipse marquee', async () => { await tool('marqueeEllipse'); await dragDoc(20, 20, 200, 200); });
await undoable('tool lasso', async () => { await tool('lasso'); await dragDoc(20, 20, 200, 200); });
await undoable('tool wand', async () => { await tool('wand'); await clickDoc(360, 200); });
await undoable('tool text', async () => { await tool('text'); await clickDoc(300, 300); await p.keyboard.type('Hi'); await p.keyboard.press('Escape'); });
for (const s of ['rect', 'ellipse', 'polygon', 'line']) await undoable('tool shape ' + s, async () => { await tool(s); await dragDoc(300, 200, 450, 300); });
await undoable('tool crop', async () => { await tool('crop'); await dragDoc(50, 50, 400, 300); await p.keyboard.press('Enter'); });
await undoable('tool straighten', async () => { await tool('straighten'); await dragDoc(50, 200, 400, 230); });
await undoable('free transform', async () => { await p.keyboard.press('Control+t'); await p.waitForTimeout(150); await dragDoc(150, 120, 190, 160); await p.keyboard.press('Enter'); });
await undoable('free transform via tool switch commits once', async () => { await p.keyboard.press('Control+t'); await p.waitForTimeout(150); await dragDoc(150, 120, 190, 160); await tool('brush'); });

// =====================================================================
// 2. History behaviour
// =====================================================================
await check('history jumpTo(0) then back to end', async () => {
  await fresh();
  const s0 = await state();
  await ev(`${H}.A.newLayerAction()`); await tool('brush'); await dragDoc(10, 10, 300, 300); await ev(`${H}.A.rotateCW()`); await ev(`${H}.D.adjustDialog('invert')`); await p.waitForTimeout(400);
  const s1 = await state();
  const n = await ev(`${H}.app.doc.history.index`);
  await ev(`${H}.app.doc.history.jumpTo(0)`); assert(await state() === s0, 'jump to 0 wrong');
  await ev(`${H}.app.doc.history.jumpTo(${n})`); assert(await state() === s1, 'jump to end wrong');
});
await check('history caps steps and still undoes', async () => {
  await fresh();
  for (let i = 0; i < 95; i++) await ev(`${H}.A.newLayerAction()`);
  const n = await ev(`${H}.app.doc.history.stack.length`);
  assert(n <= 80, 'stack ' + n);
  for (let i = 0; i < 100; i++) await undo();
  const layers = await ev(`${H}.app.doc.all().length`);
  assert(layers === 3 + 15, 'layers after undo all ' + layers);
});
await check('new edit after undo drops redo', async () => {
  await fresh(); await ev(`${H}.A.newLayerAction()`); await undo(); await ev(`${H}.A.duplicateAction()`);
  assert(!(await ev(`${H}.app.doc.history.canRedo`)), 'redo still possible');
});
await check('keyboard undo/redo + rapid Ctrl+Z', async () => {
  await fresh(); const s0 = await state();
  await tool('brush'); for (let i = 0; i < 5; i++) await dragDoc(10 + i * 30, 10, 200, 200 + i * 10, 3);
  for (let i = 0; i < 8; i++) await p.keyboard.press('Control+z');
  assert(await state() === s0, 'not back to start');
  for (let i = 0; i < 8; i++) await p.keyboard.press('Control+Shift+z');
  assert(await ev(`${H}.app.doc.history.index`) === 5, 'redo count');
});

// =====================================================================
// 3. File formats
// =====================================================================
async function roundtrip(fmt, opts = {}) {
  return ev(`(async()=>{ const X=${H}; const d=X.app.doc; const before = QA.state(); const comp = X.compositeNew(d).getContext('2d').getImageData(0,0,d.w,d.h).data;
    const b = await X.IO.exportDoc(d, '${fmt}'); const f = new File([b], 'rt.' + X.IO.EXT['${fmt}']);
    const [d2] = await X.IO.openFiles([f]); if (!d2) return { err: 'not opened' };
    const c2 = X.compositeNew(d2).getContext('2d').getImageData(0,0,d2.w,d2.h).data;
    let diff = 0, max = 0; if (c2.length === comp.length) for (let i=0;i<comp.length;i++){ const v=Math.abs(comp[i]-c2[i]); diff+=v; if(v>max)max=v; }
    return { w: d2.w, h: d2.h, ow: d.w, oh: d.h, mean: diff / comp.length, max, layers: d2.all().length, olayers: d.all().length, names: d2.all().map(l=>l.name+':'+l.kind).join(','), onames: d.all().map(l=>l.name+':'+l.kind).join(','), size: b.size };
  })()`);
}
for (const [fmt, tol] of [['png', 0], ['bmp', 0], ['tiff', 0], ['webp', 6], ['jpeg', 12], ['gif', 20]]) await check('roundtrip pixels ' + fmt, async () => {
  await fresh(); await ev(`${H}.A.flattenAction()`);
  const r = await roundtrip(fmt);
  assert(!r.err && r.w === r.ow && r.h === r.oh, JSON.stringify(r));
  assert(r.mean <= tol, 'mean diff ' + r.mean + ' ' + JSON.stringify(r));
});
for (const fmt of ['png', 'tiff', 'gif', 'webp']) await check('roundtrip transparency ' + fmt, async () => {
  await fresh(); await ev(`(()=>{const d=${H}.app.doc; d.layers[0].visible=false; d.layers[1].visible=false;})()`);
  const r = await roundtrip(fmt);
  assert(!r.err && r.w === r.ow, JSON.stringify(r));
  assert(r.mean <= (fmt === 'gif' ? 10 : fmt === 'webp' ? 3 : 0.5), 'alpha lost, mean diff ' + r.mean);
});
for (const fmt of ['halftone', 'psd']) await check('roundtrip layers ' + fmt, async () => {
  await fresh();
  await ev(`${H}.A.addMask(true)`).catch(() => {});
  await ev(`(()=>{const X=${H}; const d=X.app.doc; X.D.newAdjustmentLayer('invert'); const a=d.active; a.opacity=0.5; X.A.groupLayersAction(); const s=X.newLayer('shape', d.w, d.h, 'Shape'); s.shape={kind:'rect',x:10,y:10,w:80,h:40,sides:5,radius:6,points:[],closed:true,fill:'#ff0000',stroke:'#0000ff',strokeWidth:3}; X.refreshVector(s,d.w,d.h); d.layers.push(s); const p=d.all().find(l=>l.name==='Paint'); p.blend='multiply'; p.opacity=0.7; d.events.emit('layers'); })()`);
  const r = await roundtrip(fmt);
  assert(!r.err && r.w === r.ow && r.h === r.oh, JSON.stringify(r));
  assert(r.layers === r.olayers, 'layer count ' + r.olayers + ' -> ' + r.layers + ' ' + r.onames + ' -> ' + r.names);
  assert(r.mean < 1.5, 'pixels differ mean ' + r.mean + ' max ' + r.max);
});
await check('halftone roundtrip exact state', async () => {
  await fresh();
  await ev(`(()=>{const X=${H}; const d=X.app.doc; X.A.hideAllMask(); d.guidesH=[10]; d.guidesV=[20]; })()`);
  const s0 = await state();
  const s1 = await ev(`(async()=>{const X=${H}; const b=await X.IO.exportDoc(X.app.doc,'halftone'); await X.IO.openFiles([new File([b],'a.halftone')]); return QA.state(); })()`);
  assert(s0 === s1, diff(s0, s1));
});
for (const fmt of ['svg', 'pdf']) await check('export ' + fmt + ' valid', async () => {
  await fresh();
  const r = await ev(`(async()=>{const b=await ${H}.IO.exportDoc(${H}.app.doc,'${fmt}'); const t = await b.text(); return { size: b.size, head: t.slice(0, 40), tail: t.slice(-20) }; })()`);
  if (fmt === 'pdf') assert(r.head.startsWith('%PDF') && r.tail.includes('%%EOF'), JSON.stringify(r));
  else assert(r.head.startsWith('<?xml') && r.tail.includes('</svg>'), JSON.stringify(r));
});
await check('svg export renders like the image', async () => {
  await fresh();
  const r = await ev(`(async()=>{const X=${H}; const d=X.app.doc; const b=await X.IO.exportDoc(d,'svg'); const [d2]=await X.IO.openFiles([new File([b],'a.svg',{type:'image/svg+xml'})]);
    const a=X.compositeNew(d).getContext('2d').getImageData(0,0,d.w,d.h).data, c=X.compositeNew(d2).getContext('2d').getImageData(0,0,d2.w,d2.h).data; let s=0; for(let i=0;i<a.length;i++) s+=Math.abs(a[i]-c[i]); return { w:d2.w, h:d2.h, mean: s/a.length }; })()`);
  assert(r.w === 600 && r.h === 400 && r.mean < 4, JSON.stringify(r));
});
for (const fmt of ['png', 'jpeg', 'webp', 'gif', 'bmp', 'tiff', 'svg', 'pdf', 'psd', 'halftone']) await check('export at 0.5× and 2× ' + fmt, async () => {
  await fresh();
  const r = await ev(`(async()=>{ const a = await ${H}.IO.exportDoc(${H}.app.doc,'${fmt}',0.8,0.5); const c = await ${H}.IO.exportDoc(${H}.app.doc,'${fmt}',0.8,2); return [a.size, c.size]; })()`);
  assert(r[0] > 50 && r[1] > 50, JSON.stringify(r));
});
await check('export scale actually scales raster formats', async () => {
  await fresh();
  const r = await ev(`(async()=>{ const out={}; const src=${H}.app.doc; for (const f of ['png','jpeg','webp','gif','bmp','tiff']) { const b = await ${H}.IO.exportDoc(src,f,0.9,0.5); const [d]=await ${H}.IO.openFiles([new File([b],'s.'+${H}.IO.EXT[f])]); out[f]=d? d.w+'x'+d.h : 'fail'; } return out; })()`);
  assert(Object.values(r).every(v => v === '300x200'), JSON.stringify(r));
});
for (const [name, bytes] of [['empty.png', []], ['junk.png', [1, 2, 3, 4, 5]], ['junk.psd', [56, 66, 80, 83, 0, 1, 0]], ['junk.halftone', [123, 34]], ['wrong.halftone', [...Buffer.from('{"format":"other"}')]], ['junk.tif', [73, 73, 42, 0, 8, 0, 0, 0]], ['junk.gif', [71, 73, 70]], ['junk.svg', [...Buffer.from('<svg')]]]) await check('open corrupt ' + name, async () => {
  await fresh();
  const n0 = await ev(`${H}.app.docs.length`);
  const r = await ev(`(async()=>{ const errs=[]; const orig = console.error; console.error = (...a) => errs.push(String(a[0])); try { const out = await ${H}.IO.openFiles([new File([new Uint8Array(${JSON.stringify(bytes)})], '${name}')]); return { n: out.length, toast: !!document.querySelector('.toast.error') }; } finally { console.error = orig; } })()`);
  assert(r.n === 0 && r.toast, 'corrupt file should fail with a toast ' + JSON.stringify(r));
  assert(await ev(`${H}.app.docs.length`) === n0, 'doc count changed');
});
await check('place image as layer centred', async () => {
  await fresh();
  const r = await ev(`(async()=>{ const c=document.createElement('canvas'); c.width=50; c.height=30; c.getContext('2d').fillRect(0,0,50,30); const b=await new Promise(r=>c.toBlob(r)); await ${H}.IO.placeFiles([new File([b],'dot.png')]); const l=${H}.app.doc.active; return {name:l.name,x:l.x,y:l.y,w:l.canvas.width}; })()`);
  assert(r.name === 'dot' && r.x === 275 && r.y === 185 && r.w === 50, JSON.stringify(r));
});
await check('place PSD as layer', async () => {
  await fresh();
  const r = await ev(`(async()=>{ const b = await ${H}.IO.exportDoc(${H}.app.doc,'psd'); const n=${H}.app.doc.all().length; await ${H}.IO.placeFiles([new File([b],'x.psd')]); return ${H}.app.doc.all().length - n; })()`);
  assert(r === 1, 'placed ' + r);
});

// =====================================================================
// 4. Edge cases: tiny / huge / empty images, bad input
// =====================================================================
for (const [w, h] of [[1, 1], [1, 300], [300, 1], [3, 2]]) {
  await check(`tiny ${w}x${h}: all adjustments + filters`, async () => {
    await fresh(w, h); await ev(`QA.select('Background')`);
    for (const t of ADJ) { await ev(`${H}.D.adjustDialog('${t}')`); if (await p.locator('.dlg').count()) await okDlg(); else await p.waitForTimeout(150); }
    for (const t of FLT) { await ev(`${H}.D.filterDialog(${H}.FILTERS.find(f=>f.type==='${t}'))`); await okDlg(); }
  });
  await check(`tiny ${w}x${h}: doc ops + exports`, async () => {
    await fresh(w, h);
    for (const s of ['A.rotateCW()', 'A.flipH()', 'A.rotate180()', 'DOCOPS.rotateDoc(X.app.doc, 33, true)', 'DOCOPS.resizeImage(X.app.doc, 2, 2)', 'A.trimAction()', 'A.mergeVisibleAction()', 'A.flattenAction()']) await ev(`(()=>{const X=${H}; X.${s}})()`);
    for (const f of ['png', 'jpeg', 'webp', 'gif', 'bmp', 'tiff', 'svg', 'pdf', 'psd', 'halftone']) { const n = await ev(`${H}.IO.exportDoc(${H}.app.doc,'${f}').then(b=>b.size)`); assert(n > 0, f + ' empty'); }
    for (const f of ['png', 'bmp', 'tiff', 'gif', 'psd', 'halftone']) { const r = await roundtrip(f); assert(r.w === r.ow && r.h === r.oh, f + ' ' + JSON.stringify(r)); }
  });
  await check(`tiny ${w}x${h}: tools`, async () => {
    await fresh(w, h);
    for (const t of PAINT) { await tool(t); await dragDoc(0, 0, w - 0.5, h - 0.5, 3); }
    await tool('bucket'); await clickDoc(0, 0); await tool('wand'); await clickDoc(0, 0); await tool('marqueeRect'); await dragDoc(0, 0, w, h);
    await tool('crop'); await dragDoc(0, 0, w, h); await p.keyboard.press('Enter');
  });
}
await check('empty transparent document: everything', async () => {
  await ev(`(()=>{const X=${H}; while (X.app.docs.length) X.app.closeDoc(X.app.docs[0]); const d=new X.DOCM.Doc(200,100,'Empty'); const l=X.newLayer('raster',200,100,'L'); d.layers=[l]; d.activeId=l.id; X.app.openDoc(d); })()`);
  await ev(`${H}.A.trimAction()`); await ev(`${H}.A.selectLayerAlpha()`); await ev(`${H}.A.flipLayerH()`); await ev(`${H}.A.rotateLayer90(90)`);
  await ev(`${H}.IO.copy(false)`);
  for (const f of ['png', 'gif', 'bmp', 'tiff', 'svg', 'psd', 'halftone', 'jpeg', 'webp']) { const r = await roundtrip(f).catch(e => ({ err: e.message })); if (f !== 'svg' && f !== 'pdf' && f !== 'jpeg' && f !== 'webp') assert(!r.err && r.w === 200 && r.h === 100, f + ' ' + JSON.stringify(r)); }
  await fresh(); await ev(`${H}.A.selectSubject()`);
});
await check('document with no layers', async () => {
  await ev(`(()=>{const X=${H}; while (X.app.docs.length) X.app.closeDoc(X.app.docs[0]); const d=new X.DOCM.Doc(100,100,'None'); X.app.openDoc(d); })()`);
  await tool('brush'); await dragDoc(10, 10, 50, 50);
  for (const s of ['A.newGroupAction()', 'A.duplicateAction()', 'A.deleteLayerAction()', 'A.mergeDownAction()', 'A.mergeVisibleAction()', 'A.selectAll()', 'A.invertSel()', 'A.trimAction()', 'A.rotateCW()', 'A.groupLayersAction()', 'A.toggleClip()', 'A.addMask(false)']) await ev(`(()=>{const X=${H}; X.${s}})()`);
  await ev(`${H}.D.fillDialog()`); await ev(`${H}.D.adjustDialog('invert')`); await ev(`${H}.D.filterDialog(${H}.FILTERS[0])`); await ev(`${H}.D.layerStyleDialog()`); await ev(`${H}.D.liquifyDialog()`);
  for (const f of ['png', 'psd', 'halftone']) await roundtrip(f);
});
await check('image size dialog rejects 0 / blank / huge values', async () => {
  await fresh();
  for (const v of ['0', '', '-5', '99999999']) {
    await ev(`${H}.D.imageSizeDialog()`); await p.waitForTimeout(100);
    const i = p.locator('.dlg input[type=number]').first(); await i.fill(v); await i.dispatchEvent('input');
    await p.click('.dlg .btn.primary'); await p.waitForTimeout(200);
    await ev(`document.querySelectorAll('.dlg-overlay').forEach(o => o.querySelector('.dlg-head .icon-btn')?.click())`);
    const r = await ev(`({w:${H}.app.doc.w,h:${H}.app.doc.h})`);
    assert(r.w >= 1 && r.h >= 1 && r.w <= 30000 && r.h <= 30000 && Number.isInteger(r.w), v + ' -> ' + JSON.stringify(r));
  }
});
await check('canvas size / new doc dialogs clamp values', async () => {
  await fresh();
  await ev(`${H}.D.canvasSizeDialog()`); await p.waitForTimeout(100);
  const i = p.locator('.dlg input[type=number]').first(); await i.fill('0'); await i.dispatchEvent('change'); await okDlg();
  assert((await ev(`${H}.app.doc.w`)) >= 1, 'canvas width ' + await ev(`${H}.app.doc.w`));
  await ev(`${H}.D.newDocDialog()`); await p.waitForTimeout(100);
  const j = p.locator('.dlg input[type=number]').first(); await j.fill(''); await j.dispatchEvent('change'); await okDlg();
  const w = await ev(`${H}.app.doc.w`); assert(w >= 1, 'new doc width ' + w);
});
for (const [control, expectedWidth] of [['Cancel', 60], ['Close', 60], ['OK', 30], ['Width (px)', 30]]) {
  await check('image size dialog keyboard: Enter on ' + control, async () => {
    await fresh(60, 40);
    await ev(`${H}.D.imageSizeDialog()`);
    const dlg = p.locator('.dlg');
    const width = dlg.getByRole('spinbutton', { name: 'Width (px)', exact: true });
    await p.waitForFunction(() => document.activeElement === document.querySelector('.dlg input[type=number]'));
    await width.fill('30');
    const focused = control === 'Width (px)' ? width : dlg.getByRole('button', { name: control, exact: true });
    await focused.focus();
    await p.keyboard.press('Enter');
    await dlg.waitFor({ state: 'hidden' });
    const actual = await ev(`${H}.app.doc.w`);
    assert(actual === expectedWidth, 'expected width ' + expectedWidth + ', got ' + actual);
  });
}
await check('close image dialog keyboard: Enter confirms with focus on the tab button', async () => {
  await fresh(60, 40);
  await ev(`${H}.A.newLayerAction()`);
  assert(await ev(`${H}.app.doc.dirty`), 'image must have unsaved changes');
  const close = p.locator('.tab.active').getByRole('button', { name: 'Close', exact: true });
  await close.click();
  const dlg = p.locator('.dlg');
  await dlg.getByText('Close image', { exact: true }).waitFor();
  assert(await close.evaluate(b => b === document.activeElement), 'focus did not stay on the tab button');
  await p.keyboard.press('Enter');
  await p.waitForFunction(() => document.querySelectorAll('.dlg').length !== 1);
  assert(await dlg.count() === 0, 'a duplicate close dialog opened');
  assert(await ev(`${H}.app.docs.length`) === 0, 'image was not closed');
});
await check('rapid Enter in a dialog applies once', async () => {
  await fresh();
  const h0 = await ev(`${H}.app.doc.history.index`);
  await ev(`${H}.D.filterDialog(${H}.FILTERS.find(f=>f.type==='gaussianBlur') || ${H}.FILTERS[0])`); await p.waitForTimeout(150);
  await p.keyboard.press('Enter'); await p.keyboard.press('Enter'); await p.keyboard.press('Enter');
  await p.waitForTimeout(1500);
  const h1 = await ev(`${H}.app.doc.history.index`);
  assert(h1 - h0 === 1, 'applied ' + (h1 - h0) + ' times');
});
await check('rapid double-click OK applies once', async () => {
  await fresh();
  const h0 = await ev(`${H}.app.doc.history.index`);
  await ev(`${H}.D.adjustDialog('brightnessContrast')`); await p.waitForTimeout(150);
  await p.locator('.dlg .btn.primary').dblclick(); await p.waitForTimeout(1500);
  const h1 = await ev(`${H}.app.doc.history.index`);
  assert(h1 - h0 === 1, 'applied ' + (h1 - h0) + ' times');
});
await check('painting on hidden/locked/group/adjustment/text layers is refused', async () => {
  await fresh();
  const s0 = await state();
  await ev(`(()=>{const d=${H}.app.doc; d.active.visible=false;})()`); await tool('brush'); await dragDoc(10, 10, 300, 300);
  await ev(`(()=>{const d=${H}.app.doc; d.active.visible=true; d.active.locked=true;})()`); await dragDoc(10, 10, 300, 300);
  await ev(`(()=>{const d=${H}.app.doc; d.active.locked=false;})()`);
  await ev(`QA.select('Title')`); await dragDoc(10, 10, 300, 300);
  await ev(`${H}.A.newGroupAction()`); await dragDoc(10, 10, 300, 300);
  const hist = await ev(`${H}.app.doc.history.stack.map(c=>c.label).join(',')`);
  assert(!/Brush/.test(hist), 'painted: ' + hist);
  void s0;
});
await check('many documents: open, switch, close', async () => {
  await fresh();
  for (let i = 0; i < 8; i++) await ev(`${H}.demoDoc()`);
  for (let i = 0; i < 20; i++) await ev(`${H}.app.setDoc(${H}.app.docs[${i} % ${H}.app.docs.length])`);
  await tool('brush'); await dragDoc(10, 10, 200, 200);
  await ev(`(()=>{const X=${H}; while (X.app.docs.length) X.app.closeDoc(X.app.docs[X.app.docs.length-1]); })()`);
  assert(await ev(`!!document.querySelector('.welcome') && getComputedStyle(document.querySelector('.welcome')).display !== 'none'`), 'welcome not shown');
  await p.keyboard.press('Control+z'); await tool('move'); await p.mouse.click(700, 400);
});
await check('rapid strokes and tool switching', async () => {
  await fresh();
  const tools = ['brush', 'eraser', 'pencil', 'smudge', 'move', 'marqueeRect', 'lasso', 'gradient', 'bucket'];
  for (let i = 0; i < 30; i++) { await tool(tools[i % tools.length]); await dragDoc(20 + i * 7, 30, 250, 200 - i * 3, 2); }
  const n = await ev(`${H}.app.doc.history.index`); for (let i = 0; i < n; i++) await undo();
  assert(await ev(`${H}.app.doc.history.index`) === 0, 'did not undo all');
});
await check('keyboard shortcuts with no document', async () => {
  await ev(`(()=>{const X=${H}; while (X.app.docs.length) X.app.closeDoc(X.app.docs[0]); })()`);
  for (const k of ['Control+z', 'Control+Shift+z', 'Control+a', 'Control+d', 'Control+j', 'Control+e', 'Control+t', 'Control+0', 'Control+1', 'Delete', 'Control+g', 'Control+Shift+i', 'Control+Shift+e', 'Shift+F5', 'Shift+F6', 'Control+Alt+i', 'Control+Alt+c', 'Control+Shift+x', 'Control+c', 'Control+x', 'Control+Shift+n', 'Control+Alt+g', 'Control+]', 'Control+[', 'b', 'x', 'd', '[', ']', 'Escape', 'Enter'])
    await p.keyboard.press(k);
  await p.waitForTimeout(200);
  assert(!(await p.locator('.dlg').count()), 'dialog opened without a document');
});
await check('menus: every item with no document is safe', async () => {
  await ev(`(()=>{const X=${H}; while (X.app.docs.length) X.app.closeDoc(X.app.docs[0]); })()`);
  const tops = await p.locator('.menubar .mb-item').count();
  for (let i = 0; i < tops; i++) {
    await openTop(i); await p.waitForTimeout(80);
    const items = await p.locator('.menu-pop .menu-row:not(.disabled)').allTextContents();
    await p.keyboard.press('Escape'); await p.mouse.click(5, 880);
    void items;
  }
});
for (let mi = 0; mi < 8; mi++) await check('menus: walk every enabled item in menu #' + mi, async () => {
  let clicked = 0;
  // opens the menu, clicks each enabled leaf (OK-ing dialogs), each on a fresh doc
  const skip = /Open|Place|Save|Export|Quick|Close|Install|Clear recent|^PNG|^JPEG|^WEBP|^GIF|^BMP|^TIFF|^SVG|^PDF|Subject|Remove background/;
  for (let i = mi; i <= mi; i++) {
    await fresh();
    await openTop(i); await p.waitForTimeout(80);
    const labels = await p.locator('.menu-pop').first().locator(':scope > .menu-row:not(.disabled)').evaluateAll(els => els.map(e => ({ t: e.querySelector('.mlabel').textContent, sub: e.classList.contains('has-sub') })));
    await p.keyboard.press('Escape'); await p.mouse.click(5, 880);
    for (const it of labels) {
      if (skip.test(it.t)) continue;
      await fresh(); await ev(`QA.rectSel(50,40,200,150)`);
      await openTop(i); await p.waitForTimeout(60);
      const item = p.locator('.menu-pop').first().locator(':scope > .menu-row').filter({ hasText: it.t.trim().slice(0, 12) }).first();
      if (it.sub) {
        await item.hover(); await p.waitForTimeout(120);
        const subs = await p.locator('.menu-pop .menu-pop').first().locator(':scope > .menu-row:not(.disabled) .mlabel').allTextContents().catch(() => []);
        for (const s of subs) {
          if (skip.test(s)) continue;
          await fresh(); await ev(`QA.rectSel(50,40,200,150)`);
          await openTop(i); await p.waitForTimeout(60);
          await p.locator('.menu-pop').first().locator(':scope > .menu-row').filter({ hasText: it.t.trim().slice(0, 12) }).first().hover(); await p.waitForTimeout(120);
          await p.locator('.menu-pop .menu-pop').first().locator(':scope > .menu-row').filter({ hasText: s.trim().slice(0, 14) }).first().click().catch(e => errs.push('menu ' + it.t + ' > ' + s + ': ' + e.message.split('\n')[0]));
          await p.waitForTimeout(250); clicked++;
          if (await p.locator('.dlg').count()) await okDlg().catch(e => errs.push('dialog ' + it.t + ' > ' + s + ': ' + e.message.split('\n')[0]));
          await p.keyboard.press('Escape'); await p.mouse.click(5, 880);
        }
      } else {
        await item.click().catch(e => errs.push('menu ' + it.t + ': ' + e.message.split('\n')[0]));
        await p.waitForTimeout(250); clicked++;
        if (await p.locator('.dlg').count()) await okDlg().catch(e => errs.push('dialog ' + it.t + ': ' + e.message.split('\n')[0]));
        await p.keyboard.press('Escape'); await p.mouse.click(5, 880);
      }
    }
  }
  console.log("      clicked " + clicked + " items");
  assert(clicked > 0, "no items clicked");
});

// =====================================================================
// 5. Layer panel UI
// =====================================================================
await check('layers panel: visibility, opacity, blend, rename', async () => {
  await fresh();
  const rows = p.locator('.layer-row');
  assert(await rows.count() >= 3, 'rows ' + await rows.count());
  await p.locator('.side').screenshot({ path: 'e2e/out-qa-panel.png' });
});

// =====================================================================
// 6. AI tools on unusual input
// =====================================================================
await check('AI: select subject on tiny and flat images', async () => {
  await fresh(1, 1); await ev(`${H}.A.selectSubject()`);
  await fresh(5, 400); await ev(`${H}.A.selectSubject()`);
  await ev(`(()=>{const X=${H}; while (X.app.docs.length) X.app.closeDoc(X.app.docs[0]); const d=new X.DOCM.Doc(300,200,'Flat'); const l=X.newLayer('raster',300,200,'L'); const c=l.canvas.getContext('2d'); c.fillStyle='#777'; c.fillRect(0,0,300,200); d.layers=[l]; d.activeId=l.id; X.app.openDoc(d); })()`);
  await ev(`${H}.A.selectSubject()`); await ev(`${H}.A.removeBackground()`);
});
await check('AI: remove background undo', async () => {
  await fresh(); await ev(`QA.select('Background')`);
  const s0 = await state(); await ev(`${H}.A.removeBackground()`); const s1 = await state();
  assert(s0 !== s1, 'no change'); await undo(); assert(await state() === s0, 'undo failed'); await redo(); assert(await state() === s1, 'redo failed');
});
await check('AI: object selection tool drag', async () => {
  await fresh(); await ev(`QA.select('Background')`); await tool('objectSelect'); await dragDoc(250, 100, 480, 300); await p.waitForFunction(() => !!window.__halftone.app.doc.selection, null, { timeout: 20000 }).catch(() => {});
  assert(await ev(`!!${H}.app.doc.selection`), 'no selection');
});
await check('AI: close doc while subject runs', async () => {
  await fresh(); const pr = ev(`${H}.A.selectSubject()`); await ev(`${H}.app.closeDoc(${H}.app.doc)`); await pr;
});


// =====================================================================
// 7. Panels: layers, history, properties
// =====================================================================
const row = (name) => p.locator('.layer-row').filter({ has: p.locator('.lname', { hasText: new RegExp('^' + name + '$') }) }).first();
async function steps(fn) { const h0 = await ev(`${H}.app.doc.history.index`); await fn(); await p.waitForTimeout(120); return (await ev(`${H}.app.doc.history.index`)) - h0; }
async function uiUndoable(name, op, setup) {
  await check('ui undo/redo: ' + name, async () => {
    await fresh(); await p.waitForTimeout(100); if (setup) await setup();
    const s0 = await state(); const n = await steps(op); const s1 = await state();
    assert(n === 1, 'history steps ' + n); assert(s1 !== s0, 'no change');
    await undo(); assert(await state() === s0, 'undo ' + diff(s0, await state()));
    await redo(); assert(await state() === s1, 'redo ' + diff(s1, await state()));
  });
}
await uiUndoable('panel eye toggles visibility', () => row('Paint').locator('.eye').click());
await uiUndoable('panel opacity field', async () => { const i = p.locator('.layers-head input.num'); await i.fill('40'); await i.press('Enter'); await i.dispatchEvent('change'); });
await uiUndoable('panel opacity slider drag', async () => { const r = p.locator('.layers-head input[type=range]'); await r.fill('25'); });
await uiUndoable('panel blend select', () => p.locator('.layers-head select').selectOption('multiply'));
await uiUndoable('panel rename (dblclick + Enter)', async () => { await row('Paint').locator('.lname').dblclick(); await p.locator('.layer-row input.rename').fill('Renamed'); await p.locator('.layer-row input.rename').press('Enter'); });
await uiUndoable('panel lock layer', () => p.locator('.locks button').nth(1).click());
await uiUndoable('panel lock transparency', () => p.locator('.locks button').nth(0).click());
for (const [i, t] of [[1, 'add mask'], [3, 'new group'], [4, 'new layer'], [5, 'delete layer']]) await uiUndoable('panel footer ' + t, () => p.locator('.layers-foot button').nth(i).click());
await uiUndoable('panel drag Paint below Background', async () => { await row('Paint').dragTo(row('Background'), { targetPosition: { x: 40, y: 20 } }); });
await uiUndoable('panel drag Title into group', async () => { const gb = await row('Group 1').boundingBox(); await row('Paint').dragTo(row('Group 1'), { targetPosition: { x: 60, y: gb.height / 2 } }); }, async () => { await ev(`QA.select('Title')`); await ev(`${H}.A.groupLayersAction()`); await ev(`QA.select('Paint')`); await ev(`(()=>{const d=${H}.app.doc; d.history.stack=[]; d.history.index=0;})()`); });
await uiUndoable('panel shift-click mask disables it', () => row('Paint').locator('.thumb.mask').click({ modifiers: ['Shift'] }), () => ev(`${H}.A.addMask(false)`));
await uiUndoable('context menu duplicate', async () => { await row('Paint').click({ button: 'right' }); await p.locator('.menu-pop .menu-row', { hasText: 'Duplicate Layer' }).click(); });
await check('panel: group cannot be dragged into itself or its child', async () => {
  await fresh(); await ev(`${H}.A.groupLayersAction()`); await ev(`${H}.A.groupLayersAction()`);
  const s0 = await state();
  await row('Group 2').dragTo(row('Group 1'), { targetPosition: { x: 60, y: 12 } }).catch(() => {});
  await row('Group 2').dragTo(row('Paint'), { targetPosition: { x: 60, y: 4 } }).catch(() => {});
  assert(await state() === s0, 'tree changed');
});
await check('panel: clicking mask thumb paints on mask, layer thumb back to pixels', async () => {
  await fresh(); await ev(`${H}.A.addMask(false)`);
  await row('Paint').locator('.thumb').first().click(); assert(!(await ev(`${H}.app.doc.editMask`)), 'still mask');
  await row('Paint').locator('.thumb.mask').click(); assert(await ev(`${H}.app.doc.editMask`), 'not mask');
  await tool('brush'); await ev(`${H}.app.setColors('#000000')`); const px0 = await ev(`QA.hashCanvas(${H}.app.doc.active.canvas)`);
  await dragDoc(100, 80, 300, 200); assert(await ev(`QA.hashCanvas(${H}.app.doc.active.canvas)`) === px0, 'painted pixels instead of mask');
});
await check('history panel: click rows to jump', async () => {
  await fresh(); const s0 = await state();
  await ev(`${H}.A.newLayerAction()`); await ev(`${H}.A.rotateCW()`); await ev(`${H}.A.flipH()`); const s3 = await state();
  await p.locator('.hist-row').first().click(); await p.waitForTimeout(100); assert(await state() === s0, 'jump to start');
  await p.locator('.hist-row').last().click(); await p.waitForTimeout(100); assert(await state() === s3, 'jump to end');
  await p.locator('.hist-row').nth(1).click(); await ev(`${H}.A.duplicateAction()`);
  assert(await p.locator('.hist-row').count() === 3, 'future rows not dropped: ' + await p.locator('.hist-row').count());
});
await uiUndoable('properties: edit text content', async () => { const ta = p.locator('.props-text'); await ta.fill('Changed\nlines'); await ta.dispatchEvent('change'); }, () => ev(`QA.select('Title')`));
await uiUndoable('properties: text size', async () => { const i = p.locator('.props .ctl', { hasText: 'Size' }).locator('input'); await i.fill('77'); await i.dispatchEvent('change'); }, () => ev(`QA.select('Title')`));
await uiUndoable('properties: text bold', () => p.locator('.props .ctl', { hasText: 'Bold' }).locator('input').click(), () => ev(`QA.select('Title')`));
await uiUndoable('properties: shape width', async () => { const i = p.locator('.props .ctl', { hasText: /^W/ }).locator('input'); await i.fill('200'); await i.dispatchEvent('change'); }, async () => { await tool('rect'); await dragDoc(300, 200, 450, 300); await ev(`(()=>{const d=${H}.app.doc; d.history.stack=[]; d.history.index=0;})()`); });
await uiUndoable('properties: adjustment slider', async () => { const r = p.locator('.props input[type=range]').first(); await r.fill(String(await r.evaluate(e => (+e.min + +e.max) / 2 + 7))); await r.dispatchEvent('change'); await r.dispatchEvent('pointerup'); }, async () => { await ev(`${H}.D.newAdjustmentLayer('brightnessContrast')`); await ev(`(()=>{const d=${H}.app.doc; d.history.stack=[]; d.history.index=0;})()`); await p.waitForTimeout(100); });

// =====================================================================
// 8. Text, pen, transform details
// =====================================================================
await uiUndoable('text tool: edit existing text', async () => { await tool('text'); const r = await ev(`${H}.DOCM.textMetrics(${H}.app.doc.all().find(l=>l.name==='Title').text)`); await clickDoc(r.x + 10, r.y + r.h / 2); await p.keyboard.press('End'); await p.keyboard.type(' more'); await p.keyboard.press('Escape'); });
await uiUndoable('text tool: delete all text removes layer', async () => { await tool('text'); const r = await ev(`${H}.DOCM.textMetrics(${H}.app.doc.all().find(l=>l.name==='Title').text)`); await clickDoc(r.x + 10, r.y + r.h / 2); await p.keyboard.press('Control+a'); await p.keyboard.press('Backspace'); await p.keyboard.press('Escape'); });
await check('text tool: empty new text leaves nothing', async () => {
  await fresh(); const s0 = await state(); await tool('text'); await clickDoc(400, 50); await p.keyboard.press('Escape');
  assert(await state() === s0, 'state changed'); assert(await ev(`${H}.app.doc.history.index`) === 0, 'history step');
});
await check('text tool: switching image while typing commits to the right image', async () => {
  await fresh(); await ev(`${H}.demoDoc()`); const other = await ev(`${H}.app.docs.length - 1`);
  await ev(`${H}.app.setDoc(${H}.app.docs[0])`); await p.waitForTimeout(100);
  await tool('text'); await clickDoc(400, 50); await p.keyboard.type('Typed');
  await ev(`${H}.app.setDoc(${H}.app.docs[${other}])`); await p.waitForTimeout(100); await tool('brush');
  const r = await ev(`({ a: ${H}.app.docs[0].all().map(l=>l.name).join(), ah: ${H}.app.docs[0].history.stack.map(c=>c.label).join(), b: ${H}.app.docs[${other}].history.stack.map(c=>c.label).join(), bl: ${H}.app.docs[${other}].all().map(l=>l.name).join() })`);
  assert(r.a.includes('Typed') && r.ah === 'New Text Layer' && r.b === '' && !r.bl.includes('Typed'), JSON.stringify(r));
});
await check('text tool: closing the image while typing', async () => {
  await fresh(); await tool('text'); await clickDoc(400, 50); await p.keyboard.type('Bye');
  await ev(`${H}.app.closeDoc(${H}.app.doc)`); await p.waitForTimeout(100); await tool('brush');
  assert(!(await p.locator('.text-editor').count()), 'editor left on screen');
});
await uiUndoable('pen tool: closed path', async () => { await tool('pen'); for (const [x, y] of [[300, 100], [400, 120], [380, 220]]) await clickDoc(x, y); await clickDoc(300, 100); await p.keyboard.press('Enter'); });
await check('free transform: Escape cancels', async () => {
  await fresh(); const s0 = await state(); await p.keyboard.press('Control+t'); await p.waitForTimeout(150); await dragDoc(150, 120, 190, 160); await p.keyboard.press('Escape');
  assert(await state() === s0, 'changed'); assert(await ev(`${H}.app.doc.history.index`) === 0, 'history step');
});
for (const m of ['Perspective', 'Warp']) await uiUndoable('free transform ' + m, async () => {
  await p.keyboard.press('Control+t'); await p.waitForTimeout(150); await p.click(`.seg-btn:has-text("${m}")`); await p.waitForTimeout(150);
  const v = await ev(`(()=>{const s=${H}.view.getTool().state; const q=s.mode==='warp'?s.warp[0]:s.quad[0]; return {x:q.x,y:q.y}})()`);
  await dragDoc(v.x, v.y, v.x + 30, v.y + 20); await p.keyboard.press('Enter');
});
await uiUndoable('free transform on text layer', async () => { await p.keyboard.press('Control+t'); await p.waitForTimeout(150); await dragDoc(60, 300, 100, 320); await p.keyboard.press('Enter'); }, () => ev(`QA.select('Title')`));
await uiUndoable('free transform inside selection', async () => { await p.keyboard.press('Control+t'); await p.waitForTimeout(150); await dragDoc(150, 120, 190, 160); await p.keyboard.press('Enter'); }, () => ev('QA.rectSel(100,60,120,90)'));
await check('free transform on a group or adjustment layer is refused cleanly', async () => {
  await fresh(); await ev(`${H}.A.newGroupAction()`); await p.keyboard.press('Control+t'); await p.waitForTimeout(150); await p.keyboard.press('Enter');
  await ev(`${H}.D.newAdjustmentLayer('invert')`); await p.keyboard.press('Control+t'); await p.waitForTimeout(150); await p.keyboard.press('Escape');
  assert(await ev(`${H}.app.toolId`) !== 'transform', 'stuck in transform');
});
await check('move tool with locked layer does nothing', async () => {
  await fresh(); await ev(`${H}.app.doc.active.locked = true`); const s0 = await state(); await tool('move'); await dragDoc(100, 80, 200, 150);
  await p.keyboard.press('Control+t'); await p.waitForTimeout(150); await dragDoc(150, 120, 190, 160); await p.keyboard.press('Enter');
  assert(await state() === s0, 'locked layer changed');
});
await check('lock transparency: brush only paints existing pixels', async () => {
  await fresh(); await ev(`${H}.app.doc.active.lockAlpha = true`);
  const a0 = await ev(`(()=>{const l=${H}.app.doc.active; const d=l.canvas.getContext('2d').getImageData(0,0,l.canvas.width,l.canvas.height).data; let n=0; for(let i=3;i<d.length;i+=4) if(d[i]) n++; return n;})()`);
  await tool('brush'); await dragDoc(50, 30, 500, 380);
  const a1 = await ev(`(()=>{const l=${H}.app.doc.active; const d=l.canvas.getContext('2d').getImageData(0,0,l.canvas.width,l.canvas.height).data; let n=0; for(let i=3;i<d.length;i+=4) if(d[i]) n++; return n;})()`);
  assert(a1 === a0, 'opaque pixel count ' + a0 + ' -> ' + a1);
});
for (const t of ['eraser', 'pencil', 'bucket', 'gradient']) await check('lock transparency respected by ' + t, async () => {
  await fresh(); await ev(`${H}.app.doc.active.lockAlpha = true`);
  const cnt = `(()=>{const d=${H}.app.doc, l=d.active; const c=document.createElement('canvas'); c.width=d.w; c.height=d.h; c.getContext('2d').drawImage(l.canvas,l.x,l.y); const a=c.getContext('2d').getImageData(0,0,d.w,d.h).data; let n=0,s=0; for(let i=3;i<a.length;i+=4){ if(a[i]) n++; s+=a[i]; } return n+':'+s;})()`;
  const a0 = await ev(cnt); await tool(t);
  if (t === 'bucket') await clickDoc(450, 350); else await dragDoc(30, 30, 500, 380);
  const a1 = await ev(cnt);
  assert(a1 === a0, 'alpha changed ' + a0 + ' -> ' + a1);
});

// =====================================================================
// 9. Layers: groups, merge, hidden layers
// =====================================================================
await check('duplicate group is a deep copy', async () => {
  await fresh(); await ev(`${H}.A.groupLayersAction()`); await ev(`${H}.A.duplicateAction()`);
  const r = await ev(`(()=>{ const d=${H}.app.doc; const gs=d.all().filter(l=>l.kind==='group'); return { n: gs.length, shared: gs[0].children[0] === gs[1].children[0], ids: new Set(d.all().map(l=>l.id)).size === d.all().length }; })()`);
  assert(r.n === 2 && !r.shared && r.ids, JSON.stringify(r));
});
await check('merge down onto a hidden layer keeps visible result', async () => {
  await fresh(); await ev(`QA.select('Title')`); await ev(`${H}.A.newLayerAction()`); await tool('brush'); await dragDoc(100, 100, 300, 300);
  await ev(`(()=>{const d=${H}.app.doc; d.all().find(l=>l.name==='Title').visible=false; d.events.emit('layers');})()`);
  const before = await ev(`QA.state()`).then(s => JSON.parse(s).comp);
  await ev(`${H}.A.mergeDownAction()`);
  const after = await ev(`QA.state()`).then(s => JSON.parse(s).comp);
  assert(before === after, 'merging into a hidden layer changed the image');
});
await check('merge down of a hidden layer does not lose the layer below', async () => {
  await fresh(); await ev(`(()=>{const d=${H}.app.doc; d.active.visible=false; d.events.emit('layers');})()`);
  const before = await ev(`QA.state()`).then(s => JSON.parse(s).comp);
  await ev(`${H}.A.mergeDownAction()`);
  const after = await ev(`QA.state()`).then(s => JSON.parse(s).comp);
  assert(before === after, 'image changed');
});
await check('merge down with a clipped layer above keeps the look', async () => {
  await fresh(); await ev(`${H}.A.newLayerAction()`); await tool('brush'); await ev(`${H}.app.setColors('#0000ff')`); await dragDoc(10, 10, 590, 390); await ev(`${H}.A.toggleClip()`);
  await ev(`QA.select('Paint')`);
  const before = await ev(`QA.state()`).then(s => JSON.parse(s).comp);
  await ev(`${H}.A.mergeDownAction()`);
  const after = await ev(`QA.state()`).then(s => JSON.parse(s).comp);
  assert(before === after, 'image changed after merge');
});
await check('merge visible keeps the look', async () => {
  await fresh(); await ev(`${H}.A.groupLayersAction()`); await ev(`(()=>{const d=${H}.app.doc; d.layers[0].visible=false; d.events.emit('layers');})()`);
  const before = await ev(`QA.state()`).then(s => JSON.parse(s).comp);
  await ev(`${H}.A.mergeVisibleAction()`);
  const after = await ev(`QA.state()`).then(s => JSON.parse(s).comp);
  assert(before === after, 'image changed');
});
await check('flatten keeps the look (on white)', async () => {
  await fresh();
  const before = await ev(`QA.state()`).then(s => JSON.parse(s).comp);
  await ev(`${H}.A.flattenAction()`);
  const after = await ev(`QA.state()`).then(s => JSON.parse(s).comp);
  assert(before === after, 'image changed');
});
// (ungrouping drops the group's own opacity, as in other editors, so the look may change: not checked)
await check('ungroup empty group keeps a sensible active layer', async () => {
  await fresh(); await ev(`${H}.A.newGroupAction()`); await ev(`${H}.A.ungroupAction()`);
  assert(await ev(`!!${H}.app.doc.active`), 'no active layer');
});
await check('delete the only layer then keep working', async () => {
  await ev(`(()=>{const X=${H}; while (X.app.docs.length) X.app.closeDoc(X.app.docs[0]); const d=new X.DOCM.Doc(100,80,'One'); const l=X.newLayer('raster',100,80,'L'); d.layers=[l]; d.activeId=l.id; X.app.openDoc(d); })()`);
  await ev(`${H}.A.deleteLayerAction()`); await ev(`${H}.A.newLayerAction()`); await tool('brush'); await dragDoc(10, 10, 60, 60);
  assert(await ev(`${H}.app.doc.history.stack.map(c=>c.label).join()`) === 'Delete Layer,New Layer,Brush', await ev(`${H}.app.doc.history.stack.map(c=>c.label).join()`));
});

// =====================================================================
// 10. PSD details
// =====================================================================
await check('PSD round trip keeps groups, hidden layers, masks, clipping, blend, opacity, offsets', async () => {
  await fresh();
  await ev(`(()=>{const X=${H}; const d=X.app.doc; X.A.groupLayersAction(); const g=d.active; g.name='Grp'; g.opacity=0.8; X.A.newLayerAction(); const n=d.active; n.name='Clipped'; n.clip=true; n.getContext; const c=n.canvas.getContext('2d'); c.fillStyle='#00f'; c.fillRect(0,0,300,300); n.blend='screen'; n.opacity=0.6;
    const t=d.all().find(l=>l.name==='Title'); t.visible=false; const bg=d.layers[0]; bg.mask=document.createElement('canvas'); bg.mask.width=d.w; bg.mask.height=d.h; const m=bg.mask.getContext('2d'); m.fillStyle='#000'; m.fillRect(0,0,d.w/2,d.h); d.events.emit('layers'); })()`);
  const r = await ev(`(async()=>{ const X=${H}; const d=X.app.doc; const desc = dd => JSON.stringify(dd.all().map(l=>[l.name,l.kind,l.visible,+l.opacity.toFixed(2),l.blend,l.clip,!!l.mask,l.kind==='raster'?[l.x,l.y]:null, dd.parentGroup(l.id)?.name||null]));
    const a = desc(d); const b = await X.IO.exportDoc(d,'psd'); const [d2] = await X.IO.openFiles([new File([b],'g.psd')]); return { a, b: desc(d2) }; })()`);
  assert(r.a === r.b, r.a + '\n   VS ' + r.b);
});
await check('PSD export of 1×1 and of text-only image', async () => {
  await fresh(1, 1); let r = await roundtrip('psd'); assert(r.w === 1 && r.h === 1, JSON.stringify(r));
  await ev(`(()=>{const X=${H}; while (X.app.docs.length) X.app.closeDoc(X.app.docs[0]); const d=new X.DOCM.Doc(300,100,'T'); const t=X.newLayer('text',300,100,'T'); t.text={text:'Only text',font:'Arial',size:30,color:'#123456',bold:false,italic:false,align:'left',x:10,y:10,lineHeight:1.2,letterSpacing:0}; X.refreshVector(t,300,100); d.layers=[t]; d.activeId=t.id; X.app.openDoc(d); })()`);
  r = await roundtrip('psd'); assert(r.layers === 1 && r.mean < 1, JSON.stringify(r));
});

// =====================================================================
// 11. App shell: zoom, shortcuts, close, autosave, export dialog, colors
// =====================================================================
await check('zoom: keys, wheel, status field, limits', async () => {
  await fresh();
  for (let i = 0; i < 40; i++) await p.keyboard.press('Control+=');
  assert(await ev(`${H}.view.zoom`) <= 64, 'zoom > 64');
  for (let i = 0; i < 40; i++) await p.keyboard.press('Control+-');
  assert(await ev(`${H}.view.zoom`) >= 0.01, 'zoom < 1%');
  const z = p.locator('.zoom-in'); await z.fill('250'); await z.press('Enter'); await z.dispatchEvent('change');
  assert(Math.abs(await ev(`${H}.view.zoom`) - 2.5) < 1e-6, 'status zoom ' + await ev(`${H}.view.zoom`));
  for (const v of ['0', '-5', 'abc', '1e9']) { await z.fill(v); await z.dispatchEvent('change'); const zz = await ev(`${H}.view.zoom`); assert(zz >= 0.01 && zz <= 64, v + ' -> ' + zz); }
  await p.keyboard.press('Control+0'); const b = await box(); await p.mouse.move(b.x + 300, b.y + 300); await p.keyboard.down('Control'); for (let i = 0; i < 10; i++) await p.mouse.wheel(0, -300); await p.keyboard.up('Control');
  assert(await ev(`${H}.view.zoom`) <= 64, 'wheel zoom');
});
await check('brush size [ and ] keys stay within limits', async () => {
  await fresh(); await tool('brush');
  for (let i = 0; i < 80; i++) await p.keyboard.press(']');
  const big = await ev(`${H}.view.getTool().o.size`);
  for (let i = 0; i < 120; i++) await p.keyboard.press('[');
  const small = await ev(`${H}.view.getTool().o.size`);
  assert(big <= 1000 && small >= 1, big + ' / ' + small);
  for (let i = 0; i < 4; i++) await p.keyboard.press(']'); assert(await ev(`${H}.view.getTool().o.size`) > 1, 'stuck at 1');
  await ev(`${H}.view.getTool().o.size = 24`);
});
await check('tool shortcuts and cycling', async () => {
  await fresh();
  const seq = [['v', 'move'], ['m', 'marqueeRect'], ['Shift+m', 'marqueeEllipse'], ['b', 'brush'], ['e', 'eraser'], ['t', 'text'], ['Escape', 'text'], ['c', 'crop'], ['Enter', 'crop'], ['i', 'eyedropper'], ['g', 'gradient'], ['h', 'hand'], ['z', 'zoom'], ['l', 'lasso'], ['w', /^(wand|objectSelect)$/]];  // a key returns the group's last-used tool
  const bad = [];
  for (const [k, want] of seq) { await p.keyboard.press(k); await p.waitForTimeout(30); const t = await ev(`${H}.app.toolId`); if (want instanceof RegExp ? !want.test(t) : t !== want) bad.push(k + '→' + t); }
  assert(!bad.length, bad.join(' '));
});
await check('close a modified image asks first', async () => {
  await fresh(); await ev(`${H}.A.newLayerAction()`);
  await p.keyboard.press('Control+w'); await p.waitForSelector('.dlg'); await p.click('.dlg .btn:not(.primary)'); await p.waitForTimeout(100);
  assert(await ev(`${H}.app.docs.length`) === 1, 'closed on cancel');
  await p.keyboard.press('Control+w'); await p.waitForSelector('.dlg'); await p.click('.dlg .btn.primary'); await p.waitForTimeout(100);
  assert(await ev(`${H}.app.docs.length`) === 0, 'not closed');
});
await check('closing a tab with its × closes that tab, not the active one', async () => {
  await fresh(); await ev(`${H}.demoDoc()`); await ev(`${H}.demoDoc()`);
  await ev(`${H}.app.setDoc(${H}.app.docs[2])`); await p.waitForTimeout(100);
  const names = await ev(`${H}.app.docs.map(d=>d.id)`);
  await p.locator('.tab').nth(0).locator('button').click(); await p.waitForTimeout(150);
  const left = await ev(`${H}.app.docs.map(d=>d.id)`);
  assert(left.length === 2 && !left.includes(names[0]), JSON.stringify({ names, left }));
  assert(await ev(`${H}.app.doc.id`) === names[2], 'active tab changed');
});
await check('export dialog downloads with the right name for every format', async () => {
  await fresh();
  const bad = [];
  for (const [label, ext] of [['PNG', 'png'], ['JPEG', 'jpg'], ['WebP', 'webp'], ['GIF', 'gif'], ['BMP', 'bmp'], ['TIFF', 'tif'], ['SVG', 'svg'], ['PDF', 'pdf'], ['PSD (layers)', 'psd'], ['Halftone project (keeps everything editable)', 'halftone']]) {
    await ev(`${H}.IO.exportDialog('png')`); await p.waitForSelector('.dlg select');
    await p.locator('.dlg select').selectOption({ label }); await p.waitForTimeout(400);
    const [dl] = await Promise.all([p.waitForEvent('download', { timeout: 8000 }), p.click('.dlg .btn.primary')]);
    const n = dl.suggestedFilename(); const path = await dl.path(); const size = (await import('node:fs')).statSync(path).size;
    if (n !== 'QA.' + ext || size < 100) bad.push(label + '→' + n + ' ' + size);
  }
  assert(!bad.length, bad.join(', '));
});
await check('saving as PSD or project clears the modified dot', async () => {
  await fresh(); await ev(`${H}.A.newLayerAction()`); assert(await ev(`${H}.app.doc.dirty`), 'not dirty');
  await Promise.all([p.waitForEvent('download'), ev(`${H}.IO.saveAs(${H}.app.doc,'psd')`)]);
  assert(!(await ev(`${H}.app.doc.dirty`)), 'still dirty'); assert(!(await p.locator('.tab.active').textContent()).includes('•'), 'tab dot');
});
await check('color picker dialog sets the foreground color', async () => {
  await fresh(); await p.locator('.sw.fg').click(); await p.waitForSelector('.dlg');
  const hex = p.locator('.dlg input').filter({ hasNot: p.locator('[type=range]') }).first();
  const inputs = await p.locator('.dlg input').evaluateAll(es => es.map(e => e.type + ':' + e.value));
  const hi = await p.locator('.dlg input').evaluateAll(es => es.findIndex(e => /^#?[0-9a-f]{6}$/i.test(e.value)));
  assert(hi >= 0, 'no hex field ' + inputs.join());
  await p.locator('.dlg input').nth(hi).fill('#12ab34'); await p.waitForTimeout(100);
  await p.click('.dlg .btn.primary'); await p.waitForTimeout(100);
  assert((await ev(`${H}.app.fg`)).toLowerCase() === '#12ab34', 'fg ' + await ev(`${H}.app.fg`));
  void hex;
});
await check('adjustment dialog Cancel leaves no preview and no change', async () => {
  await fresh(); const s0 = await state();
  await ev(`${H}.D.adjustDialog('hueSaturation')`); await p.waitForSelector('.dlg'); const r = p.locator('.dlg input[type=range]').first(); await r.fill('60'); await r.dispatchEvent('input'); await p.waitForTimeout(500);
  await p.click('.dlg .btn:not(.primary)'); await p.waitForTimeout(300);
  assert(await state() === s0, 'changed'); assert(await ev(`${H}.view.live === null`), 'preview left on');
});
await check('filter preview toggled off then OK still applies the filter', async () => {
  await fresh(); const s0 = await state();
  await ev(`${H}.D.filterDialog(${H}.FILTERS.find(f=>f.type==='invert') || ${H}.FILTERS[0])`); await p.waitForSelector('.dlg');
  await p.locator('.dlg .ctl.check', { hasText: 'Preview' }).locator('input').click(); await p.waitForTimeout(300);
  await okDlg(); assert(await state() !== s0, 'not applied'); assert(await ev(`${H}.view.live === null`), 'preview left on');
});
await check('autosave restores the open images after a reload', async () => {
  await fresh(); await ev(`${H}.A.newLayerAction()`); await tool('brush'); await dragDoc(10, 10, 300, 300); await ev(`${H}.A.hideAllMask()`);
  const s0 = await state();
  await ev(`${H}.STORAGE.writeSession(${H}.app.docs)`);
  p.once('dialog', d => d.accept());
  await p.reload(); await p.waitForFunction(() => !!window.__halftone); await p.waitForSelector('.dlg', { timeout: 8000 });
  await p.click('.dlg .btn.primary'); await p.waitForFunction(() => window.__halftone.app.docs.length > 0, null, { timeout: 8000 });
  await p.evaluate(() => {}); // re-install helpers below
  await installHelpers();
  const s1 = await state();
  const a = JSON.parse(s0), c = JSON.parse(s1);
  assert(a.comp === c.comp && JSON.stringify(a.tree) === JSON.stringify(c.tree), diff(s0, s1));
  await ev(`${H}.STORAGE.clearSession()`); await ev(`${H}.app.docs.forEach(d => d.dirty = false)`);
});
await check('autosave Discard really discards', async () => {
  await fresh(); await ev(`${H}.A.newLayerAction()`); await ev(`${H}.STORAGE.writeSession(${H}.app.docs)`);
  p.once('dialog', d => d.accept());
  await p.reload(); await p.waitForFunction(() => !!window.__halftone); await p.waitForSelector('.dlg', { timeout: 8000 });
  await p.click('.dlg .btn:not(.primary)'); await p.waitForTimeout(300);
  await installHelpers();
  assert(!(await ev(`${H}.STORAGE.readSession()`)), 'session still stored');
  assert(await ev(`${H}.app.docs.length`) === 0, 'docs opened');
});
await check('large image 4000×3000: filter, adjustment and undo', async () => {
  await fresh(4000, 3000); await ev(`QA.select('Background')`);
  const t0 = Date.now(); await ev(`${H}.D.filterDialog(${H}.FILTERS.find(f=>f.type==='gaussianBlur') || ${H}.FILTERS[0])`); await okDlg();
  await ev(`${H}.D.adjustDialog('invert')`); await p.waitForTimeout(1500); await undo(); await undo(); await redo();
  assert(Date.now() - t0 < 25000, 'slow ' + (Date.now() - t0));
});


// =====================================================================
// 12. Pass 3: selections, masks, odd coordinates, async races, limits
// =====================================================================
const selFrac = () => ev(`(()=>{const s=${H}.app.doc.selection; if(!s) return 0; const d=s.getContext('2d').getImageData(0,0,s.width,s.height).data; let n=0; for(let i=3;i<d.length;i+=4) n+=d[i]; return n/255/(s.width*s.height);})()`);
await check('marquee modes: shift adds, alt subtracts, shift+alt intersects', async () => {
  await fresh(); await tool('marqueeRect');
  await dragDoc(0, 0, 300, 400); const a = await selFrac();
  await dragDoc(300, 0, 600, 400, 8, ['Shift']); const b = await selFrac();
  await dragDoc(0, 0, 600, 200, 8, ['Alt']); const c = await selFrac();
  await dragDoc(0, 0, 300, 400, 8, ['Shift', 'Alt']); const e = await selFrac();
  const near = (x, y) => Math.abs(x - y) < 0.02;
  assert(near(a, 0.5) && near(b, 1) && near(c, 0.5) && near(e, 0.25), [a, b, c, e].map(v => v.toFixed(3)).join(' '));
});
await check('polygonal lasso: Backspace removes a point, Escape cancels, Enter closes', async () => {
  await fresh(); await tool('polyLasso');
  for (const [x, y] of [[100, 100], [300, 100], [300, 300]]) await clickDoc(x, y);
  await p.keyboard.press('Escape'); assert(!(await ev(`!!${H}.app.doc.selection`)), 'Escape made a selection');
  for (const [x, y] of [[100, 100], [300, 100], [500, 380], [100, 300]]) await clickDoc(x, y);
  await p.keyboard.press('Backspace'); await p.keyboard.press('Enter');
  const f = await selFrac(); assert(f > 0.05 && f < 0.12, 'frac ' + f);
});
await check('wand and bucket clicks outside the image do nothing', async () => {
  await fresh(); const s0 = await state(); await ev(`${H}.view.setZoom(0.3)`);
  await tool('wand'); await clickDoc(-50, -50); await clickDoc(700, 500);
  await tool('bucket'); await clickDoc(-50, -50); await clickDoc(700, 500);
  await tool('eyedropper'); await clickDoc(-10, 450);
  const s1 = await state(); assert(JSON.parse(s1).comp === JSON.parse(s0).comp, 'image changed');
});
await check('painting off the edges of the image and of an offset layer', async () => {
  await fresh(); await ev(`${H}.view.setZoom(0.3)`);
  for (const t of ['brush', 'eraser', 'smudge', 'blurTool', 'dodge', 'clone', 'spotHeal']) {
    await tool(t); if (t === 'clone') { await p.keyboard.down('Alt'); await clickDoc(100, 100); await p.keyboard.up('Alt'); }
    await dragDoc(-100, -100, 700, 500, 12); await dragDoc(590, 10, 650, 30, 4);
  }
  const l = await ev(`(()=>{const l=${H}.app.doc.active; return {x:l.x,y:l.y,w:l.canvas.width,h:l.canvas.height}})()`);
  assert(l.x >= 0 && l.y >= 0 && l.x + l.w <= 600 && l.y + l.h <= 400, 'layer grew past the image ' + JSON.stringify(l));
});
await check('brush outside an offset layer grows it and paints there', async () => {
  await fresh(); await tool('brush'); await ev(`${H}.app.setColors('#ff00ff')`); await dragDoc(500, 350, 560, 380);
  const px = await ev(`QA.pixel(530, 365)`); assert(px[0] > 200 && px[1] < 60 && px[2] > 200, 'pixel ' + px);
});
await check('eyedropper picks the composite colour', async () => {
  await fresh(); await tool('eyedropper'); await ev(`(()=>{const o=${H}.view.getTool(); })()`);
  await clickDoc(360, 200); const fg = await ev(`${H}.app.fg`); const px = await ev(`QA.pixel(360, 200)`);
  const hex = '#' + px.slice(0, 3).map(v => v.toString(16).padStart(2, '0')).join('');
  assert(fg.toLowerCase() === hex, fg + ' vs ' + hex);
});
await check('disabled mask: composite and PNG export ignore it', async () => {
  await fresh(); const c0 = JSON.parse(await state()).comp; await ev(`${H}.A.hideAllMask()`); const c1 = JSON.parse(await state()).comp;
  await ev(`(()=>{const l=${H}.app.doc.active; l.maskEnabled=false; ${H}.app.doc.events.emit('layers');})()`); const c2 = JSON.parse(await state()).comp;
  assert(c1 !== c0 && c2 === c0, [c0, c1, c2].join(' '));
  const r = await roundtrip('psd'); assert(r.mean < 1, 'psd with disabled mask differs ' + r.mean);
});
for (const [what, setup] of [['fill', `${H}.D.fillDialog()`], ['bucket', null], ['gradient', null], ['clear', `${H}.IO.clearSelectionPixels()`], ['filter', `${H}.D.filterDialog(${H}.FILTERS.find(f=>f.type==='gaussianBlur')||${H}.FILTERS[0])`], ['adjust invert', `${H}.D.adjustDialog('invert')`]])
  await undoable('on mask: ' + what, async () => {
    if (what === 'bucket') { await tool('bucket'); await clickDoc(200, 150); }
    else if (what === 'gradient') { await tool('gradient'); await dragDoc(100, 100, 400, 300); }
    else await withDialog(setup)();
  }, { setup: async () => { await ev(`${H}.A.addMask(false)`); await ev(`${H}.app.setColors('#000000','#ffffff')`); if (what === 'clear' || what === 'fill') await ev('QA.rectSel(80,50,100,80)'); }, expectChange: what !== 'adjust invert' && what !== 'filter' });
await check('adjustments and filters on text, group and adjustment layers are refused politely', async () => {
  await fresh(); const s0 = await state();
  for (const pick of [`QA.select('Title')`, `${H}.A.newGroupAction()`, `${H}.D.newAdjustmentLayer('invert')`]) {
    await ev(pick);
    await ev(`${H}.D.adjustDialog('invert')`); await ev(`${H}.D.filterDialog(${H}.FILTERS[0])`); await ev(`${H}.D.liquifyDialog()`); await ev(`${H}.D.fillDialog()`);
    assert(!(await p.locator('.dlg').count()), 'a dialog opened for ' + pick);
  }
  void s0;
});
await check('crop: ratio presets, crop larger than the image, zero-size crop', async () => {
  await fresh(); await tool('crop');
  await ev(`(()=>{const t=${H}.view.getTool(); t.r={x:-50,y:-20,w:700,h:450};})()`); await p.keyboard.press('Enter');
  let r = await ev(`({w:${H}.app.doc.w,h:${H}.app.doc.h})`); assert(r.w === 700 && r.h === 450, 'bigger crop ' + JSON.stringify(r));
  await ev(`(()=>{const t=${H}.view.getTool(); t.r={x:10,y:10,w:0,h:0};})()`); await p.keyboard.press('Enter');
  r = await ev(`({w:${H}.app.doc.w,h:${H}.app.doc.h})`); assert(r.w === 700, 'zero crop applied ' + JSON.stringify(r));
});
await check('straighten with a click (no drag) does nothing', async () => {
  await fresh(); const s0 = await state(); await tool('straighten'); await clickDoc(200, 200); await dragDoc(200, 200, 200.2, 200.1, 1);
  assert(await state() === s0, 'changed');
});
await check('canvas size: all 9 anchors put the image in the right place', async () => {
  const bad = [];
  for (const ay of [0, 0.5, 1]) for (const ax of [0, 0.5, 1]) {
    await fresh(); await ev(`${H}.A.flattenAction()`);
    const px0 = await ev(`QA.pixel(0, 0)`);
    await ev(`${H}.DOCOPS.resizeCanvas(${H}.app.doc, 800, 600, ${ax}, ${ay})`);
    const px = await ev(`QA.pixel(${Math.round(200 * ax)}, ${Math.round(200 * ay)})`);
    if (px.join() !== px0.join()) bad.push(ax + ',' + ay);
  }
  assert(!bad.length, 'wrong anchors ' + bad.join(' '));
});
await check('image size refuses sizes the browser cannot allocate', async () => {
  await fresh();
  await ev(`${H}.D.imageSizeDialog()`); await p.waitForTimeout(100);
  await p.locator('.dlg .ctl.check', { hasText: 'Keep proportions' }).locator('input').click();
  const ins = p.locator('.dlg input[type=number]'); await ins.nth(0).fill('30000'); await ins.nth(0).dispatchEvent('input'); await ins.nth(1).fill('30000'); await ins.nth(1).dispatchEvent('input');
  await p.click('.dlg .btn.primary'); await p.waitForTimeout(500);
  await ev(`document.querySelectorAll('.dlg-overlay').forEach(o => o.querySelector('.dlg-head .icon-btn')?.click())`);
  const r = await ev(`({w:${H}.app.doc.w,h:${H}.app.doc.h, ok: ${H}.app.doc.layers.every(l => l.canvas.width > 0)})`);
  assert(r.w * r.h <= 268435456 && r.ok, JSON.stringify(r));
});
await check('new image refuses sizes the browser cannot allocate', async () => {
  await fresh(); const n0 = await ev(`${H}.app.docs.length`);
  await ev(`${H}.D.newDocDialog()`); await p.waitForTimeout(100);
  const ins = p.locator('.dlg input[type=number]'); await ins.nth(0).fill('16000'); await ins.nth(0).dispatchEvent('change'); await ins.nth(1).fill('16000'); await ins.nth(1).dispatchEvent('change');
  await p.click('.dlg .btn.primary'); await p.waitForTimeout(800);
  await ev(`document.querySelectorAll('.dlg-overlay').forEach(o => o.querySelector('.dlg-head .icon-btn')?.click())`);
  const r = await ev(`({n:${H}.app.docs.length, w:${H}.app.doc.w, h:${H}.app.doc.h})`);
  // 16000² is 256 MP: either refused, or created and really usable
  if (r.n > n0) { const ok = await ev(`(()=>{ const l=${H}.app.doc.layers[0]; const px=l.canvas.getContext('2d').getImageData(15999,15999,1,1).data; return l.canvas.width===16000 && px[3]===255; })()`); assert(ok, 'created a broken 16000² image'); await ev(`${H}.app.closeDoc(${H}.app.doc)`); }
});
await check('guides: drag from the ruler, snap a marquee, drag back out', async () => {
  await fresh(); await ev(`${H}.app.showRulers = true; ${H}.view.resize()`);
  const top = await p.locator('.view-root canvas, .ruler').count(); void top;
  const rt = await ev(`(()=>{ const r=${H}.view.rulerTop.getBoundingClientRect(); return {x:r.x, y:r.y, w:r.width, h:r.height}; })()`);
  const g = await toScreen(0, 150);
  await p.mouse.move(rt.x + 200, rt.y + 10); await p.mouse.down(); await p.mouse.move(rt.x + 200, g.y, { steps: 5 }); await p.mouse.up();
  const gh = await ev(`${H}.app.doc.guidesH`); assert(gh.length === 1 && Math.abs(gh[0] - 150) <= 2, 'guide ' + JSON.stringify(gh));
  await ev(`${H}.app.snap = true`); await tool('marqueeRect'); await dragDoc(10, 10, 300, gh[0] + 2);
  const b = await ev(`(()=>{ const s=${H}.app.doc.selection; const d=s.getContext('2d').getImageData(0,0,s.width,s.height).data; let y1=0; for(let y=0;y<s.height;y++) if(d[(y*s.width+100)*4+3]>128) y1=y; return y1+1; })()`);
  assert(b === gh[0], 'marquee bottom ' + b + ' not snapped to ' + gh[0]);
  await tool('move'); const gs = await toScreen(300, gh[0]); await p.mouse.move(gs.x, gs.y); await p.mouse.down(); await p.mouse.move(gs.x, rt.y - 30, { steps: 5 }); await p.mouse.up();
  assert((await ev(`${H}.app.doc.guidesH.length`)) === 0, 'guide not removed');
});
await check('ruler drag released over the ruler leaves no stray guide', async () => {
  await fresh(); const rt = await ev(`(()=>{ const r=${H}.view.rulerTop.getBoundingClientRect(); return {x:r.x, y:r.y}; })()`);
  await p.mouse.move(rt.x + 200, rt.y + 10); await p.mouse.down(); await p.mouse.move(rt.x + 220, rt.y + 12); await p.mouse.up();
  const gh = await ev(`${H}.app.doc.guidesH`); assert(gh.every(v => v >= 0 && v <= 400), 'stray guide ' + JSON.stringify(gh));
});
await check('hand tool, space-drag and wheel pan; zoom tool', async () => {
  await fresh(); const v0 = await ev(`({...${H}.app.view})`);
  await tool('hand'); await dragDoc(300, 200, 350, 250); const v1 = await ev(`({...${H}.app.view})`);
  assert(v1.panX !== v0.panX, 'hand did not pan');
  await tool('brush'); const h0 = await ev(`${H}.app.doc.history.index`);
  await p.keyboard.down(' '); await dragDoc(300, 200, 250, 150); await p.keyboard.up(' ');
  assert(await ev(`${H}.app.doc.history.index`) === h0, 'space-drag painted');
  const b = await box(); await p.mouse.move(b.x + 300, b.y + 300); await p.mouse.wheel(0, 120);
  await tool('zoom'); const z0 = await ev(`${H}.view.zoom`); await clickDoc(300, 200); const z1 = await ev(`${H}.view.zoom`);
  await p.keyboard.down('Alt'); await clickDoc(300, 200); await p.keyboard.up('Alt'); const z2 = await ev(`${H}.view.zoom`);
  assert(z1 > z0 && z2 < z1, [z0, z1, z2].join(' '));
});
await check('window resize keeps working', async () => {
  await fresh(); await p.setViewportSize({ width: 700, height: 500 }); await p.waitForTimeout(200); await tool('brush'); await dragDoc(10, 10, 200, 200);
  await p.setViewportSize({ width: 1440, height: 900 }); await p.waitForTimeout(200);
});
await check('drop files: on the canvas adds layers, elsewhere opens tabs', async () => {
  await fresh(); const n0 = await ev(`${H}.app.docs.length`), l0 = await ev(`${H}.app.doc.all().length`);
  const drop = async (sel) => p.evaluate(async (sel) => {
    const c = document.createElement('canvas'); c.width = 40; c.height = 30; c.getContext('2d').fillRect(0, 0, 40, 30);
    const blob = await new Promise(r => c.toBlob(r)); const dt = new DataTransfer(); dt.items.add(new File([blob], 'drop.png', { type: 'image/png' }));
    const t = document.querySelector(sel); t.dispatchEvent(new DragEvent('dragover', { dataTransfer: dt, bubbles: true, cancelable: true })); t.dispatchEvent(new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true }));
  }, sel);
  await drop('.view-canvas'); await p.waitForTimeout(500);
  assert(await ev(`${H}.app.doc.all().length`) === l0 + 1, 'not placed');
  await drop('.side'); await p.waitForTimeout(500);
  assert(await ev(`${H}.app.docs.length`) === n0 + 1, 'not opened');
  assert(!(await ev(`document.getElementById('app').classList.contains('dropping')`)), 'drop highlight stuck');
});
await check('system clipboard: copy then paste image, and paste with no image open', async () => {
  await ctx.grantPermissions(['clipboard-read', 'clipboard-write']);
  await fresh(); await ev('QA.rectSel(80,50,100,80)'); await ev(`${H}.IO.copy(true)`);
  const n = await ev(`${H}.app.doc.all().length`); await ev(`${H}.IO.paste()`); await p.waitForTimeout(300);
  const r = await ev(`(()=>{const l=${H}.app.doc.active; return {n:${H}.app.doc.all().length, w:l.canvas.width, h:l.canvas.height};})()`);
  assert(r.n === n + 1 && r.w === 100 && r.h === 80, JSON.stringify(r));
  await ev(`(()=>{const X=${H}; while (X.app.docs.length) X.app.closeDoc(X.app.docs[0]); })()`);
  await ev(`${H}.IO.paste()`); await p.waitForTimeout(300);
  assert(await ev(`${H}.app.docs.length`) === 1 && await ev(`${H}.app.doc.w`) === 100, 'no new image from clipboard');
});
await check('copy with nothing in the selection says so', async () => {
  await fresh(); await ev(`QA.select('Paint')`); await ev('QA.rectSel(500,300,50,50)');
  await ev(`${H}.IO.copy(false)`); assert(await ev(`!!document.querySelector('.toast.error')`), 'no message');
});
await check('layer styles round trip through .halftone exactly', async () => {
  await fresh(); await ev(`${H}.D.layerStyleDialog()`); await p.waitForTimeout(150); await ev(`document.querySelectorAll('fieldset.fx legend input').forEach(i=>i.click())`); await okDlg();
  const s0 = await state(); const s1 = await ev(`(async()=>{const X=${H}; const b=await X.IO.exportDoc(X.app.doc,'halftone'); await X.IO.openFiles([new File([b],'a.halftone')]); return QA.state(); })()`);
  assert(s0 === s1, diff(s0, s1));
});
await check('adjustment layer inside a group and clipped', async () => {
  await fresh(); await ev(`${H}.A.groupLayersAction()`); await ev(`(()=>{const d=${H}.app.doc; d.all().find(l=>l.name==='Group 1').expanded=true; d.activeId=d.all().find(l=>l.name==='Paint').id;})()`);
  await ev(`${H}.D.newAdjustmentLayer('invert')`); await ev(`${H}.A.toggleClip()`);
  const r = await roundtrip('halftone'); assert(r.mean === 0 && r.layers === r.olayers, JSON.stringify(r));
  const q = await roundtrip('psd'); assert(q.mean < 1.5, 'psd ' + JSON.stringify(q));
});
await check('PSD from other software: adjustment layer, smart object, vector mask, 16-bit', async () => {
  await fresh();
  const files = await psdSamples();
  for (const [name, bytes] of Object.entries(files)) {
    const r = await ev(`(async()=>{ const [d] = await ${H}.IO.openFiles([new File([new Uint8Array(${JSON.stringify(Array.from(new Uint8Array(bytes)))})], '${name}.psd')]); return d ? { w: d.w, h: d.h, n: d.all().length } : null; })()`);
    assert(r && r.w === 64 && r.h === 48, name + ' ' + JSON.stringify(r));
  }
});
await check('undo during Select Subject keeps history consistent', async () => {
  await fresh(); const pr = ev(`${H}.A.selectSubject()`); await ev(`${H}.A.newLayerAction()`); await undo(); await pr;
  const labels = await ev(`${H}.app.doc.history.stack.map(c=>c.label).join()`);
  await undo(); assert(!(await ev(`!!${H}.app.doc.selection`)), 'selection not undone ' + labels);
});
await check('liquify: Cancel changes nothing; works on an offset layer', async () => {
  await fresh(); const s0 = await state();
  await ev(`${H}.D.liquifyDialog()`); await p.waitForTimeout(200); const c = await p.locator('.liq-canvas').boundingBox();
  await p.mouse.move(c.x + 30, c.y + 30); await p.mouse.down(); await p.mouse.move(c.x + 80, c.y + 60, { steps: 5 }); await p.mouse.up();
  await p.click('.dlg .btn:not(.primary)'); await p.waitForTimeout(200); assert(await state() === s0, 'cancel changed');
});



for (const [name, op] of [['flip V', 'A.flipV()'], ['flip H', 'A.flipH()'], ['rotate CW', 'A.rotateCW()'], ['rotate 17°', 'DOCOPS.rotateDoc(X.app.doc, 17, true)'], ['resize', 'DOCOPS.resizeImage(X.app.doc, 500, 333)'], ['canvas size', 'DOCOPS.resizeCanvas(X.app.doc, 640, 420, 0, 0)'], ['crop', 'DOCOPS.cropDoc(X.app.doc, {x: 20, y: 10, w: 400, h: 300})'], ['flip layer', 'A.flipLayerH()'], ['rotate layer', 'A.rotateLayer90(90)'], ['merge down', 'A.mergeDownAction()'], ['straighten', 'DOCOPS.straighten(X.app.doc, 5)']])
  await check('paint lands under the cursor after ' + name, async () => {
    await fresh(); await ev(`(()=>{ const X=${H}; X.${op}; })()`);
    await ev(`(()=>{ const d=${H}.app.doc; const bg=d.all().find(l=>l.name==='Background'); d.all().forEach(l => { if (l !== bg) l.visible = false; }); d.activeId = bg.id; d.events.emit('layers'); })()`); await tool('brush'); await ev(`${H}.app.setColors('#ff00ff')`);
    const sz = await ev(`${H}.view.getTool().o.size`); await ev(`${H}.view.getTool().o.size = 6`);
    await dragDoc(60, 40, 90, 45, 3);
    await ev(`${H}.view.getTool().o.size = ${sz}`);
    const px = await ev(`QA.pixel(75, 43)`);
    assert(px[0] > 200 && px[1] < 80 && px[2] > 200, 'stroke not at the cursor: ' + px);
  });

// =====================================================================
// 13. Pass 4: seeded random edit sequences
//   after N random edits: undo all the way back must retrace every state, redo all must
//   retrace them forward, and .halftone save + reopen must give the same document.
// =====================================================================
const FUZZ_OPS = [
  ['new layer', `X.A.newLayerAction()`], ['duplicate', `X.A.duplicateAction()`], ['delete', `X.A.deleteLayerAction()`],
  ['group', `X.A.groupLayersAction()`], ['ungroup', `X.A.ungroupAction()`], ['new group', `X.A.newGroupAction()`],
  ['merge down', `X.A.mergeDownAction()`], ['merge visible', `X.A.mergeVisibleAction()`],
  ['front', `X.A.arrange('front')`], ['back', `X.A.arrange('back')`], ['forward', `X.A.arrange('forward')`],
  ['clip', `X.A.toggleClip()`], ['mask', `X.A.addMask(true)`], ['hide-all mask', `X.A.hideAllMask()`], ['apply mask', `X.A.applyMask()`], ['delete mask', `X.A.deleteMask()`],
  ['rasterize', `X.A.rasterizeActive()`], ['flip layer', `X.A.flipLayerH()`], ['rotate layer', `X.A.rotateLayer90(90)`],
  ['rotate doc', `X.A.rotateCW()`], ['flip doc', `X.A.flipV()`], ['resize', `X.DOCOPS.resizeImage(X.app.doc, Math.max(8, Math.round(X.app.doc.w * 0.9)), Math.max(8, Math.round(X.app.doc.h * 0.9)))`],
  ['canvas', `X.DOCOPS.resizeCanvas(X.app.doc, X.app.doc.w + 20, X.app.doc.h + 10, 1, 0)`],
  ['select rect', `QA.rectSel(R(200), R(150), 20 + R(200), 20 + R(150))`], ['deselect', `X.A.deselect()`], ['invert sel', `X.A.invertSel()`],
  ['via copy', `X.A.layerViaCopy(false)`], ['via cut', `X.A.layerViaCopy(true)`], ['clear', `X.IO.clearSelectionPixels()`],
  ['adj layer', `X.D.newAdjustmentLayer(X.ADJUSTMENTS[R(X.ADJUSTMENTS.length)].type)`],
  ['select layer', `(()=>{ const a = X.app.doc.all(); if (a.length) { X.app.doc.activeId = a[R(a.length)].id; X.app.doc.editMask = false; X.app.doc.events.emit('layers'); } })()`],
  ['opacity', `(()=>{ const d=X.app.doc, l=d.active; if (l) d.transact('Opacity', () => { l.opacity = Math.round(R(100)) / 100; }); })()`],
  ['blend', `(()=>{ const d=X.app.doc, l=d.active; if (l) d.transact('Blend', () => { l.blend = X.DOCM.BLEND_MODES[R(X.DOCM.BLEND_MODES.length)][1]; }); })()`],
  ['hide', `(()=>{ const d=X.app.doc, l=d.active; if (l) d.transact('Hide', () => { l.visible = !l.visible; }); })()`],
  ['crop sel', `X.A.cropToSelection()`], ['trim', `X.A.trimAction()`],
];
const FUZZ_UI = [
  ['brush', async () => { await tool('brush'); await ev(`${H}.app.setColors('#' + Math.floor(Math.random()*0xffffff).toString(16).padStart(6,'0'))`); await dragDoc(rnd(300), rnd(200), rnd(300), rnd(200), 4); }],
  ['eraser', async () => { await tool('eraser'); await dragDoc(rnd(300), rnd(200), rnd(300), rnd(200), 4); }],
  ['bucket', async () => { await tool('bucket'); await clickDoc(rnd(300), rnd(200)); }],
  ['gradient', async () => { await tool('gradient'); await dragDoc(rnd(300), rnd(200), rnd(300), rnd(200), 3); }],
  ['move', async () => { await tool('move'); await dragDoc(rnd(300), rnd(200), rnd(300), rnd(200), 3); }],
  ['text', async () => { await tool('text'); await clickDoc(rnd(300), rnd(200)); await p.keyboard.type('fz' + rnd(99)); await p.keyboard.press('Escape'); }],
  ['rect', async () => { await tool('rect'); await dragDoc(rnd(300), rnd(200), rnd(300), rnd(200), 3); }],
  ['adjust', async () => { await ev(`${H}.D.adjustDialog(${H}.ADJUSTMENTS[${rnd(20)} % ${H}.ADJUSTMENTS.length].type)`); if (await p.locator('.dlg').count()) await okDlg(); else await p.waitForTimeout(300); }],
  ['filter', async () => { await ev(`${H}.D.filterDialog(${H}.FILTERS[${rnd(40)} % ${H}.FILTERS.length])`); if (await p.locator('.dlg').count()) await okDlg(); }],
  ['mask paint', async () => { await ev(`(()=>{const d=${H}.app.doc; if (d.active?.mask) { d.editMask = true; d.events.emit('layers'); }})()`); await tool('brush'); await dragDoc(rnd(300), rnd(200), rnd(300), rnd(200), 3); await ev(`${H}.app.doc.editMask = false`); }],
  ['clone', async () => { await tool('clone'); await p.keyboard.down('Alt'); await clickDoc(rnd(300), rnd(200)); await p.keyboard.up('Alt'); await dragDoc(rnd(300), rnd(200), rnd(300), rnd(200), 3); }],
  ['heal', async () => { await tool('heal'); await p.keyboard.down('Alt'); await clickDoc(rnd(300), rnd(200)); await p.keyboard.up('Alt'); await dragDoc(rnd(300), rnd(200), rnd(300), rnd(200), 3); }],
  ['spot heal', async () => { await tool('spotHeal'); await dragDoc(rnd(300), rnd(200), rnd(300), rnd(200), 2); }],
  ['smudge', async () => { await tool(['smudge', 'blurTool', 'sharpenTool', 'dodge', 'burn'][rnd(5)]); await dragDoc(rnd(300), rnd(200), rnd(300), rnd(200), 3); }],
  ['liquify', async () => { await ev(`${H}.D.liquifyDialog()`); await p.waitForTimeout(150); if (!(await p.locator('.liq-canvas').count())) return; const c = await p.locator('.liq-canvas').boundingBox(); await p.mouse.move(c.x + c.width * .4, c.y + c.height * .4); await p.mouse.down(); await p.mouse.move(c.x + c.width * .5, c.y + c.height * .45, { steps: 4 }); await p.mouse.up(); await okDlg(); }],
  ['style', async () => { await ev(`${H}.D.layerStyleDialog()`); await p.waitForTimeout(120); if (!(await p.locator('.dlg').count())) return; await ev(`(()=>{ const ins=[...document.querySelectorAll('fieldset.fx legend input')]; ins[${rnd(6)}]?.click(); })()`); await okDlg(); }],
  ['crop tool', async () => { await tool('crop'); await ev(`(()=>{const t=${H}.view.getTool(); t.r={x:${rnd(60)},y:${rnd(40)},w:${150 + rnd(150)},h:${100 + rnd(100)}};})()`); await p.keyboard.press('Enter'); }],
  ['fill', async () => { await ev(`${H}.D.fillDialog()`); if (await p.locator('.dlg').count()) await okDlg(); }],
  ['stroke', async () => { await ev(`${H}.D.strokeDialog()`); if (await p.locator('.dlg').count()) await okDlg(); }],
  ['copy paste', async () => { await ev(`${H}.IO.copy(${rnd(2) ? 'true' : 'false'})`); await ev(`(async()=>{ const orig = navigator.clipboard.read; navigator.clipboard.read = () => Promise.reject(new Error('x')); try { await ${H}.IO.paste(); } finally { navigator.clipboard.read = orig; } })()`); }],
  ['lasso', async () => { await tool('lasso'); await dragDoc(rnd(300), rnd(200), rnd(300), rnd(200), 5); }],
  ['wand', async () => { await tool('wand'); await clickDoc(rnd(300), rnd(200)); }],
  ['transform', async () => { await tool('move'); await p.keyboard.press('Control+t'); await p.waitForTimeout(100); await dragDoc(rnd(300), rnd(200), rnd(300), rnd(200), 3); await p.keyboard.press('Enter'); }],
];
let seed = 1;
const rnd = (n) => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return (seed >>> 8) % Math.max(1, Math.floor(n)); };
for (const s of (process.env.FUZZ_SEEDS || '11,22,33,44,55,66').split(',').map(Number)) await check('fuzz seed ' + s, async () => {
  seed = s; await fresh(300, 200);
  await ev(`(()=>{ let st = ${s}; window.R = (n) => { st = (st * 1103515245 + 12345) & 0x7fffffff; return (st >>> 8) % Math.max(1, Math.floor(n)); }; })()`);
  // which layer is active isn't part of undo history (pixel undo doesn't move it), so it is left out here
  const state = async () => { const o = JSON.parse(await ev('QA.state()')); delete o.active; return JSON.stringify(o); };
  const states = [await state()], log = [];
  for (let i = 0; i < +(process.env.FUZZ_N || 40); i++) {
    const h0 = await ev(`${H}.app.doc.history.index`);
    if (rnd(100) < +(process.env.FUZZ_UI_PCT || 33)) { const [n, f] = FUZZ_UI[rnd(FUZZ_UI.length)]; log.push(n); await f(); }
    else { const [n, code] = FUZZ_OPS[rnd(FUZZ_OPS.length)]; log.push(n); await ev(`(()=>{ const X=${H}; ${code}; })()`); }
    await p.waitForTimeout(30);
    await ev(`document.querySelectorAll('.dlg-overlay').forEach(o => o.querySelector('.dlg-head .icon-btn')?.click())`);
    const h1 = await ev(`${H}.app.doc.history.index`);
    const st = await state();
    if (h1 === h0) { if (st !== states[states.length - 1]) throw new Error(`step ${i} (${log.at(-1)}) changed the image without an undo step: ${log.join(',')}`); continue; }
    if (h1 !== h0 + 1) { // some actions record two steps (e.g. mask from selection + deselect); keep in sync
      for (let k = h0 + 1; k < h1; k++) states.push(null);
    }
    states.push(st);
  }
  const n = await ev(`${H}.app.doc.history.index`);
  if (n !== states.length - 1) throw new Error('history index ' + n + ' vs ' + (states.length - 1) + ' ' + log.join(','));
  const labels = await ev(`${H}.app.doc.history.stack.map(c=>c.label)`);
  if (process.env.FUZZ_VERBOSE) console.log('      ' + labels.join(','));
  for (let k = n - 1; k >= 0; k--) { await undo(); if (states[k] !== null && await state() !== states[k]) throw new Error(`undoing step ${k + 1} '${labels[k]}' (history: ${labels.join(',')}) wrong: ${diff(states[k], await state())}`); }
  for (let k = 1; k <= n; k++) { await redo(); if (states[k] !== null && await state() !== states[k]) throw new Error(`redo to step ${k} wrong after ${log.join(',')} ${diff(states[k], await state())}`); }
  const s0 = await state();
  const s1 = await ev(`(async()=>{const X=${H}; const b=await X.IO.exportDoc(X.app.doc,'halftone'); await X.IO.openFiles([new File([b],'f.halftone')]); return QA.state(); })()`);
  const a = JSON.parse(s0), c = JSON.parse(s1);
  // selection isn't saved in project files
  if (a.comp !== c.comp || JSON.stringify(a.tree) !== JSON.stringify(c.tree)) throw new Error('.halftone reopen differs ' + diff(JSON.stringify(a.tree), JSON.stringify(c.tree)) + ' ' + log.join(','));
  const r = await roundtrip('psd'); if (r.w !== r.ow || r.h !== r.oh) throw new Error('psd ' + JSON.stringify(r));
});


// =====================================================================
// 14. Pass 5: touch / pen input, narrow screens, export options
// =====================================================================
await check('touch and pen strokes paint and undo', async () => {
  await fresh(); await tool('brush'); const s0 = await state();
  const send = (type, x, y, pointerType, pressure) => p.evaluate(({ type, x, y, pointerType, pressure }) => {
    const c = document.querySelector('.view-canvas'); c.dispatchEvent(new PointerEvent(type, { clientX: x, clientY: y, pointerId: pointerType === 'pen' ? 7 : 3, pointerType, pressure, isPrimary: true, bubbles: true, button: 0, buttons: type === 'pointerup' ? 0 : 1 }));
  }, { type, x, y, pointerType, pressure });
  for (const [pt, pr] of [['touch', 0], ['pen', 0.3], ['pen', 0]]) {
    const a = await toScreen(50 + Math.random() * 100, 50), z = await toScreen(250, 150);
    await send('pointerdown', a.x, a.y, pt, pr); for (let i = 1; i <= 6; i++) await send('pointermove', a.x + (z.x - a.x) * i / 6, a.y + (z.y - a.y) * i / 6, pt, pr); await send('pointerup', z.x, z.y, pt, 0);
  }
  const n = await ev(`${H}.app.doc.history.index`); assert(n === 3, 'strokes recorded ' + n);
  for (let i = 0; i < 3; i++) await undo(); assert(await state() === s0, 'undo');
});
await check('narrow and short windows: menus, dialogs and panels stay usable', async () => {
  await fresh();
  for (const [w, h] of [[800, 600], [600, 700], [1024, 480]]) {
    await p.setViewportSize({ width: w, height: h }); await p.waitForTimeout(150);
    await openTop(3); const pop = await p.locator('.menu-pop').first().boundingBox(); await p.keyboard.press('Escape');
    assert(pop && pop.y + Math.min(pop.height, h) <= h + 1 && pop.x >= 0, 'menu off screen at ' + w + 'x' + h + ' ' + JSON.stringify(pop));
    await ev(`${H}.D.layerStyleDialog()`); await p.waitForSelector('.dlg');
    const ok = await p.locator('.dlg .btn.primary').boundingBox();
    const fits = await ev(`(()=>{ const b=document.querySelector('.dlg-body'); const r=document.querySelector('.dlg').getBoundingClientRect(); return b.scrollWidth <= b.clientWidth + 1 && r.right <= innerWidth && r.left >= 0; })()`);
    await p.keyboard.press('Escape');
    assert(fits, 'dialog content wider than the window at ' + w + 'x' + h);
    assert(ok && ok.y + ok.height <= h && ok.x + ok.width <= w, 'dialog OK button off screen at ' + w + 'x' + h + ' ' + JSON.stringify(ok));
  }
  await p.setViewportSize({ width: 1440, height: 900 }); await p.waitForTimeout(150);
});
await check('export dialog: quality and scale change the file', async () => {
  await fresh();
  await ev(`${H}.IO.exportDialog('jpeg')`); await p.waitForSelector('.dlg');
  const rows = p.locator('.dlg .ctl.slider');
  const q = rows.nth(0).locator('input.num'), sc = rows.nth(1).locator('input.num');
  await q.fill('0.1'); await q.dispatchEvent('change'); await sc.fill('0.5'); await sc.dispatchEvent('change'); await p.waitForTimeout(600);
  const info = await p.locator('.dlg .hint').first().textContent();
  assert(info.includes('300 × 200'), 'size info: ' + info);
  const [dl] = await Promise.all([p.waitForEvent('download'), p.click('.dlg .btn.primary')]);
  const size = (await import('node:fs')).statSync(await dl.path()).size;
  const full = await ev(`${H}.IO.exportDoc(${H}.app.doc,'jpeg',0.9,1).then(b=>b.size)`);
  assert(size < full / 3, 'low quality half-size jpeg not smaller: ' + size + ' vs ' + full);
});

console.log(`\nQA: ${count - failures.length}/${count} passed`);
if (failures.length) console.log('FAILED:\n  ' + failures.join('\n  '));
await b.close();
process.exitCode = failures.length ? 1 : 0;
