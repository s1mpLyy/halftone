// Phones and tablets: the phone layout (menu button, tools along the bottom, slide-in panels,
// undo/redo buttons) and touch input (one finger uses the tool, two fingers pinch-zoom and pan).
// Run against `vite preview`.
import { chromium, devices } from 'playwright-core';
import assert from 'node:assert/strict';

const URL_ = process.env.URL || 'http://localhost:4173/';
const b = await chromium.launch({ executablePath: process.env.CHROME || '/usr/bin/google-chrome', args: ['--no-sandbox'] });
const H = 'window.__halftone';
let failed = 0;
const errs = [];
const check = async (name, fn) => {
  try { await fn(); console.log('ok  ', name); }
  catch (e) { failed++; console.log('FAIL', name, String(e.message || e).split('\n').slice(0, 4).join(' ')); }
};

async function open(device) {
  const ctx = await b.newContext({ ...device });
  await ctx.addInitScript(() => localStorage.setItem('halftone.tips-seen', '1'));
  const p = await ctx.newPage();
  p.on('pageerror', e => errs.push('pageerror: ' + e.message));
  await p.goto(URL_);
  await p.waitForFunction(() => !!window.__halftone);
  const cdp = await ctx.newCDPSession(p);
  const touch = (type, pts) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: pts.map((q, i) => ({ x: q[0], y: q[1], id: i })) });
  return { ctx, p, touch };
}
const noSideScroll = p => p.evaluate(() => document.documentElement.scrollWidth <= innerWidth && document.documentElement.scrollTop === 0 && document.querySelector('.main').scrollLeft === 0);

// ---------- phone, upright ----------
{
  const { ctx, p, touch } = await open(devices['iPhone 13']);
  const ev = s => p.evaluate(s);
  await ev(`${H}.demoDoc()`); await p.waitForTimeout(300);
  const box = await p.locator('.view-canvas').boundingBox();
  const cx = box.x + box.width / 2, cy = box.y + box.height / 2;

  await check('phone layout: menu button, tools at the bottom, panels hidden, nothing off screen', async () => {
    assert.ok(await p.locator('.menu-btn').isVisible(), 'menu button');
    assert.ok(!(await p.locator('.menubar').isVisible()), 'menu bar should be hidden');
    const tb = await p.locator('.toolbar').boundingBox(), vp = p.viewportSize();
    assert.ok(tb.width >= vp.width - 2 && tb.y > vp.height / 2, 'toolbar along the bottom ' + JSON.stringify(tb));
    assert.ok(!(await p.locator('.side').isVisible()), 'side panel should be hidden');
    assert.ok(await noSideScroll(p), 'page scrolled');
    for (const sel of ['.undo-btn', '.redo-btn', '.panels-btn']) {
      const r = await p.locator(sel).boundingBox();
      assert.ok(r && r.x + r.width <= vp.width && r.width >= 32 && r.height >= 32, sel + ' ' + JSON.stringify(r));
    }
  });

  await check('menu button drills into submenus and runs a command', async () => {
    await p.tap('.menu-btn');
    await p.locator('.menu-row', { hasText: /^Image/ }).tap();
    await p.locator('.menu-row', { hasText: 'Adjustments' }).tap();
    assert.equal(await p.locator('.menu-pop').count(), 1, 'submenus should replace the list, not stack');
    const r = await p.locator('.menu-pop').boundingBox(), vp = p.viewportSize();
    assert.ok(r.x >= 0 && r.x + r.width <= vp.width && r.y + Math.min(r.height, vp.height) <= vp.height + 1, 'menu off screen ' + JSON.stringify(r));
    await p.locator('.menu-back').tap();
    assert.ok(await p.locator('.menu-row', { hasText: 'Image Size' }).isVisible(), 'back to the Image menu');
    await p.locator('.menu-back').tap();
    await p.locator('.menu-row', { hasText: /^Image/ }).tap();
    await p.locator('.menu-row', { hasText: 'Adjustments' }).tap();
    await p.locator('.menu-row', { hasText: 'Curves' }).tap();
    await p.waitForSelector('.dlg');
    const ok = await p.locator('.dlg .btn.primary').boundingBox();
    assert.ok(ok.x + ok.width <= vp.width && ok.y + ok.height <= vp.height, 'dialog OK off screen');
    const fits = await ev(`(()=>{ const b=document.querySelector('.dlg-body'); return b.scrollWidth <= b.clientWidth + 1; })()`);
    assert.ok(fits, 'dialog content wider than the screen');
    await p.locator('.dlg .btn', { hasText: 'Cancel' }).tap();
  });

  await check('pinch zooms around the fingers and leaves the image untouched', async () => {
    const z0 = await ev(`${H}.view.zoom`), h0 = await ev(`${H}.app.doc.history.index`);
    const before = await ev(`${H}.view.toDoc(${cx - box.x}, ${cy - box.y})`);
    await touch('touchStart', [[cx - 30, cy]]); await p.waitForTimeout(30);
    await touch('touchStart', [[cx - 30, cy], [cx + 30, cy]]);
    for (let i = 1; i <= 10; i++) { await touch('touchMove', [[cx - 30 - i * 6, cy], [cx + 30 + i * 6, cy]]); await p.waitForTimeout(10); }
    await touch('touchEnd', []); await p.waitForTimeout(100);
    const z1 = await ev(`${H}.view.zoom`);
    assert.ok(Math.abs(z1 / z0 - 3) < 0.05, `zoom ${z0} -> ${z1}, expected 3x`);
    const after = await ev(`${H}.view.toDoc(${cx - box.x}, ${cy - box.y})`);
    assert.ok(Math.abs(after.x - before.x) < 1 && Math.abs(after.y - before.y) < 1, 'point under the fingers moved');
    assert.equal(await ev(`${H}.app.doc.history.index`), h0, 'pinch painted');
    await ev(`${H}.view.fit()`);
  });

  await check('two-finger drag pans', async () => {
    const x0 = await ev(`${H}.app.view.panX`), y0 = await ev(`${H}.app.view.panY`);
    await touch('touchStart', [[cx - 30, cy]]);
    await touch('touchStart', [[cx - 30, cy], [cx + 30, cy]]);
    for (let i = 1; i <= 5; i++) { await touch('touchMove', [[cx - 30 + i * 10, cy + i * 8], [cx + 30 + i * 10, cy + i * 8]]); await p.waitForTimeout(10); }
    await touch('touchEnd', []); await p.waitForTimeout(100);
    const x1 = await ev(`${H}.app.view.panX`), y1 = await ev(`${H}.app.view.panY`);
    assert.ok(Math.abs(x1 - x0 - 50) < 1 && Math.abs(y1 - y0 - 40) < 1, `pan ${x1 - x0}, ${y1 - y0}`);
    await ev(`${H}.view.fit()`);
  });

  await check('a stroke that turns into a pinch is taken back', async () => {
    const h0 = await ev(`${H}.app.doc.history.index`);
    await touch('touchStart', [[cx - 60, cy]]);
    for (let i = 1; i <= 4; i++) { await touch('touchMove', [[cx - 60 + i * 10, cy]]); await p.waitForTimeout(10); }
    await p.waitForTimeout(150);
    await touch('touchStart', [[cx - 20, cy], [cx + 60, cy]]);
    await touch('touchMove', [[cx - 30, cy], [cx + 70, cy]]);
    await touch('touchEnd', []); await p.waitForTimeout(100);
    assert.equal(await ev(`${H}.app.doc.history.index`), h0, 'stroke left in history');
    assert.equal(await ev(`${H}.app.doc.history.canRedo`), false, 'stroke left in redo');
    await ev(`${H}.view.fit()`);
  });

  const historyAt = (n) => p.waitForFunction(n => window.__halftone.app.doc.history.index === n, n, { timeout: 3000 }).catch(() => {});
  await check('one finger paints; the undo and redo buttons work', async () => {
    const h0 = await ev(`${H}.app.doc.history.index`);
    await touch('touchStart', [[cx - 60, cy + 30]]);
    for (let i = 1; i <= 8; i++) { await touch('touchMove', [[cx - 60 + i * 15, cy + 30]]); await p.waitForTimeout(10); }
    // let Chrome's gesture handling settle: a tap right after a fast emulated swipe can be taken as
    // "stop the fling" and never become a click (seen on CI's Chrome only)
    await touch('touchEnd', []); await p.waitForTimeout(600);
    assert.equal(await ev(`${H}.app.doc.history.index`), h0 + 1, 'stroke not recorded');
    // a tap's click can arrive a little after the touch on a busy machine: wait for it, don't sleep a fixed time
    await ev(`(() => { window.__taps = []; for (const t of ['pointerdown', 'pointerup', 'click', 'touchend']) addEventListener(t, e => __taps.push(t + ':' + (e.target.className?.baseVal ?? e.target.className)), true); })()`);
    await p.tap('.undo-btn'); await historyAt(h0);
    const why = await ev(`JSON.stringify({ index: ${H}.app.doc.history.index, steps: ${H}.app.doc.history.stack.map(c => c.label), undoDisabled: document.querySelector('.undo-btn').disabled, events: __taps })`);
    assert.equal(await ev(`${H}.app.doc.history.index`), h0, 'undo tap: ' + why);
    assert.ok(await p.locator('.undo-btn').isDisabled() === (h0 === 0));
    await p.tap('.redo-btn'); await historyAt(h0 + 1);
    assert.equal(await ev(`${H}.app.doc.history.index`), h0 + 1);
  });

  await check('a tap paints a dot', async () => {
    const h0 = await ev(`${H}.app.doc.history.index`);
    await touch('touchStart', [[cx, cy - 30]]); await touch('touchEnd', []); await p.waitForTimeout(100);
    assert.equal(await ev(`${H}.app.doc.history.index`), h0 + 1);
  });

  await check('panels slide in and close from the scrim', async () => {
    await p.tap('.panels-btn'); await p.waitForTimeout(300);
    const r = await p.locator('.side').boundingBox(), vp = p.viewportSize();
    assert.ok(r && r.x >= 0 && r.x + r.width <= vp.width + 1, 'panels not on screen ' + JSON.stringify(r));
    await p.locator('.layer-row', { hasText: 'Halftone' }).tap();
    assert.equal(await ev(`${H}.app.doc.active.name`), 'Halftone');
    await p.tap('.side-scrim', { position: { x: 10, y: 100 } }); await p.waitForTimeout(300);
    assert.ok(!(await p.locator('.side').isVisible()), 'panels still open');
    assert.ok(await noSideScroll(p), 'page scrolled');
  });

  await check('long-pressing a tool opens its group above the toolbar', async () => {
    const t = await p.locator('.tool-btn').nth(1).boundingBox();
    await touch('touchStart', [[t.x + 10, t.y + 10]]); await p.waitForTimeout(600); await touch('touchEnd', []); await p.waitForTimeout(100);
    const m = await p.locator('.menu-pop').boundingBox();
    assert.ok(m && m.y + m.height <= t.y + 1 && m.y >= 0, 'group menu ' + JSON.stringify(m));
    await p.locator('.menu-row', { hasText: 'Elliptical' }).tap();
    assert.equal(await ev(`${H}.app.toolId`), 'marqueeEllipse');
  });
  await ctx.close();
}

// ---------- phone sideways, tablet ----------
for (const [name, dev, phoneUi] of [['phone landscape', devices['Pixel 7 landscape'], true], ['tablet', devices['iPad Mini'], false]]) {
  const { ctx, p } = await open(dev);
  await p.evaluate(`${H}.demoDoc()`); await p.waitForTimeout(300);
  await check(`${name}: whole editor on screen, no page scroll`, async () => {
    assert.ok(await noSideScroll(p), 'page scrolled');
    const vp = p.viewportSize();
    for (const sel of ['.topbar', '.optionsbar', '.statusbar', '.view-canvas']) {
      const r = await p.locator(sel).boundingBox();
      assert.ok(r && r.y >= 0 && r.y + r.height <= vp.height + 1 && r.height > 0, sel + ' ' + JSON.stringify(r));
    }
    assert.equal(await p.locator('.menu-btn').isVisible(), phoneUi, 'menu button');
    assert.equal(await p.locator('.side').isVisible(), !phoneUi, 'side panel');
  });
  await ctx.close();
}

await check('no page errors', async () => assert.deepEqual(errs, []));
await b.close();
console.log(failed ? `${failed} mobile check(s) failed` : 'all mobile checks passed');
process.exit(failed ? 1 : 0);
