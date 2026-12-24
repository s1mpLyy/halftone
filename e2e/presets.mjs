// Presets: choosing ready-made looks, strength, replacing, selections, undo, saving your own and using them on another photo.
// Run against `vite preview`.
import { chromium, devices } from 'playwright-core';
import assert from 'node:assert/strict';

const URL_ = process.env.URL || 'http://localhost:4173/', SHOTS = process.env.SHOTS;
const b = await chromium.launch({ executablePath: process.env.CHROME || '/usr/bin/google-chrome', args: ['--no-sandbox'] });
let failed = 0;
const errs = [];
const check = async (name, fn) => {
  try { await fn(); console.log('ok  ', name); }
  catch (e) { failed++; console.log('FAIL', name, String(e.message || e).split('\n').slice(0, 6).join(' ')); }
};
async function open(device) {
  const ctx = await b.newContext(device);
  await ctx.addInitScript(() => localStorage.setItem('halftone.tips-seen', '1'));
  const p = await ctx.newPage();
  p.on('pageerror', e => errs.push('pageerror: ' + e.message));
  p.on('console', m => { if (m.type() === 'error') errs.push('console: ' + m.text()); });
  await p.goto(URL_);
  await p.waitForFunction(() => !!window.__halftone);
  return p;
}
const p = await open({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: SHOTS ? 2 : 1 });
const shot = async (page, name) => { if (SHOTS) { await page.waitForTimeout(200); await page.screenshot({ path: `${SHOTS}/${name}.png` }); } };
const sample = async (page, id, name) => {
  assert.ok(await page.evaluate(id => window.__halftone.openSample(id), id));
  await page.waitForFunction(n => window.__halftone.app.doc?.name === n, name);
  await page.evaluate(() => document.querySelectorAll('.toast').forEach(t => t.remove()));
};
const layers = () => p.evaluate(() => window.__halftone.app.doc.layers.map(l => l.name));
const steps = () => p.evaluate(() => window.__halftone.app.doc.history.stack.map(c => c.label));
/** Sum of all pixels of the picture, to see whether it changed. */
const sum = () => p.evaluate(() => { const H = window.__halftone, c = H.compositeNew(H.app.doc), d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data; let n = 0; for (let i = 0; i < d.length; i++) n = (n * 31 + d[i]) | 0; return n; });
const tile = (page, name) => page.locator('.pr-tile', { has: page.getByText(name, { exact: true }) });
const group = (page, name) => page.getByRole('tab', { name, exact: true });
const strength = v => p.locator('.dlg .slider input[type=range]').evaluate((i, v) => { i.value = v; i.dispatchEvent(new Event('input', { bubbles: true })); }, String(v));
const done = () => p.locator('.dlg .btn.primary').last().click();
let original;

await check('the Presets button waits for a photo', async () => {
  assert.ok(await p.locator('.top-presets').isDisabled());
  await sample(p, 'coffee', 'Coffee');
  original = await sum();
  await p.click('.top-presets');
  assert.deepEqual(await p.locator('.pr-group').allTextContents(), ['Yours', 'Everyday', 'Portrait', 'Film', 'Cinematic', 'Outdoors', 'Black & White']);
  assert.ok(await p.locator('.dlg .slider input[type=range]').isDisabled(), 'no strength without a look');
  await shot(p, '1-open');
});

await check('a look changes the photo, and strength changes how much', async () => {
  await tile(p, 'Vivid').click();
  const full = await sum(); assert.notEqual(full, original);
  await strength(200); assert.notEqual(await sum(), full);
  await strength(0); assert.notEqual(await sum(), full);
  await strength(100); assert.equal(await sum(), full);
  assert.deepEqual(await layers(), ['Background', 'Vivid: Curves', 'Vivid: Vibrance']);
  assert.deepEqual(await steps(), [], 'nothing in History until Done');
});

await check('another look takes the place of the last one, as one undo step', async () => {
  await strength(150);
  await group(p, 'Film').click();
  await tile(p, 'Faded Print').click();
  assert.equal(await p.locator('.dlg .slider input[type=range]').inputValue(), '100', 'a new look starts at full strength');
  await shot(p, '2-film');
  assert.ok((await layers()).slice(1).every(n => n.startsWith('Faded Print: ')));
  await done();
  assert.deepEqual(await steps(), ['Preset: Faded Print']);
  assert.equal(await p.evaluate(() => window.__halftone.app.doc.active.name), 'Background', 'the photo stays the active layer');
  await p.keyboard.press('Control+z');
  assert.equal(await sum(), original);
  await p.keyboard.press('Control+Shift+z');
  assert.notEqual(await sum(), original);
});

await check('opening it again shows the look in use; Preview hides it; Cancel puts everything back', async () => {
  const before = await sum();
  await p.click('.top-presets');
  assert.equal(await group(p, 'Film').getAttribute('aria-selected'), 'true');
  assert.equal(await tile(p, 'Faded Print').getAttribute('aria-pressed'), 'true');
  await p.locator('.dlg').getByText('Preview').click(); assert.equal(await sum(), original);
  await p.locator('.dlg').getByText('Preview').click(); assert.equal(await sum(), before);
  await p.locator('.dlg').getByText('Preview').click();
  await tile(p, 'Slide').click();
  assert.ok(await p.locator('.dlg input[type=checkbox]').isChecked(), 'choosing a look shows it');
  await p.keyboard.press('Escape');
  assert.equal(await p.locator('.dlg').count(), 0);
  assert.equal(await sum(), before);
  assert.equal((await steps()).length, 1);
});

await check('it works with the keyboard: Enter chooses, then Done', async () => {
  await p.click('.top-presets');
  await tile(p, 'Sunny Roll').focus();
  await p.keyboard.press('Enter');
  assert.equal(await p.locator('.dlg').count(), 1, 'Enter on a look should not close the panel');
  assert.equal(await tile(p, 'Sunny Roll').getAttribute('aria-pressed'), 'true');
  assert.ok(await tile(p, 'Sunny Roll').evaluate(e => e === document.activeElement), 'focus stays');
  await done();
});

await check('the look in use is still known after saving and opening the project', async () => {
  const mark = await p.evaluate(async () => {
    const H = window.__halftone, f = await H.IO.exportDoc(H.app.doc, 'halftone');
    const d = await H.PROJECT.deserialize(JSON.parse(await f.text()));
    return H.PRESETS.presetMark(d);
  });
  assert.deepEqual(mark, { id: 'sunny-roll', amount: 1 });
});

await check('settings can be saved, and an empty name is refused', async () => {
  await p.click('.mb-item >> text=Layer');
  await p.locator('.menu-row', { hasText: 'Save adjustments as preset' }).click();
  assert.equal(await p.locator('.dlg').count(), 2);
  await done(); assert.equal(await p.locator('.dlg').count(), 2, 'needs a name');
  await p.waitForFunction(() => document.activeElement?.getAttribute('aria-label') === 'Preset name');
  await p.keyboard.type('Cafe');
  await shot(p, '3-save');
  await p.keyboard.press('Enter');
  await p.waitForFunction(() => document.querySelectorAll('.dlg').length === 1);
  assert.equal(await tile(p, 'Cafe').getAttribute('aria-pressed'), 'true');
  await done();
});

await check('a saved preset works on another photo after a reload, and Escape closes only the top form', async () => {
  await p.evaluate(() => window.__halftone.app.docs.forEach(d => { d.dirty = false; }));
  await p.reload(); await p.waitForFunction(() => !!window.__halftone);
  await sample(p, 'cat', 'Cat');
  original = await sum();
  await p.click('.top-presets');
  await group(p, 'Yours').click();
  await tile(p, 'Cafe').click();
  assert.notEqual(await sum(), original);
  await shot(p, '4-yours');
  await p.getByRole('button', { name: 'Rename…' }).click();
  await p.keyboard.press('Escape');
  assert.equal(await p.locator('.dlg').count(), 1);
  await p.getByRole('button', { name: 'Rename…' }).click();
  await p.getByLabel('Preset name').fill('Corner Cafe');
  await done();
  await tile(p, 'Corner Cafe').waitFor();
  await p.getByRole('button', { name: 'Delete…' }).click();
  await p.locator('.dlg').last().getByRole('button', { name: 'Delete', exact: true }).click();
  await tile(p, 'Corner Cafe').waitFor({ state: 'detached' });
  assert.notEqual(await sum(), original, 'the photo keeps its look');
  await p.locator('.dlg').getByRole('button', { name: 'Cancel' }).click();
  assert.equal(await sum(), original);
});

await check('with a selection only that part changes, and the next look keeps to it', async () => {
  const outside = () => p.evaluate(() => { const H = window.__halftone, c = H.compositeNew(H.app.doc); return [...c.getContext('2d').getImageData(5, 5, 1, 1).data, ...c.getContext('2d').getImageData(200, 150, 1, 1).data]; });
  const a = await outside();
  await p.evaluate(() => { const H = window.__halftone, d = H.app.doc, m = document.createElement('canvas'); m.width = d.w; m.height = d.h; m.getContext('2d').fillRect(100, 100, 200, 100); d.setSelection(m); });
  await p.click('.top-presets');
  await group(p, 'Black & White').click();
  await p.locator('.pr-tile').nth(1).click();
  await done();
  await p.evaluate(() => window.__halftone.A.deselect());
  const c = await outside();
  assert.deepEqual(c.slice(0, 4), a.slice(0, 4)); assert.notDeepEqual(c.slice(4), a.slice(4));
  await p.click('.top-presets');
  await p.locator('.pr-tile').nth(2).click();
  await done();
  const e = await outside();
  assert.deepEqual(e.slice(0, 4), a.slice(0, 4)); assert.notDeepEqual(e.slice(4), a.slice(4));
});

await check('when the browser refuses to store a preset, it says so and nothing changes', async () => {
  await p.evaluate(() => { Storage.prototype.setItem = () => { throw new DOMException('full', 'QuotaExceededError'); }; });
  await p.click('.top-presets');
  await group(p, 'Yours').click();
  await tile(p, 'Save current…').click();
  await p.getByLabel('Preset name').fill('Nope');
  await done();
  await p.waitForSelector('.toast.error');
  assert.match(await p.locator('.toast.error').last().textContent(), /couldn’t be saved/);
  await p.keyboard.press('Escape'); await p.keyboard.press('Escape');
  assert.equal(await p.locator('.dlg').count(), 0);
});

for (const name of ['iPhone 13', 'iPhone 13 landscape']) await check(`${name}: the panel fits, and the whole photo is in sight while it is open`, async () => {
  const m = await open(devices[name]), at = () => m.evaluate(() => ({ ...window.__halftone.app.view }));
  await sample(m, 'coffee', 'Coffee');
  const old = await at();
  await m.tap('.top-presets');
  await m.waitForSelector('.pr-tile canvas');
  await tile(m, 'Vivid').tap();
  await shot(m, name.replaceAll(' ', '-'));
  const vp = m.viewportSize(), r = await m.locator('.dlg').boundingBox();
  assert.ok(r.x >= 0 && r.x + r.width <= vp.width + 1 && r.y + r.height <= vp.height + 1, JSON.stringify(r));
  const photo = await m.evaluate(() => {
    const { app, view } = window.__halftone, c = document.querySelector('.view-canvas').getBoundingClientRect(), a = view.toScreen(0, 0), z = view.toScreen(app.doc.w, app.doc.h);
    return { left: c.left + a.x, top: c.top + a.y, right: c.left + z.x, bottom: c.top + z.y, ruler: c.top };
  });
  assert.ok(photo.left >= 0 && photo.top >= photo.ruler && (photo.right <= r.x || photo.bottom <= r.y), 'the panel covers the photo: ' + JSON.stringify({ photo, r }));
  assert.ok((photo.right - photo.left) * (photo.bottom - photo.top) > vp.width * vp.height * 0.1, 'the photo is too small: ' + JSON.stringify(photo));
  for (const s of ['.dlg .btn.primary', '.dlg .slider input[type=range]', '.pr-tile.on']) { const q = await m.locator(s).boundingBox(); assert.ok(q.y >= r.y && q.y + q.height <= vp.height && q.x + q.width <= vp.width, s + JSON.stringify(q)); }
  assert.ok(await m.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await m.locator('.dlg .btn.primary').tap();
  assert.deepEqual(await at(), old, 'the photo goes back to where it was');
});

if (errs.length) { failed++; console.log('page errors:\n' + errs.join('\n')); }
await b.close();
console.log(failed ? `${failed} preset checks failed` : 'all preset checks passed');
process.exitCode = failed ? 1 : 0;
