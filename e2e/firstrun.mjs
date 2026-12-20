// First minute in Halftone: sample images on the start screen, the one-time tips card and the
// plain-language error messages for failed opens, pastes and exports. Run against `vite preview`.
import { chromium } from 'playwright-core';
import assert from 'node:assert/strict';

const URL_ = process.env.URL || 'http://localhost:4173/';
const b = await chromium.launch({ executablePath: process.env.CHROME || '/usr/bin/google-chrome', args: ['--no-sandbox'] });
const ctx = await b.newContext({ viewport: { width: 1280, height: 800 } });
const p = await ctx.newPage();
const errs = [];
p.on('pageerror', e => errs.push('pageerror: ' + e.message));
await p.goto(URL_);
await p.waitForFunction(() => !!window.__halftone);
const H = 'window.__halftone';
let failed = 0;
const check = async (name, fn) => {
  try { await fn(); console.log('ok  ', name); }
  catch (e) { failed++; console.log('FAIL', name, String(e.message || e).split('\n')[0]); }
};
const errorToasts = () => p.evaluate(() => [...document.querySelectorAll('.toast.error')].map(t => t.textContent));
const clearToasts = () => p.evaluate(() => document.querySelectorAll('.toast').forEach(t => t.remove()));

await check('start screen shows every sample, with loaded thumbnails', async () => {
  const ids = await p.$$eval('.welcome .sample', bs => bs.map(b => b.dataset.sample));
  assert.deepEqual(ids, ['poster', 'portrait', 'coffee', 'cat', 'launch']);
  await p.waitForFunction(() => [...document.querySelectorAll('.sample img')].every(i => i.complete && i.naturalWidth > 0), null, { timeout: 5000 });
});

await check('no tips card before an image is open', async () => {
  assert.equal(await p.locator('.tips').count(), 0);
});

await check('a photo sample opens as a clean one-layer document with a tip', async () => {
  await p.click('.sample[data-sample=portrait]');
  await p.waitForFunction(() => window.__halftone.app.doc?.name === 'Portrait', null, { timeout: 5000 });
  const d = await p.evaluate(`({ w: ${H}.app.doc.w, h: ${H}.app.doc.h, n: ${H}.app.doc.all().length, dirty: ${H}.app.doc.dirty })`);
  assert.deepEqual(d, { w: 512, h: 512, n: 1, dirty: false });
  assert.ok(await p.evaluate(() => [...document.querySelectorAll('.toast')].some(t => /Remove background/.test(t.textContent))), 'no tip toast');
});

await check('tips card shows on the first open and "Got it" dismisses it for good', async () => {
  await p.waitForSelector('.tips', { timeout: 2000 });
  assert.match(await p.textContent('.tips'), /Ctrl\+Z/);
  await p.click('.tips >> text=Got it');
  assert.equal(await p.locator('.tips').count(), 0);
  assert.equal(await p.evaluate(() => localStorage.getItem('halftone.tips-seen')), '1');
  await p.evaluate(`${H}.app.docs.forEach(d => d.dirty = false)`);
  await p.reload(); await p.waitForFunction(() => !!window.__halftone);
  await p.click('.sample[data-sample=coffee]');
  await p.waitForFunction(() => window.__halftone.app.doc?.name === 'Coffee', null, { timeout: 5000 });
  await p.waitForTimeout(200);
  assert.equal(await p.locator('.tips').count(), 0, 'tips came back after dismissing');
});

await check('Help › Getting started tips brings the card back; × closes it', async () => {
  await p.click('.mb-item >> text=Help');
  await p.click('.menu-row >> text=Getting started tips');
  await p.waitForSelector('.tips', { timeout: 2000 });
  await p.click('.tips [aria-label="Close tips"]');
  assert.equal(await p.locator('.tips').count(), 0);
});

await check('every sample opens', async () => {
  for (const id of ['poster', 'cat', 'launch']) {
    const before = await p.evaluate(`${H}.app.docs.length`);
    assert.ok(await p.evaluate(`${H}.openSample('${id}')`), id);
    assert.equal(await p.evaluate(`${H}.app.docs.length`), before + 1, id);
  }
});

const openBytes = async (name, bytes) => {
  await clearToasts();
  const n = await p.evaluate(async ([name, bytes]) => {
    const orig = console.error; console.error = () => {};
    try { return (await window.__halftone.IO.openFiles([new File([new Uint8Array(bytes)], name)])).length; } finally { console.error = orig; }
  }, [name, bytes]);
  assert.equal(n, 0, name + ' should not open');
  const t = await errorToasts();
  assert.equal(t.length, 1, JSON.stringify(t));
  return t[0];
};
const ascii = s => [...s].map(c => c.charCodeAt(0));

await check('open errors say what went wrong and what to do', async () => {
  assert.match(await openBytes('IMG_0042.HEIC', ascii('\0\0\0\x18ftypheic\0\0\0\0mif1')), /HEIC photos .* Most Compatible/);
  assert.match(await openBytes('photo.jpg', ascii('\0\0\0\x18ftypheic\0\0\0\0')), /HEIC/);
  assert.match(await openBytes('DSC_0001.NEF', ascii('MM\0*garbage')), /Camera RAW/);
  assert.match(await openBytes('empty.png', []), /empty/);
  assert.match(await openBytes('broken.png', ascii('not really a png')), /damaged, or isn’t really a PNG/);
  assert.match(await openBytes('notes.txt', ascii('hello')), /\.txt files aren’t supported/);
  assert.match(await openBytes('bad.halftone', ascii('{nope')), /isn’t a Halftone project/);
});

await check('error toasts stay readable and close on click', async () => {
  await openBytes('broken.png', ascii('xx'));
  await p.waitForTimeout(3800); // info toasts are gone by now
  assert.equal((await errorToasts()).length, 1, 'error toast vanished too soon');
  await p.click('.toast.error');
  await p.waitForFunction(() => !document.querySelector('.toast.error'), null, { timeout: 2000 });
});

await check('a failed paste explains itself', async () => {
  await clearToasts();
  await p.evaluate(async () => { const o = console.error; console.error = () => {}; try { await window.__halftone.IO.pasteBlob(new Blob([new Uint8Array([1, 2, 3])], { type: 'image/png' })); } finally { console.error = o; } });
  assert.match((await errorToasts())[0] || '', /Couldn’t paste/);
});

await check('a failed export says why, keeps the dialog open and returns null', async () => {
  await clearToasts();
  const r = await p.evaluate(async () => {
    const proto = HTMLCanvasElement.prototype, orig = proto.toBlob, oc = console.error;
    proto.toBlob = function (cb) { cb(null); }; console.error = () => {};
    try { return await window.__halftone.IO.saveAs(window.__halftone.app.doc, 'png'); } finally { proto.toBlob = orig; console.error = oc; }
  });
  assert.equal(r, null);
  assert.match((await errorToasts())[0] || '', /^Couldn’t export .* as PNG\. .*smaller Scale/);
});

await check('closing every image brings the start screen back without the tips card', async () => {
  await p.evaluate(`${H}.showTips()`);
  await p.evaluate(`${H}.app.docs.forEach(d => d.dirty = false); while (${H}.app.docs.length) ${H}.A.closeDoc(${H}.app.docs[0])`);
  assert.ok(await p.isVisible('.welcome'));
  assert.equal(await p.locator('.tips').count(), 0);
});

await check('samples open offline from the service worker cache', async () => {
  await p.evaluate(`navigator.serviceWorker.ready.then(() => navigator.serviceWorker.controller || new Promise(r => navigator.serviceWorker.addEventListener('controllerchange', r, { once: true })))`);
  await ctx.setOffline(true);
  try {
    await p.reload(); await p.waitForFunction(() => !!window.__halftone);
    assert.ok(await p.evaluate(`${H}.openSample('cat')`));
    assert.equal(await p.evaluate(`${H}.app.doc.w`), 451);
  } finally { await ctx.setOffline(false); }
});

if (errs.length) { failed++; console.log('page errors:\n' + errs.join('\n')); }
await b.close();
console.log(failed ? `${failed} first-run checks failed` : 'all first-run checks passed');
process.exitCode = failed ? 1 : 0;
