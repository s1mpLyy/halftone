// Browser round trip for PSD text layers and layer effects, run against `vite preview`.
// Builds a doc in the real app, saves it as PSD, checks the bytes with ag-psd in Node,
// reopens the PSD in the app and compares the editable data and the rendered pixels.
import { chromium } from 'playwright-core';
import { readPsd, writePsd } from 'ag-psd';
import assert from 'node:assert/strict';

const b = await chromium.launch({ executablePath: process.env.CHROME || '/usr/bin/google-chrome', args: ['--no-sandbox'] });
const p = await b.newPage({ viewport: { width: 1280, height: 800 } });
await p.addInitScript(() => { try { localStorage.setItem('halftone.tips-seen', '1'); } catch {} }); // the first-run tips card is checked in its own context
const errs = [];
p.on('pageerror', e => errs.push(e.message));
await p.goto(process.env.URL || 'http://localhost:4173/');
await p.waitForFunction(() => !!window.__halftone);

const STYLES = {
  dropShadow: { enabled: true, color: '#102030', opacity: 0.6, angle: 135, distance: 9, size: 14 },
  stroke: { enabled: true, color: '#ff0000', opacity: 0.9, size: 4, position: 'outside' },
  outerGlow: { enabled: false, color: '#ffee00', opacity: 0.5, size: 12 },
  innerGlow: { enabled: true, color: '#00ff88', opacity: 0.4, size: 7 },
  bevel: { enabled: true, size: 6, depth: 150, angle: 60, highlight: '#ffffff', shadow: '#202020', opacity: 0.7 },
  colorOverlay: { enabled: true, color: '#3366cc', opacity: 0.25 },
};
// tiny 2x2 tile, written as base64 RGBA the way Halftone stores patterns
const PATTERN = { id: 'e2e-tile', name: 'E2E tile', w: 2, h: 2, data: Buffer.from([255, 0, 0, 255, 0, 0, 255, 255, 0, 255, 0, 255, 255, 255, 0, 255]).toString('base64') };
const BOX_STYLES = {
  dropShadow: STYLES.dropShadow, stroke: { ...STYLES.stroke, position: 'center' },
  innerShadow: { enabled: true, color: '#400000', opacity: 0.55, angle: 45, distance: 6, size: 9 },
  satin: { enabled: true, color: '#002244', opacity: 0.35, angle: 19, distance: 11, size: 14, invert: false },
  gradientOverlay: { enabled: true, opacity: 0.5, style: 'linear', angle: 30, scale: 100, reverse: false, stops: [{ pos: 0, color: '#ff0000', opacity: 1 }, { pos: 0.5, color: '#00ff00', opacity: 0.5 }, { pos: 1, color: '#0000ff', opacity: 1 }] },
  patternOverlay: { enabled: true, opacity: 0.3, scale: 400, pattern: PATTERN },
};
const GROUP_STYLES = {
  dropShadow: { enabled: true, color: '#000000', opacity: 0.8, angle: 90, distance: 12, size: 6 },
  innerShadow: { enabled: true, color: '#000000', opacity: 0.6, angle: 120, distance: 5, size: 4 },
};
const TEXTS = [
  { text: 'Halftone\nround trip', font: 'Arial', size: 48, color: '#c03020', bold: true, italic: false, align: 'left', x: 40, y: 30, lineHeight: 1.2, letterSpacing: 0 },
  { text: 'Centred', font: 'Georgia', size: 36, color: '#204080', bold: false, italic: true, align: 'center', x: 300, y: 220, lineHeight: 1.5, letterSpacing: 3.6 },
  { text: 'HHH', font: 'Arial', size: 60, color: '#000000', bold: false, italic: false, align: 'right', x: 560, y: 300, lineHeight: 1.2, letterSpacing: 0 },
];

const res = await p.evaluate(async ({ STYLES, TEXTS, BOX_STYLES, GROUP_STYLES }) => {
  const H = window.__halftone;
  const c = document.createElement('canvas'); c.width = 600; c.height = 400;
  const x = c.getContext('2d'); x.fillStyle = '#eeeeee'; x.fillRect(0, 0, 600, 400);
  H.IO.newFromCanvas(c, 'psd-rt');
  const doc = H.app.doc;
  const layers = TEXTS.map((t, i) => {
    const l = H.newLayer('text', doc.w, doc.h, 'Text ' + i);
    l.text = { ...t };
    H.refreshVector(l, doc.w, doc.h);
    doc.layers.push(l);
    return l;
  });
  layers[0].styles = structuredClone(STYLES);
  const shape = H.newLayer('raster', doc.w, doc.h, 'Box');
  const sx = shape.canvas.getContext('2d'); sx.fillStyle = '#44aa44'; sx.fillRect(380, 40, 160, 120);
  shape.styles = structuredClone(BOX_STYLES);
  doc.layers.push(shape);
  const g = H.newLayer('group', 1, 1, 'FX group'), inG = H.newLayer('raster', doc.w, doc.h, 'In FX group');
  { const gx = inG.canvas.getContext('2d'); gx.fillStyle = '#ffaa00'; gx.beginPath(); gx.arc(120, 330, 40, 0, 7); gx.fill(); }
  g.children = [inG]; g.styles = structuredClone(GROUP_STYLES);
  doc.layers.push(g);
  const cb = H.newLayer('adjustment', 1, 1, 'Color Balance');
  cb.adjust = { type: 'colorBalance', params: { sCR: 12, sMG: -8, sYB: 5, mCR: 20, mMG: -15, mYB: 10, hCR: -6, hMG: 9, hYB: -12 } };
  doc.layers.push(cb);
  const bw = H.newLayer('adjustment', 1, 1, 'Black & White');
  bw.adjust = { type: 'blackWhite', params: { reds: 55, yellows: 70, greens: 30, cyans: 65, blues: 25, magentas: 90 } };
  doc.layers.push(bw);

  // Where does the browser actually draw the baseline of "HHH"? Bottom of the ink of a capital H.
  const ink = layers[2].canvas.getContext('2d').getImageData(0, 0, doc.w, doc.h).data;
  let bottom = -1;
  for (let y = doc.h - 1; y >= 0 && bottom < 0; y--) for (let xx = 0; xx < doc.w; xx++) if (ink[(y * doc.w + xx) * 4 + 3] > 128) { bottom = y + 1; break; }

  const before = H.compositeNew(doc).getContext('2d').getImageData(0, 0, doc.w, doc.h).data;
  const w = H.PSD.writePSDFile(doc);
  const bytes = Array.from(new Uint8Array(w.data));
  const r = H.PSD.readPSDFile(w.data, 'rt.psd');
  const d2 = r.doc;
  const after = H.compositeNew(d2).getContext('2d').getImageData(0, 0, d2.w, d2.h).data;
  let diff = 0;
  for (let i = 0; i < before.length; i++) diff += Math.abs(before[i] - after[i]);

  // Edit a reopened text layer: it must re-render from the PSD data in the same place.
  const t0 = d2.layers.find(l => l.name === 'Text 0');
  const pxBefore = H.compositeNew(d2).getContext('2d').getImageData(0, 0, d2.w, d2.h).data;
  H.refreshVector(t0, d2.w, d2.h);
  const pxAfter = H.compositeNew(d2).getContext('2d').getImageData(0, 0, d2.w, d2.h).data;
  let editDiff = 0;
  for (let i = 0; i < pxBefore.length; i++) editDiff += Math.abs(pxBefore[i] - pxAfter[i]);

  return {
    bytes, writeWarnings: w.warnings, readWarnings: r.warnings, bottom,
    meanDiff: diff / before.length, editDiff: editDiff / pxBefore.length,
    layers: d2.layers.map(l => ({ name: l.name, kind: l.kind, text: l.text, styles: l.styles, adjust: l.adjust, children: l.children.length })),
  };
}, { STYLES, TEXTS, BOX_STYLES, GROUP_STYLES });

const ok = (name, fn) => { try { fn(); console.log('ok  ', name); } catch (e) { errs.push(name + ': ' + e.message); console.log('FAIL', name, e.message); } };

// Use external PSD blend names rather than Halftone's exporter so unsupported
// modes actually appear in the input bytes.
const unsupportedModes = ['vivid light', 'hard mix', 'subtract', 'divide', 'linear burn', 'dissolve'];
const blendFixture = writePsd({
  width: 8, height: 8,
  imageData: { width: 8, height: 8, data: new Uint8ClampedArray(8 * 8 * 4) },
  children: [
    ...unsupportedModes.map(blendMode => ({ name: blendMode, blendMode })),
    { name: 'repeat', blendMode: 'vivid light' },
    { name: 'Normal', blendMode: 'normal' },
    { name: 'Multiply', blendMode: 'multiply' },
    { name: 'Linear Dodge', blendMode: 'linear dodge' },
    { name: 'Pass Through', blendMode: 'pass through', children: [{ name: 'Child' }] },
  ],
}, { generateThumbnail: false, noBackground: true });
const blendImport = await p.evaluate(bytes => {
  const { doc, warnings } = window.__halftone.PSD.readPSDFile(Uint8Array.from(bytes).buffer, 'blends.psd');
  return { layers: Object.fromEntries(doc.layers.map(l => [l.name, l.blend])), warnings };
}, Array.from(new Uint8Array(blendFixture)));
ok('unsupported PSD blends fall back to Normal with one warning per mode', () => {
  for (const mode of unsupportedModes) {
    assert.equal(blendImport.layers[mode], 'source-over', mode);
    const warnings = blendImport.warnings.filter(w => w.toLowerCase().includes(mode));
    assert.equal(warnings.length, 1, mode);
    assert.match(warnings[0], /Normal/);
  }
  assert.equal(blendImport.warnings.length, unsupportedModes.length);
});
ok('supported and pass-through PSD blends do not warn', () => {
  assert.equal(blendImport.layers.Normal, 'source-over');
  assert.equal(blendImport.layers.Multiply, 'multiply');
  assert.equal(blendImport.layers['Linear Dodge'], 'lighter');
  assert.equal(blendImport.layers['Pass Through'], 'source-over');
  assert.ok(!blendImport.warnings.some(w => /multiply|linear dodge|pass through/i.test(w)));
});

ok('no warnings on write or read', () => { assert.deepEqual(res.writeWarnings, []); assert.deepEqual(res.readWarnings, []); });
ok('text layers reopen as editable text', () => {
  for (let i = 0; i < TEXTS.length; i++) {
    const l = res.layers.find(l => l.name === 'Text ' + i);
    assert.equal(l.kind, 'text');
    assert.deepEqual(l.text, TEXTS[i]);
  }
});
ok('layer effects reopen as editable styles', () => {
  assert.deepEqual(res.layers.find(l => l.name === 'Text 0').styles, STYLES);
  assert.deepEqual(res.layers.find(l => l.name === 'Box').styles, BOX_STYLES);
});
ok('group effects reopen on the group', () => {
  const g = res.layers.find(l => l.name === 'FX group');
  assert.equal(g.kind, 'group'); assert.equal(g.children, 1);
  assert.deepEqual(g.styles, GROUP_STYLES);
});
const CB = { type: 'colorBalance', params: { sCR: 12, sMG: -8, sYB: 5, mCR: 20, mMG: -15, mYB: 10, hCR: -6, hMG: 9, hYB: -12 } };
const BW = { type: 'blackWhite', params: { reds: 55, yellows: 70, greens: 30, cyans: 65, blues: 25, magentas: 90 } };
ok('color balance and black & white adjustments reopen', () => {
  assert.deepEqual(res.layers.find(l => l.name === 'Color Balance').adjust, CB);
  assert.deepEqual(res.layers.find(l => l.name === 'Black & White').adjust, BW);
});
ok('rendered pixels match after the round trip', () => assert.ok(res.meanDiff < 0.5, 'mean channel diff ' + res.meanDiff));
ok('editing reopened text redraws it in place', () => assert.ok(res.editDiff < 0.5, 'mean channel diff ' + res.editDiff));

// Independent check of the file itself, as Photoshop would see it.
const psd = readPsd(new Uint8Array(res.bytes).buffer, { skipLayerImageData: true, skipCompositeImageData: true, skipThumbnail: true });
const L = n => psd.children.find(l => l.name === n);
ok('PSD holds real text data', () => {
  assert.equal(L('Text 0').text.text.replace(/\r/g, '\n'), 'Halftone\nround trip');
  assert.equal(L('Text 0').text.style.font.name, 'Arial-BoldMT');
  assert.equal(L('Text 1').text.style.font.name, 'Georgia-Italic');
  assert.equal(L('Text 1').text.paragraphStyle.justification, 'center');
  assert.equal(L('Text 1').text.style.tracking, 100);
  assert.equal(L('Text 2').text.paragraphStyle.justification, 'right');
});
ok('PSD text origin sits on the drawn baseline', () => {
  const ty = L('Text 2').text.transform[5];
  assert.ok(Math.abs(ty - res.bottom) <= 1.5, `baseline ${ty} vs ink bottom ${res.bottom}`);
});
ok('PSD holds real layer effects', () => {
  const fx = L('Text 0').effects;
  assert.equal(fx.dropShadow[0].distance.value, 9);
  assert.equal(fx.stroke[0].size.value, 4);
  assert.equal(fx.outerGlow.enabled, false);
  assert.equal(fx.bevel.strength, 150);
  assert.equal(fx.solidFill[0].opacity, 0.25);
  const bx = L('Box').effects;
  assert.equal(bx.innerShadow[0].distance.value, 6);
  assert.equal(bx.satin.size.value, 14);
  assert.equal(bx.gradientOverlay[0].gradient.colorStops.length, 3);
  assert.equal(bx.patternOverlay.pattern.id, 'e2e-tile');
  assert.equal(L('FX group').effects.dropShadow[0].distance.value, 12);
});
ok('PSD holds the pattern once, pixels intact', () => {
  assert.equal(psd.patterns.length, 1);
  assert.deepEqual(Array.from(psd.patterns[0].data), Array.from(Buffer.from(PATTERN.data, 'base64')));
});

// What each new effect actually draws, probed at known pixels.
const probe = await p.evaluate(() => {
  const H = window.__halftone;
  const c = document.createElement('canvas'); c.width = 200; c.height = 200;
  H.IO.newFromCanvas(c, 'fx-probe');
  const doc = H.app.doc;
  const px = (cv, x, y) => Array.from(cv.getContext('2d').getImageData(x, y, 1, 1).data);
  const square = (name, color = '#ffffff') => { const l = H.newLayer('raster', doc.w, doc.h, name); const x = l.canvas.getContext('2d'); x.fillStyle = color; x.fillRect(50, 50, 100, 100); return l; };
  const out = {};
  const sq = square('sq');
  sq.styles = { innerShadow: { enabled: true, color: '#000000', opacity: 1, angle: 120, distance: 10, size: 0 } };
  let r = H.RENDER.renderLayerAlone(doc, sq);
  out.innerShadow = { topLeft: px(r, 53, 53), bottomRight: px(r, 146, 146), centre: px(r, 100, 100) };
  sq.styles = { gradientOverlay: { enabled: true, opacity: 1, style: 'linear', angle: 0, scale: 100, reverse: false, stops: [{ pos: 0, color: '#000000', opacity: 1 }, { pos: 1, color: '#ffffff', opacity: 1 }] } };
  r = H.RENDER.renderLayerAlone(doc, sq);
  out.gradient = { left: px(r, 51, 100), right: px(r, 148, 100), outside: px(r, 20, 100) };
  sq.styles = { patternOverlay: { enabled: true, opacity: 1, scale: 100, pattern: { id: 'p', name: 'p', w: 2, h: 1, data: btoa(String.fromCharCode(0, 0, 0, 255, 255, 255, 255, 255)) } } };
  r = H.RENDER.renderLayerAlone(doc, sq);
  out.pattern = [px(r, 60, 60), px(r, 61, 60), px(r, 62, 61)];
  sq.styles = { satin: { enabled: true, color: '#000000', opacity: 1, angle: 0, distance: 20, size: 0, invert: false } };
  r = H.RENDER.renderLayerAlone(doc, sq);
  out.satin = { edge: px(r, 55, 100), centre: px(r, 100, 100) };
  sq.styles = null;
  const g = H.newLayer('group', 1, 1, 'G'); g.children = [square('in group', '#ff0000')];
  g.styles = { dropShadow: { enabled: true, color: '#0000ff', opacity: 1, angle: 90, distance: 20, size: 0 } };
  doc.layers.push(g);
  let comp = H.compositeNew(doc);
  out.group = { below: px(comp, 100, 160), inside: px(comp, 100, 100) };
  // editing the child moves the group's shadow
  g.children[0].x = 20; H.DOCM.bump(g.children[0]);
  comp = H.compositeNew(doc);
  out.groupMoved = { below: px(comp, 160, 160), oldShadowGone: px(comp, 55, 160) };
  return out;
});
const dark = v => v[0] < 60 && v[1] < 60 && v[2] < 60, light = v => v[0] > 200 && v[1] > 200 && v[2] > 200;
ok('inner shadow falls on the edge facing the light', () => { assert.ok(dark(probe.innerShadow.topLeft) && light(probe.innerShadow.bottomRight) && light(probe.innerShadow.centre), JSON.stringify(probe.innerShadow)); });
ok('gradient overlay runs across the layer only', () => { assert.ok(dark(probe.gradient.left) && light(probe.gradient.right) && probe.gradient.outside[3] === 0, JSON.stringify(probe.gradient)); });
ok('pattern overlay tiles the pattern', () => { const [a, b, c] = probe.pattern; assert.ok(dark(a) !== dark(b) && dark(a) === dark(c), JSON.stringify(probe.pattern)); });
ok('satin shades the shape inside its edges', () => { assert.ok(dark(probe.satin.edge) && light(probe.satin.centre), JSON.stringify(probe.satin)); });
ok('group drop shadow is drawn', () => { assert.deepEqual(probe.group.below.slice(0, 3), [0, 0, 255]); assert.deepEqual(probe.group.inside.slice(0, 3), [255, 0, 0]); });
ok('group shadow follows its children', () => { assert.deepEqual(probe.groupMoved.below.slice(0, 3), [0, 0, 255]); assert.ok(probe.groupMoved.oldShadowGone[2] < 200, JSON.stringify(probe.groupMoved)); });

// PSB (large document) files open like PSD, and ones larger than a browser canvas are refused.
const psbBytes = new Uint8Array(writePsd({ width: 40, height: 30 }, { psb: true }));
const psb = await p.evaluate(async bytes => {
  const H = window.__halftone;
  const n0 = H.app.docs.length;
  await H.IO.openFiles([new File([new Uint8Array(bytes)], 'small.psb')]);
  const d = H.app.doc;
  const out = { added: H.app.docs.length - n0, w: d.w, h: d.h, name: d.name, file: d.fileHandleName };
  const head = new Uint8Array(26);
  head.set([0x38, 0x42, 0x50, 0x53], 0);            // 8BPS
  const v = new DataView(head.buffer);
  v.setUint16(4, 2); v.setUint16(12, 3);            // PSB version, RGB
  v.setUint32(14, 40000); v.setUint32(18, 40000);   // height, width
  head[22] = 8; head[23] = 3;
  try { H.PSD.readPSDFile(head.buffer, 'huge.psb'); out.big = ''; } catch (e) { out.big = e.message; }
  out.bigShown = await H.IO.describeOpenError(new Blob([head]), 'huge.psb', new Error(out.big));
  return out;
}, Array.from(psbBytes));
ok('PSB files open as documents', () => {
  assert.equal(psb.added, 1); assert.equal(psb.w, 40); assert.equal(psb.h, 30);
  assert.equal(psb.name, 'small'); assert.equal(psb.file, 'small.psb');
});
ok('oversized PSB reports the browser size limit', () => assert.match(psb.bigShown, /larger than the browser can hold/));
// Settings Halftone can't represent come back as warnings on import.
const adjBytes = new Uint8Array(writePsd({
  width: 20, height: 10,
  children: [
    { name: 'cb', adjustment: { type: 'color balance', shadows: { cyanRed: 10, magentaGreen: 0, yellowBlue: -5 }, midtones: { cyanRed: 0, magentaGreen: 0, yellowBlue: 0 }, highlights: { cyanRed: 0, magentaGreen: 0, yellowBlue: 0 }, preserveLuminosity: false } },
    { name: 'bw', adjustment: { type: 'black & white', reds: 40, yellows: 60, greens: 40, cyans: 60, blues: 20, magentas: 80, useTint: true } },
  ],
}));
const adj = await p.evaluate(bytes => {
  const H = window.__halftone;
  const r = H.PSD.readPSDFile(new Uint8Array(bytes).buffer, 'adjust.psd');
  return { warnings: r.warnings, layers: r.doc.layers.map(l => ({ name: l.name, adjust: l.adjust })) };
}, Array.from(adjBytes));
ok('color balance and black & white keep their values on import', () => {
  assert.equal(adj.layers[0].adjust.type, 'colorBalance');
  assert.equal(adj.layers[0].adjust.params.sCR, 10);
  assert.equal(adj.layers[0].adjust.params.sYB, -5);
  assert.equal(adj.layers[1].adjust.type, 'blackWhite');
  assert.equal(adj.layers[1].adjust.params.reds, 40);
  assert.equal(adj.layers[1].adjust.params.magentas, 80);
});
ok('unmappable color balance and black & white settings warn', () => {
  assert.equal(adj.warnings.length, 2, JSON.stringify(adj.warnings));
  assert.match(adj.warnings[0], /preserve luminosity/i);
  assert.match(adj.warnings[1], /tint/i);
});

console.log(errs.length ? 'ERRORS:\n' + errs.join('\n') : 'ERRORS:');
await b.close();
process.exit(errs.length ? 1 : 0);
