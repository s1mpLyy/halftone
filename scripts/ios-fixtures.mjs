// Writes the reference results that the Swift engine in ios/HalftoneCore is tested against, made with the web editor.
// Usage: npm run build && npx vite preview --port 4173 &  then  CHROME=... node --experimental-strip-types scripts/ios-fixtures.mjs
import { writeFileSync } from 'node:fs';
import { openPage } from '../e2e/lib.mjs';
import { applyFilter, FILTERS } from '../src/ops/filters.ts';

const DIR = new URL('../ios/HalftoneCore/Tests/HalftoneCoreTests/Fixtures/', import.meta.url);
const W = 48, H = 36;
const b64 = a => Buffer.from(a).toString('base64');

// a picture with smooth tones, hard edges and partial transparency
const picture = new Uint8ClampedArray(W * H * 4);
for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
  const i = (y * W + x) * 4;
  picture[i] = x * 4; picture[i + 1] = y * 5; picture[i + 2] = (x * 7 + y * 3) % 256;
  picture[i + 3] = x < 8 ? 0 : x < 24 ? (x - 8) * 16 : 255;
  if ((x >> 3) + (y >> 3) & 1 && y > 24) { picture[i] = 255 - picture[i]; picture[i + 1] = 200; }
}
const values = { radius: 3, angle: 30, distance: 9, amount: 80, size: 5, wavelength: 20, amplitude: 4, threshold: 2 };
const filters = FILTERS.filter(f => f.type !== 'noise').map(f => {
  const P = Object.fromEntries(f.params.map(p => [p.key, Math.min(p.max, Math.max(p.min, values[p.key] ?? p.def))]));
  const data = new Uint8ClampedArray(picture);
  applyFilter(f.type, P, { data, width: W, height: H });
  return { type: f.type, params: P, out: b64(data) };
});

const { browser, page } = await openPage();
const { cases, psd } = await page.evaluate(async ({ W, H, pic }) => {
  const X = window.__halftone, bytes = Uint8ClampedArray.from(pic);
  const canvas = (f, w = W, h = H) => { const c = document.createElement('canvas'); c.width = w; c.height = h; f(c.getContext('2d', { willReadFrequently: true })); return c; };
  const enc = a => { let s = ''; for (const v of a) s += String.fromCharCode(v); return btoa(s); };
  const pixels = c => c.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, c.width, c.height).data;
  // the tests have no PNG decoder on Linux, so images are stored as width, height and raw RGBA
  const raw = c => { const d = pixels(c), o = new Uint8Array(4 + d.length); o.set([c.width >> 8, c.width & 255, c.height >> 8, c.height & 255]); o.set(d, 4); return 'data:raw;base64,' + enc(o); };
  const ser = l => { const { canvas, mask, children, id, version, ...rest } = l; return { ...rest, canvas: l.kind === 'raster' ? raw(canvas) : undefined, mask: mask ? raw(mask) : null, children: children.map(ser) }; };

  const base = () => canvas(c => { const g = c.createLinearGradient(0, 0, W, H); g.addColorStop(0, '#20408f'); g.addColorStop(0.5, '#e0b040'); g.addColorStop(1, '#30c060'); c.fillStyle = g; c.fillRect(0, 0, W, H); c.clearRect(40, 0, 6, H); });
  const photo = () => canvas(c => c.putImageData(new ImageData(bytes, W, H), 0, 0));
  const blob = () => canvas(c => { c.fillStyle = '#c03050'; c.beginPath(); c.arc(14, 12, 10, 0, 7); c.fill(); }, 28, 24);
  const layer = (name, c, o = {}) => { const l = X.newLayer(o.kind || 'raster', 1, 1, name); if (c) l.canvas = c; return Object.assign(l, o); };
  const cases = [];
  const doc = (name, layers) => {
    X.IO.newFromCanvas(base(), 'fixture');
    const d = X.app.doc;
    d.layers.push(...layers); d.activeId = d.layers.at(-1).id;
    cases.push({ name, project: { format: 'halftone', version: 1, name, w: W, h: H, guidesH: [], guidesV: [], activeIndex: 0, layers: d.layers.map(ser) }, out: enc(pixels(X.compositeNew(d))) });
    return d;
  };
  for (const m of X.DOCM.BLEND_MODES) doc('blend ' + m[1], [layer('Top', photo(), { blend: m[1], opacity: 0.8 })]);
  const P = {
    brightnessContrast: { brightness: 20, contrast: 35 }, levels: { inBlack: 20, inWhite: 230, gamma: 1.4, outBlack: 10, outWhite: 240 },
    curves: { rgb: [[0, 0], [64, 40], [190, 220], [255, 255]], r: [[0, 20], [255, 235]] }, exposure: { exposure: 0.6, offset: 0.02, gamma: 1.2 },
    hueSaturation: { hue: 50, saturation: 30, lightness: 10 }, colorBalance: { sCR: 30, mMG: -25, hYB: 40 }, vibrance: { vibrance: 50, saturation: -20 },
    blackWhite: {}, invert: {}, threshold: { level: 110 }, posterize: { levels: 5 },
  };
  const adj = (type, p) => ({ type, params: { ...X.ADJUSTMENTS.find(a => a.type === type).defaults(), ...p } });
  for (const [k, v] of Object.entries(P)) doc('adjust ' + k, [layer('Photo', photo()), layer('Adj', null, { kind: 'adjustment', adjust: adj(k, v) })]);
  doc('adjust colorize', [layer('Adj', null, { kind: 'adjustment', adjust: adj('hueSaturation', { hue: 40, saturation: 60, lightness: -10, colorize: 1 }), opacity: 0.6 })]);
  const mask = () => canvas(c => { const g = c.createLinearGradient(0, 0, 0, H); g.addColorStop(0, 'rgba(0,0,0,1)'); g.addColorStop(1, 'rgba(0,0,0,0)'); c.fillStyle = g; c.fillRect(0, 0, W, H); });
  doc('mask', [layer('Photo', photo(), { mask: mask(), opacity: 0.9 })]);
  doc('clip and group', [
    layer('Group', null, { kind: 'group', opacity: 0.7, blend: 'multiply', mask: mask(), children: [layer('Dot', blob(), { x: 5, y: 9 }), layer('Clipped', photo(), { clip: true, blend: 'screen' })] }),
    layer('Dot 2', blob(), { x: 30, y: 18 }), layer('Clipped adjustment', null, { kind: 'adjustment', adjust: adj('invert', {}), clip: true }),
  ]);
  const S = {
    dropShadow: { enabled: true, color: '#102030', opacity: 0.6, angle: 135, distance: 6, size: 5 }, innerShadow: { enabled: true, color: '#400000', opacity: 0.55, angle: 45, distance: 4, size: 4 },
    stroke: { enabled: true, color: '#ffffff', opacity: 0.9, size: 3, position: 'outside' }, outerGlow: { enabled: true, color: '#ffee00', opacity: 0.8, size: 8 }, innerGlow: { enabled: true, color: '#00ff88', opacity: 0.6, size: 6 },
    bevel: { enabled: true, size: 5, depth: 150, angle: 60, highlight: '#ffffff', shadow: '#202020', opacity: 0.7 }, colorOverlay: { enabled: true, color: '#3366cc', opacity: 0.5 },
    satin: { enabled: true, color: '#002244', opacity: 0.5, angle: 19, distance: 6, size: 5, invert: false },
    gradientOverlay: { enabled: true, opacity: 0.8, style: 'linear', angle: 30, scale: 100, reverse: false, stops: [{ pos: 0, color: '#ff0000', opacity: 1 }, { pos: 0.5, color: '#00ff00', opacity: 0.5 }, { pos: 1, color: '#0000ff', opacity: 1 }] },
    patternOverlay: { enabled: true, opacity: 0.6, scale: 200, pattern: { id: 't', name: 'T', w: 2, h: 2, data: btoa(String.fromCharCode(255, 0, 0, 255, 0, 0, 255, 255, 0, 255, 0, 255, 255, 255, 0, 255)) } },
  };
  for (const k of Object.keys(S)) doc('style ' + k, [layer('Dot', blob(), { x: 18, y: 12, styles: { [k]: S[k] } })]);
  // a PSD with everything the web editor writes to one
  P.curves.r = [[0, 0], [255, 255]];
  const d = doc('psd', [
    layer('Photo', photo(), { mask: mask(), blend: 'soft-light' }),
    ...Object.entries(P).filter(([k]) => !['blackWhite', 'exposure', 'colorBalance'].includes(k)).map(([k, v]) => layer(k, null, { kind: 'adjustment', adjust: adj(k, v), opacity: 0.4 })),
    layer('Grüppe', null, { kind: 'group', opacity: 0.8, children: [layer('Dot', blob(), { x: 5, y: 9, styles: { dropShadow: S.dropShadow, stroke: S.stroke, gradientOverlay: S.gradientOverlay } }), layer('Clipped', photo(), { clip: true })] }),
  ]);
  d.guidesH = [12]; d.guidesV = [20, 40];
  return { cases, psd: enc(new Uint8Array(X.PSD.writePSDFile(d).data)) };
}, { W, H, pic: [...picture] });
await browser.close();
writeFileSync(new URL('web.json', DIR), JSON.stringify({ w: W, h: H, picture: b64(picture), filters, cases }));
writeFileSync(new URL('web.psd', DIR), Buffer.from(psd, 'base64'));
console.log(filters.length, 'filters,', cases.length, 'documents');
