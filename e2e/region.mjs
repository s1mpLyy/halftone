// Checks that dirty-region rendering is pixel-identical to a full composite made with the reference
// paths (RENDER.setRenderReference: no content-bounds or adjustment shortcuts):
// 1) rebuilding a scrambled canvas tile by tile and with odd-sized regions, with and without a live stroke;
// 2) after real edits in the UI (brush, eraser, mask painting, dodge, undo/redo), the incrementally
//    updated view composite must equal a fresh full composite.
// Usage: npm run build && npx vite preview --port 4173 &  then  npm run e2e:region
import { openPage, buildDoc, frames } from './lib.mjs';
// default size is above the 4 MP threshold so progressive tiled rendering is exercised too
const W = +(process.env.W || 2600), H = +(process.env.H || 1800);
const { browser, page: p, errs } = await openPage();
await buildDoc(p, W, H, { groupStyles: true });
let failed = 0;
const check = (name, r) => { if (r.diff) { failed++; console.log('FAIL', name, JSON.stringify(r)); } else console.log('ok  ', name); };

// in-page comparison of `comp` against a fresh full composite; returns count of differing bytes
await p.evaluate(() => {
  window.__cmp = (a, b) => {
    const x = a.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, a.width, a.height).data;
    const y = b.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, b.width, b.height).data;
    if (x.length !== y.length) return { diff: -1 };
    let n = 0, max = 0, first = -1;
    for (let i = 0; i < x.length; i++) { const d = Math.abs(x[i] - y[i]); if (d) { n++; if (d > max) max = d; if (first < 0) first = i; } }
    return { diff: n, max, firstPx: first < 0 ? null : [(first >> 2) % a.width, Math.floor((first >> 2) / a.width)] };
  };
  window.__tiles = (live, regions) => {
    const { app, RENDER } = window.__halftone, d = app.doc;
    RENDER.setRenderReference(true); const full = RENDER.compositeNew(d, { live }); RENDER.setRenderReference(false);
    const out = document.createElement('canvas'); out.width = d.w; out.height = d.h;
    const x = out.getContext('2d', { willReadFrequently: true });
    x.fillStyle = '#7f00ff'; x.fillRect(0, 0, d.w, d.h); // junk that every region must overwrite
    for (const r of regions) RENDER.composite(d, out, { live, region: r });
    return window.__cmp(out, full);
  };
});

const tiles = (ts) => { const r = []; for (let y = 0; y < H; y += ts) for (let x = 0; x < W; x += ts) r.push({ x, y, w: ts, h: ts }); return r; };
check('tiles 256', await p.evaluate(r => window.__tiles(null, r), tiles(256)));
check('tiles 97', await p.evaluate(r => window.__tiles(null, r), tiles(97)));
// odd regions with fractional edges, overlapping, partly outside the doc; then cover the rest with tiles
const odd = [{ x: -20.5, y: 13.2, w: 301.7, h: 77.9 }, { x: W - 50.3, y: H - 40.6, w: 200, h: 200 }, { x: 333.3, y: 222.2, w: 1.4, h: 0.6 }];
check('odd regions + tiles', await p.evaluate(r => window.__tiles(null, r), [...odd, ...tiles(300)]));

// with a live stroke on the paint layer and on the masked layer's mask
const liveCheck = target => p.evaluate(({ target, r }) => {
  const { app } = window.__halftone, d = app.doc;
  const l = target === 'mask' ? d.layers[1] : d.active;
  const c = document.createElement('canvas'); c.width = d.w; c.height = d.h;
  const x = c.getContext('2d'); x.strokeStyle = '#123456'; x.lineWidth = 40; x.beginPath(); x.moveTo(50, 60); x.bezierCurveTo(400, 900, 900, -100, d.w - 30, d.h - 50); x.stroke();
  return window.__tiles({ layerId: l.id, target, canvas: c, alpha: 0.7, op: target === 'mask' ? 'destination-out' : 'source-over' }, r);
}, { target, r: tiles(200) });
check('live stroke pixels', await liveCheck('pixels'));
check('live stroke mask', await liveCheck('mask'));

// real edits through the UI
const box = await p.locator('.view-canvas').boundingBox();
const viewMatches = () => p.evaluate(() => { const { view, app, RENDER } = window.__halftone; view.draw(); view.flush(); RENDER.setRenderReference(true); const ref = RENDER.compositeNew(app.doc, { live: view.live }); RENDER.setRenderReference(false); return window.__cmp(view.comp, ref); });
const drag = async (x0, y0, x1, y1, n = 12, keepDown = false) => {
  await p.mouse.move(box.x + x0, box.y + y0); await p.mouse.down();
  for (let i = 1; i <= n; i++) { await p.mouse.move(box.x + x0 + (x1 - x0) * i / n, box.y + y0 + (y1 - y0) * i / n + Math.sin(i) * 20); await frames(p); }
  if (!keepDown) { await p.mouse.up(); await frames(p); }
};
const tool = id => p.evaluate(id => window.__halftone.setTool(id), id);
await p.evaluate(() => { window.__halftone.view.compDirty = true; });
await tool('brush');
await drag(200, 200, 700, 500, 12, true); check('brush mid-stroke', await viewMatches());
await p.mouse.up(); await frames(p); check('brush committed', await viewMatches());
await tool('eraser'); await drag(300, 250, 600, 450); check('eraser', await viewMatches());
await p.keyboard.press('Control+z'); await frames(p); check('undo', await viewMatches());
await p.keyboard.press('Control+Shift+z'); await frames(p); check('redo', await viewMatches());
await p.evaluate(() => { const d = window.__halftone.app.doc; d.activeId = d.layers[1].id; d.editMask = true; d.events.emit('layers'); });
await tool('brush'); await drag(150, 150, 800, 350, 12, true); check('mask mid-stroke', await viewMatches());
await p.mouse.up(); await frames(p); check('mask committed', await viewMatches());
await p.evaluate(() => { const d = window.__halftone.app.doc; d.activeId = d.layers[0].id; d.editMask = false; d.events.emit('layers'); });
for (const t of ['dodge', 'smudge']) { await tool(t); await drag(400, 300, 650, 420, 8); check(t, await viewMatches()); }
await p.keyboard.press('Control+z'); await frames(p); check('undo direct brush', await viewMatches());
// a full invalidation on a large doc renders progressively; a stroke in the middle of that must still end up exact
await p.evaluate(() => { const d = window.__halftone.app.doc; d.transact('Hide', () => { d.layers[1].visible = false; }); });
const pending = await p.evaluate(() => { const v = window.__halftone.view; v.draw(); return v.stale.size; });
console.log('     tiles pending after one frame:', pending);
await tool('brush'); await drag(250, 350, 500, 380, 6); check('stroke during progressive render', await viewMatches());
await p.keyboard.press('Control+z'); await p.keyboard.press('Control+z'); await frames(p); check('undo hide (progressive)', await viewMatches());
// a styled layer must still re-render fully
await p.evaluate(() => { const d = window.__halftone.app.doc; const t = d.layers.find(l => l.kind === 'text'); window.__halftone.A?.rasterize?.(); d.activeId = d.layers.at(-1).id; d.events.emit('layers'); });
await p.evaluate(() => { const d = window.__halftone.app.doc; const l = d.active; l.styles = { dropShadow: { enabled: true, color: '#000000', opacity: 0.7, angle: 45, distance: 20, size: 30 } }; window.__halftone.DOCM.bump(l); window.__halftone.view.invalidate(); });
await frames(p);
await tool('brush'); await drag(500, 500, 800, 600); check('brush on styled layer', await viewMatches());
await p.keyboard.press('Control+z'); await frames(p); check('undo on styled layer', await viewMatches());
// painting inside a group with layer styles moves the group's shadow, so the view must re-render beyond the stroke
await p.evaluate(() => { const d = window.__halftone.app.doc; d.activeId = d.all().find(l => l.name === 'In group').id; d.events.emit('layers'); });
await tool('brush'); await drag(150, 120, 900, 300, 10, true); check('brush in styled group mid-stroke', await viewMatches());
await p.mouse.up(); await frames(p); check('brush in styled group committed', await viewMatches());
await tool('eraser'); await drag(600, 200, 900, 500); check('eraser in styled group', await viewMatches());
await p.keyboard.press('Control+z'); await frames(p); check('undo in styled group', await viewMatches());
await p.evaluate(() => { const d = window.__halftone.app.doc; d.transact('Hide', () => { d.all().find(l => l.name === 'Clipped').visible = false; }); });
check('hide a layer in styled group', await viewMatches());

if (errs.length) { failed++; console.log('ERRORS', errs); }
console.log(failed ? `${failed} FAILED` : 'ALL OK');
process.exitCode = failed ? 1 : 0;
await browser.close();
