import { chromium } from 'playwright-core';
const URL_ = process.env.URL || 'http://localhost:4173/';
const b = await chromium.launch({ executablePath: process.env.CHROME || '/usr/bin/google-chrome', args: ['--no-sandbox'] });
const ctx = await b.newContext({ viewport: { width: 1440, height: 900 }, acceptDownloads: true });
await ctx.addInitScript(() => { try { localStorage.setItem('halftone.tips-seen', '1'); } catch {} }); // the first-run tips card is checked in its own context
const p = await ctx.newPage();
const errs = [];
const aiRequests = [];
p.on('request', r => { if (/ort-wasm|u2netp|segment\.worker/.test(r.url())) aiRequests.push(r.url()); });
p.on('console', m => { if (m.type() === 'error') errs.push('console: ' + m.text()); });
p.on('pageerror', e => errs.push('pageerror: ' + e.message + ' @ ' + (e.stack||'').split('\n')[1]));
await p.goto(URL_);
await p.waitForTimeout(500);
await p.click('.sample[data-sample=poster]'); await p.waitForTimeout(500);
const box = await p.locator('.view-canvas').boundingBox();
const H = 'window.__halftone';
const step = async (name, fn) => { const before = errs.length; const t0 = Date.now(); try { await Promise.race([fn(), new Promise((_, r) => setTimeout(() => r(new Error('timeout')), 15000))]); } catch (e) { errs.push(name + ' THREW ' + e.message.split('\n')[0]); } await p.waitForTimeout(150); if (errs.length > before) console.log('FAIL', name, errs.slice(before).join(' | ')); else console.log('ok  ', name, Date.now() - t0 + 'ms'); };
const drag = async (x0, y0, x1, y1, n = 10, mods = []) => {
  for (const m of mods) await p.keyboard.down(m);
  await p.mouse.move(box.x + x0, box.y + y0); await p.mouse.down();
  for (let i = 1; i <= n; i++) await p.mouse.move(box.x + x0 + (x1 - x0) * i / n, box.y + y0 + (y1 - y0) * i / n);
  await p.mouse.up();
  for (const m of mods) await p.keyboard.up(m);
};
const tool = (id) => p.evaluate(`${H}.setTool('${id}')`);
const ok = async () => { await p.waitForTimeout(250); await p.click('.dlg .btn.primary'); await p.waitForTimeout(300); };
// on-device AI (runs first, on the clean sample)
await step('ai not loaded at startup', async () => { if (aiRequests.length) throw new Error('loaded early: ' + aiRequests.join(', ')); });
const maskStats = (expr) => p.evaluate(`(()=>{ const m = ${expr}; if (!m) return null; const d = m.getContext('2d').getImageData(0,0,m.width,m.height).data; let on=0; for (let i=3;i<d.length;i+=4) if (d[i]>=128) on++; return { frac: on/(d.length/4) }; })()`);
const aiStep = (name, fn) => step(name, () => Promise.race([fn(), new Promise((_, r) => setTimeout(() => r(new Error('ai timeout')), 14000))]));
await aiStep('select subject', async () => {
  await p.evaluate(`${H}.A.selectSubject()`);
  const s = await maskStats(`${H}.app.doc.selection`); console.log('      subject', JSON.stringify(s));
  if (!s || s.frac < 0.005 || s.frac > 0.9) throw new Error('bad subject mask ' + JSON.stringify(s));
});
await p.screenshot({ path: 'e2e/out-01-subject.png' });
await step('deselect after subject', async () => { await p.evaluate(`${H}.A.deselect()`); });
await aiStep('object selection tool', async () => {
  await tool('objectSelect'); await drag(600, 250, 980, 620);
  await p.waitForFunction(`!!${H}.app.doc.selection`, null, { timeout: 10000 });
  const s = await maskStats(`${H}.app.doc.selection`); console.log('      object', JSON.stringify(s));
  if (!s || s.frac < 0.005) throw new Error('bad object mask ' + JSON.stringify(s));
});
await step('deselect after object', async () => { await p.evaluate(`${H}.A.deselect()`); });
await aiStep('remove background', async () => {
  await p.evaluate(`(()=>{const d=${H}.app.doc; d.activeId=d.layers[0].id;})()`);
  await p.evaluate(`${H}.A.removeBackground()`);
  const s = await maskStats(`${H}.app.doc.layers[0].mask`); console.log('      bg mask', JSON.stringify(s));
  if (!s || s.frac < 0.005 || s.frac > 0.95) throw new Error('bad layer mask ' + JSON.stringify(s));
});
await p.screenshot({ path: 'e2e/out-02-removebg.png' });
await step('undo remove background', async () => { await p.keyboard.press('Control+z'); const m = await p.evaluate(`!!${H}.app.doc.layers[0].mask`); if (m) throw new Error('mask still there'); });
// High-detail model (ISNet, served in parts): falls back to the fast model when missing, works when present.
const longStep = async (name, ms, fn) => { const before = errs.length, t0 = Date.now(); try { await Promise.race([fn(), new Promise((_, r) => setTimeout(() => r(new Error('timeout')), ms))]); } catch (e) { errs.push(name + ' THREW ' + e.message.split('\n')[0]); } if (errs.length > before) console.log('FAIL', name, errs.slice(before).join(' | ')); else console.log('ok  ', name, Date.now() - t0 + 'ms'); };
await longStep('high-detail model missing falls back to fast', 30000, async () => {
  const toasts = await p.evaluate(`(async () => { const t = [], U = ${H}.AI.MODEL_URLS, real = U.quality; U.quality = 'models/missing/manifest.json';
    const off = ${H}.app.events.on('toast', x => t.push(x.text)); ${H}.AI.setAiModel('quality');
    try { await ${H}.A.selectSubject(); } finally { off(); U.quality = real; } return t; })()`);
  const s = await maskStats(`${H}.app.doc.selection`);
  if (!toasts.some(t => /using the fast model/.test(t)) || !s || s.frac < 0.005) throw new Error(JSON.stringify({ toasts, s }));
  // the console error for the 404 is expected here
  for (let i = errs.length - 1; i >= 0; i--) if (/404/.test(errs[i])) errs.splice(i, 1);
  await p.evaluate(`${H}.A.deselect()`);
});
const haveIsnet = await p.evaluate(`fetch('models/isnet/manifest.json').then(r => r.ok && r.json()).then(j => !!j, () => false)`);
if (haveIsnet) await longStep('remove background with the high-detail model', 90000, async () => {
  await p.evaluate(`(()=>{const d=${H}.app.doc; d.activeId=d.layers[0].id; ${H}.AI.setAiModel('quality');})()`);
  const toasts = await p.evaluate(`(async () => { const t = []; const off = ${H}.app.events.on('toast', x => t.push(x.text)); await ${H}.A.removeBackground(); off(); return t; })()`);
  const s = await maskStats(`${H}.app.doc.layers[0].mask`); console.log('      hq mask', JSON.stringify(s));
  if (toasts.some(t => /unavailable/.test(t)) || !s || s.frac < 0.005 || s.frac > 0.95) throw new Error(JSON.stringify({ toasts, s }));
  await p.keyboard.press('Control+z');
});
else console.log('note: high-detail model not built (scripts/fetch-models.mjs); skipped its check');
await p.evaluate(`${H}.AI.setAiModel('fast')`);
for (const t of ['pencil', 'eraser', 'dodge', 'burn', 'blurTool', 'sharpenTool', 'smudge']) await step('tool ' + t, async () => { await tool(t); await drag(200, 500, 500, 520); });
await step('clone', async () => { await tool('clone'); await p.keyboard.down('Alt'); await p.mouse.click(box.x + 700, box.y + 400); await p.keyboard.up('Alt'); await drag(300, 600, 400, 650); });
await step('heal', async () => { await tool('heal'); await p.keyboard.down('Alt'); await p.mouse.click(box.x + 700, box.y + 400); await p.keyboard.up('Alt'); await drag(300, 300, 340, 320); });
await step('spotHeal', async () => { await tool('spotHeal'); await drag(780, 480, 800, 490); });
await step('marquee', async () => { await tool('marqueeRect'); await drag(100, 100, 400, 300); });
await step('fill in sel', async () => { await p.evaluate(`${H}.D.fillDialog()`); await ok(); });
await step('ellipse add', async () => { await tool('marqueeEllipse'); await drag(300, 200, 500, 400, 10, ['Shift']); });
await step('feather', async () => { await p.evaluate(`void ${H}.A.featherSel()`); await ok(); });
await step('invert', async () => { await p.evaluate(`${H}.A.invertSel()`); });
await step('lasso', async () => { await tool('lasso'); await drag(600, 300, 700, 500); });
await step('polylasso', async () => { await tool('polyLasso'); for (const [x,y] of [[100,100],[200,120],[150,220]]) await p.mouse.click(box.x+x, box.y+y); await p.keyboard.press('Enter'); });
await step('wand', async () => { await tool('wand'); await p.mouse.click(box.x + 800, box.y + 450); });
await step('grow', async () => { await p.evaluate(`void ${H}.A.growSel()`); await ok(); });
await step('shrink', async () => { await p.evaluate(`void ${H}.A.shrinkSel()`); await ok(); });
await step('border', async () => { await p.evaluate(`void ${H}.A.borderSel()`); await ok(); });
await step('stroke', async () => { await p.evaluate(`${H}.D.strokeDialog()`); await ok(); });
await step('move sel pixels', async () => { await p.evaluate(`${H}.A.selectAll()`); await tool('marqueeRect'); await drag(100,100,300,300); await tool('move'); await drag(150, 150, 250, 200); });
await step('deselect', async () => { await p.evaluate(`${H}.A.deselect()`); });
await step('move layer', async () => { await tool('move'); await drag(150, 150, 180, 170); });
await step('bucket', async () => { await tool('bucket'); await p.mouse.click(box.x + 600, box.y + 150); });
for (const t of ['linear','radial','reflected','angle']) await step('gradient '+t, async () => { await p.evaluate(`${H}.A.newLayerAction()`); await tool('gradient'); await p.evaluate(`document.querySelectorAll('.seg-btn').forEach(b=>{ if (b.textContent.toLowerCase()==='${t}') b.click(); })`); await drag(100, 100, 400, 300); });
await step('eyedropper', async () => { await tool('eyedropper'); await p.mouse.click(box.x + 800, box.y + 450); });
await step('text', async () => { await tool('text'); await p.mouse.click(box.x + 200, box.y + 650); await p.keyboard.type('Hello world'); await p.keyboard.press('Escape'); });
for (const s of ['rect','ellipse','polygon','line']) await step('shape '+s, async () => { await tool(s); await drag(500, 600, 650, 700); });
await step('pen', async () => { await tool('pen'); await p.mouse.click(box.x+100, box.y+700); await drag(200, 650, 250, 600, 3); await p.mouse.click(box.x+300, box.y+720); await p.mouse.click(box.x+100, box.y+700); });
await step('crop', async () => { await tool('crop'); await drag(50, 50, 950, 650); await p.keyboard.press('Enter'); });
await step('straighten', async () => { await tool('straighten'); await drag(100, 300, 600, 320); });
await step('undo x3', async () => { for (let i=0;i<3;i++) await p.keyboard.press('Control+z'); await p.keyboard.press('Control+Shift+z'); });
await p.screenshot({ path: 'e2e/out-10-after-tools.png' });
// transform
await step('select bg layer', async () => { await p.evaluate(`(()=>{const d=${H}.app.doc; d.activeId=d.layers[0].id; d.events.emit('layers');})()`); });
await step('free transform', async () => { await p.keyboard.press('Control+t'); await p.waitForTimeout(200); await drag(500, 400, 520, 420); await p.keyboard.press('Enter'); });
for (const m of ['Perspective','Warp']) await step('transform '+m, async () => { await p.keyboard.press('Control+t'); await p.waitForTimeout(200); await p.click(`.seg-btn:has-text("${m}")`); await p.waitForTimeout(200); const v = await p.evaluate(`(()=>{const t=${H}.view.getTool(); const s=t.state; const q=s.mode==='warp'?s.warp[0]:s.quad[0]; return ${H}.view.toScreen(q.x,q.y)})()`); await drag(v.x, v.y, v.x+40, v.y+30); await p.click('.optionsbar .btn.primary'); });
// adjustments
const adj = await p.evaluate(`${H}.ADJUSTMENTS.map(a=>a.type)`);
for (const t of adj) await step('adjust '+t, async () => { await p.evaluate(`${H}.D.adjustDialog('${t}')`); if (await p.locator('.dlg').count()) await ok(); });
for (const t of adj) await step('adj layer '+t, async () => { await p.evaluate(`${H}.D.newAdjustmentLayer('${t}')`); });
await p.screenshot({ path: 'e2e/out-11-adjlayers.png' });
await step('delete adj layers', async () => { await p.evaluate(`(()=>{const d=${H}.app.doc; d.transact('x',()=>{d.layers=d.layers.filter(l=>l.kind!=='adjustment'); d.activeId=d.layers[0].id;});})()`); });
const flt = await p.evaluate(`${H}.FILTERS.map(f=>f.type)`);
for (const t of flt) await step('filter '+t, async () => { await p.evaluate(`${H}.D.filterDialog(${H}.FILTERS.find(f=>f.type==='${t}'))`); await ok(); });
await step('liquify', async () => { await p.evaluate(`${H}.D.liquifyDialog()`); await p.waitForTimeout(200); const c = await p.locator('.liq-canvas').boundingBox(); await p.mouse.move(c.x+100,c.y+100); await p.mouse.down(); await p.mouse.move(c.x+150,c.y+120); await p.mouse.move(c.x+200,c.y+140); await p.mouse.up(); await ok(); });
await step('layer style', async () => { await p.evaluate(`(()=>{const d=${H}.app.doc; d.activeId=d.layers[d.layers.length-1].id;})()`); await p.evaluate(`${H}.D.layerStyleDialog()`); await p.waitForTimeout(200); await p.evaluate(`document.querySelectorAll('fieldset.fx legend input').forEach(i=>i.click())`); await p.waitForTimeout(400); await ok(); });
await step('mask', async () => { await p.evaluate(`${H}.A.addMask(false)`); await tool('brush'); await drag(300,300,500,400); await p.evaluate(`${H}.A.applyMask()`); });
await step('clip', async () => { await p.evaluate(`${H}.A.newLayerAction()`); await p.evaluate(`${H}.A.toggleClip()`); await tool('brush'); await drag(100,100,800,600); });
await step('group', async () => { await p.evaluate(`${H}.A.groupLayersAction()`); await p.evaluate(`${H}.A.duplicateAction()`); });
await step('merge down', async () => { await p.evaluate(`${H}.A.mergeDownAction()`); });
await step('image size', async () => { await p.evaluate(`${H}.DOCOPS.resizeImage(${H}.app.doc, 800, 500)`); });
await step('canvas size', async () => { await p.evaluate(`${H}.DOCOPS.resizeCanvas(${H}.app.doc, 900, 600, 0.5, 0.5)`); });
await step('rotate', async () => { await p.evaluate(`${H}.A.rotateCW()`); await p.evaluate(`${H}.A.flipH()`); await p.evaluate(`${H}.DOCOPS.rotateDoc(${H}.app.doc, 13, true)`); });
await step('color range', async () => { await p.evaluate(`${H}.D.colorRangeDialog()`); await ok(); });
await p.screenshot({ path: 'e2e/out-12-late.png' });
// exports
for (const f of ['png','jpeg','webp','gif','bmp','tiff','svg','pdf','psd','halftone']) await step('export '+f, async () => { const n = await p.evaluate(`${H}.IO.exportDoc(${H}.app.doc,'${f}').then(b=>b.size)`); if (!(n > 100)) throw new Error('tiny ' + n); });
// round trips
for (const f of ['psd','halftone','tiff','png','gif','bmp']) await step('roundtrip '+f, async () => {
  const r = await p.evaluate(`(async()=>{ const b = await ${H}.IO.exportDoc(${H}.app.doc,'${f}'); const file = new File([b], 'rt.${f === 'tiff' ? 'tif' : f}'); const n0 = ${H}.app.docs.length; await ${H}.IO.openFiles([file]); const d = ${H}.app.doc; return { n: ${H}.app.docs.length - n0, w: d.w, h: d.h, layers: d.all().length }; })()`);
  if (r.n !== 1) throw new Error(JSON.stringify(r)); console.log('     ', JSON.stringify(r));
});
await step('history jump', async () => { await p.evaluate(`${H}.app.doc.history.jumpTo(0)`); });
await step('copy/paste', async () => { await p.evaluate(`${H}.IO.copy(true)`); await p.evaluate(`${H}.IO.paste()`); });
await p.screenshot({ path: 'e2e/out-13-end.png' });
// ---------------- PWA, OPFS and File System Access ----------------
await step('manifest + icons', async () => {
  const r = await p.evaluate(`(async()=>{ const href = document.querySelector('link[rel=manifest]').href; const m = await (await fetch(href)).json();
    const missing = []; for (const i of m.icons) if (!(await fetch(new URL(i.src, href))).ok) missing.push(i.src);
    return { display: m.display, maskable: m.icons.some(i => i.purpose === 'maskable'), big: m.icons.some(i => i.sizes === '512x512'), handlers: m.file_handlers?.length, missing }; })()`);
  if (r.display !== 'standalone' || !r.maskable || !r.big || !r.handlers || r.missing.length) throw new Error(JSON.stringify(r));
});
await step('opfs autosave round trip', async () => {
  const r = await p.evaluate(`(async()=>{ const X = ${H}; const where = await X.STORAGE.writeSession(X.app.docs); const s = await X.STORAGE.readSession();
    return { where, n: s.docs.length, want: X.app.docs.length, layers: s.docs.map(d => d.layers.length).join(), wantLayers: X.app.docs.map(d => d.layers.length).join(),
      blobs: s.docs.some(d => d.layers.some(l => l.canvas instanceof Blob)) }; })()`);
  if (r.where !== 'opfs' || r.n !== r.want || r.layers !== r.wantLayers || !r.blobs) throw new Error(JSON.stringify(r));
});
await step('opfs restore + clear', async () => {
  const r = await p.evaluate(`(async()=>{ const X = ${H}; const s = await X.STORAGE.readSession(); const d = await X.PROJECT.deserialize(s.docs[0]); const src = X.app.docs[0];
    await X.STORAGE.clearSession(); const gone = !(await X.STORAGE.readSession());
    return { ok: d.w === src.w && d.h === src.h && d.all().length === src.all().length, gone }; })()`);
  if (!r.ok || !r.gone) throw new Error(JSON.stringify(r));
});
await step('save back to the same PNG', async () => {
  const r = await p.evaluate(`(async()=>{ const X = ${H}; const root = await navigator.storage.getDirectory();
    const h = await root.getFileHandle('e2e-photo.png', { create: true }); const w = await h.createWritable(); await w.write(await X.IO.exportDoc(X.app.doc, 'png')); await w.close();
    const [d] = await X.FSA.openHandles([h]); const kept = d.fileHandle === h;
    X.DOCOPS.resizeImage(d, 120, 90); d.dirty = true; await X.FSA.save(d);
    const bmp = await createImageBitmap(await h.getFile());
    return { kept, dirty: d.dirty, w: bmp.width, h: bmp.height, recent: X.STORAGE.recentFiles()[0]?.name }; })()`);
  if (!r.kept || r.dirty || r.w !== 120 || r.h !== 90 || r.recent !== 'e2e-photo.png') throw new Error(JSON.stringify(r));
});
await step('save back to the same .halftone', async () => {
  const r = await p.evaluate(`(async()=>{ const X = ${H}; const root = await navigator.storage.getDirectory();
    const h = await root.getFileHandle('e2e-project.halftone', { create: true }); const w = await h.createWritable(); await w.write(await X.IO.exportDoc(X.app.doc, 'halftone')); await w.close();
    const [d] = await X.FSA.openHandles([h]); const before = d.all().length;
    X.A.newLayerAction(); await X.FSA.save(d);
    const [again] = await X.IO.openFiles([await h.getFile()]);
    await root.removeEntry('e2e-photo.png'); await root.removeEntry('e2e-project.halftone');
    return { before, after: again.all().length }; })()`);
  if (r.after !== r.before + 1) throw new Error(JSON.stringify(r));
});
await step('offline reload via service worker', async () => {
  await p.evaluate(`navigator.serviceWorker.ready.then(() => navigator.serviceWorker.controller || new Promise(r => navigator.serviceWorker.addEventListener('controllerchange', r, { once: true })))`);
  await p.evaluate(`${H}.app.docs.forEach(d => d.dirty = false)`);
  await ctx.setOffline(true);
  try {
    const online = await p.evaluate(`fetch('./?probe=' + Date.now(), { cache: 'no-store' }).then(() => 'served', () => 'failed')`);
    await p.reload(); await p.waitForSelector('.welcome', { timeout: 5000 });
    const r = await p.evaluate(`({ app: !!window.__halftone, sw: !!navigator.serviceWorker.controller, worker: typeof Worker })`);
    if (!r.app || !r.sw || online !== 'served') throw new Error(JSON.stringify({ ...r, online }));
    await p.click('.sample[data-sample=poster]'); await p.waitForTimeout(300);
    await step('filter offline (web worker)', async () => { await p.evaluate(`${H}.D.filterDialog(${H}.FILTERS[0])`); await ok(); });
    await aiStep('select subject offline (AI files cached on first use)', async () => {
      const cached = await p.evaluate(`caches.keys().then(async ks => { const k = ks.find(k => k.startsWith('halftone-ondemand-')); return k ? (await (await caches.open(k)).keys()).map(r => r.url.split('/').pop()) : []; })`);
      if (!cached.some(n => n.endsWith('.wasm')) || !cached.includes('u2netp.onnx')) throw new Error('not cached: ' + JSON.stringify(cached));
      await p.evaluate(`${H}.A.selectSubject()`);
      const s = await maskStats(`${H}.app.doc.selection`);
      if (!s || s.frac < 0.005) throw new Error('bad offline subject mask ' + JSON.stringify(s));
    });
  } finally { await ctx.setOffline(false); }
});
console.log('ERRORS:\n' + errs.join('\n'));
await b.close();
process.exitCode = errs.length ? 1 : 0;
