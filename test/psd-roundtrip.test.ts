// Round-trip tests for PSD text layers and layer effects.
// Runs in plain Node (no browser): the mapping lives in src/io/psdmap.ts, and ag-psd
// writes/reads real PSD bytes here, so these check the actual file structure.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readPsd, writePsd, type Psd } from 'ag-psd';
import { effectsToStyles, stylesToEffects, textFromPsd, textToPsd, parsePsFont, psFontName, colorToHex, patternsOf, patternToPsd, gradientFromPsd } from '../src/io/psdmap.ts';
import { BUILTIN_PATTERNS, gradientLut, fillGradient, patternPixels, bytesToBase64 } from '../src/core/fill.ts';
import type { LayerStyles, PatternData, TextData } from '../src/core/doc.ts';

const ASCENT = 0.9;
const ascentOf = () => ASCENT;

/** Writes a PSD with one layer per entry through ag-psd and reads it back. */
function roundTrip(layers: Psd['children'], extra: Partial<Psd> = {}): Psd {
  const buf = writePsd({ width: 400, height: 300, children: layers, ...extra } as Psd);
  return readPsd(buf, { skipLayerImageData: true, skipCompositeImageData: true, skipThumbnail: true });
}

const ALL_STYLES: LayerStyles = {
  dropShadow: { enabled: true, color: '#102030', opacity: 0.6, angle: 135, distance: 9, size: 14 },
  stroke: { enabled: true, color: '#ff0000', opacity: 0.9, size: 4, position: 'inside' },
  outerGlow: { enabled: false, color: '#ffee00', opacity: 0.5, size: 12 },
  innerGlow: { enabled: true, color: '#00ff88', opacity: 0.4, size: 7 },
  bevel: { enabled: true, size: 6, depth: 150, angle: 60, highlight: '#ffffff', shadow: '#202020', opacity: 0.7 },
  colorOverlay: { enabled: true, color: '#3366cc', opacity: 0.25 },
  innerShadow: { enabled: true, color: '#400000', opacity: 0.55, angle: 45, distance: 6, size: 9 },
  satin: { enabled: true, color: '#002244', opacity: 0.35, angle: 19, distance: 11, size: 14, invert: true },
  gradientOverlay: { enabled: true, opacity: 0.8, style: 'radial', angle: 30, scale: 75, reverse: true, stops: [
    { pos: 0, color: '#ff0000', opacity: 1 }, { pos: 0.25, color: '#00ff00', opacity: 0.5 }, { pos: 1, color: '#0000ff', opacity: 1 }] },
  patternOverlay: { enabled: true, opacity: 0.6, scale: 150, pattern: BUILTIN_PATTERNS[2] },
};
/** The document-wide pattern list a PSD with these styles needs. */
const PATTERNS = (st: LayerStyles | null) => ({ patterns: patternsOf([st]).map(patternToPsd) });

test('layer effects survive a PSD write → read round trip', () => {
  const warnings: string[] = [];
  const psd = roundTrip([{ name: 'fx', effects: stylesToEffects(ALL_STYLES) }], PATTERNS(ALL_STYLES));
  const fx = psd.children![0].effects;
  assert.ok(fx, 'effects written');
  assert.equal(fx!.dropShadow?.length, 1);
  assert.equal(fx!.bevel?.style, 'inner bevel');
  assert.equal(fx!.innerShadow?.length, 1);
  assert.equal(fx!.gradientOverlay?.[0].type, 'radial');
  assert.equal(psd.patterns?.length, 1, 'pattern stored in the document');
  assert.equal(fx!.patternOverlay?.pattern?.id, psd.patterns![0].id);
  const back = effectsToStyles(fx, 120, m => warnings.push(m), psd.patterns);
  assert.deepEqual(back, ALL_STYLES);
  assert.deepEqual(warnings, []);
});

test('each effect round-trips on its own', () => {
  for (const key of Object.keys(ALL_STYLES) as (keyof LayerStyles)[]) {
    const st = { [key]: ALL_STYLES[key] } as LayerStyles;
    const psd = roundTrip([{ name: key, effects: stylesToEffects(st) }], PATTERNS(st));
    assert.deepEqual(effectsToStyles(psd.children![0].effects, 120, () => {}, psd.patterns), st, key);
  }
});

test('no styles → no effects block', () => {
  assert.equal(stylesToEffects(null), undefined);
  assert.equal(stylesToEffects({}), undefined);
  assert.equal(effectsToStyles(undefined, 120, () => {}), null);
});

test('Photoshop-style effects: global light, scale, float colours, master switch, approximations', () => {
  const warnings: string[] = [];
  const st = effectsToStyles({
    scale: 2,
    dropShadow: [
      { enabled: true, useGlobalLight: true, angle: 10, color: { fr: 1, fg: 0, fb: 0 }, opacity: 0.5, distance: { units: 'Pixels', value: 3 }, size: { units: 'Points', value: 4 } },
      { enabled: true },
    ],
    innerShadow: [{ enabled: true, useGlobalLight: true, distance: { units: 'Pixels', value: 2 } }],
    satin: { enabled: true },
    bevel: { enabled: true, style: 'emboss' },
    patternOverlay: { enabled: true, pattern: { name: 'Missing', id: 'nope' } },
    gradientOverlay: [{ enabled: true, gradient: { name: 'n', type: 'noise', min: [0, 0, 0, 0], max: [1, 1, 1, 1] } }],
  }, 90, m => warnings.push(m))!;
  assert.deepEqual(st.dropShadow, { enabled: true, color: '#ff0000', opacity: 0.5, angle: 90, distance: 6, size: 8 });
  assert.deepEqual(st.innerShadow, { enabled: true, color: '#000000', opacity: 0.75, angle: 90, distance: 4, size: 5 });
  assert.equal(st.satin?.enabled, true);
  assert.equal(st.bevel?.depth, 100);
  assert.equal(st.patternOverlay, undefined, 'pattern overlay without its pattern is dropped');
  assert.deepEqual(st.gradientOverlay?.stops.map(s => s.color), ['#000000', '#ffffff']);
  assert.ok(warnings.some(w => /first drop shadow/.test(w)));
  assert.ok(warnings.some(w => /emboss/.test(w)));
  assert.ok(warnings.some(w => /Missing/.test(w)));
  assert.ok(warnings.some(w => /Noise gradients/.test(w)));
  assert.ok(!warnings.some(w => /Inner shadow|Satin/.test(w)), 'inner shadow and satin are supported now');

  const off = effectsToStyles({ disabled: true, stroke: [{ enabled: true, size: { units: 'Pixels', value: 2 } }] }, 120, () => {})!;
  assert.equal(off.stroke?.enabled, false, 'master "effects off" switch disables each effect');
});

const TEXT: TextData = {
  text: 'Hello\nHalftone', font: 'Open Sans', size: 40, color: '#c03020', bold: true, italic: false,
  align: 'center', x: 200, y: 50, lineHeight: 1.5, letterSpacing: 2,
};

test('text layers survive a PSD write → read round trip', () => {
  const psd = roundTrip([{ name: 'title', text: textToPsd(TEXT, ASCENT) }]);
  const t = psd.children![0].text!;
  assert.equal(t.text.replace(/\r/g, '\n'), TEXT.text);
  assert.equal(t.style?.font?.name, 'OpenSans-Bold');
  const warnings: string[] = [];
  const back = textFromPsd(t, m => warnings.push(m), ascentOf);
  assert.deepEqual(back, TEXT);
  assert.deepEqual(warnings, []);
});

test('text round-trips for every alignment, auto leading and italic', () => {
  for (const align of ['left', 'center', 'right'] as const) for (const [bold, italic] of [[false, false], [false, true], [true, true]]) {
    const t: TextData = { ...TEXT, align, bold, italic, lineHeight: 1.2, letterSpacing: 0, font: 'Arial' };
    const psd = roundTrip([{ name: 't', text: textToPsd(t, ASCENT) }]);
    assert.deepEqual(textFromPsd(psd.children![0].text!, () => {}, ascentOf), t, `${align} ${bold} ${italic}`);
  }
});

test('text and effects together on one layer', () => {
  const psd = roundTrip([{ name: 'both', text: textToPsd(TEXT, ASCENT), effects: stylesToEffects(ALL_STYLES) }], PATTERNS(ALL_STYLES));
  const l = psd.children![0];
  assert.deepEqual(textFromPsd(l.text!, () => {}, ascentOf), TEXT);
  assert.deepEqual(effectsToStyles(l.effects, 120, () => {}, psd.patterns), ALL_STYLES);
});

test('Photoshop-style text: scaled transform, box text, tracking, mixed runs', () => {
  const warnings: string[] = [];
  const t = textFromPsd({
    text: 'Big\rtext',
    transform: [2, 0, 0, 2, 100, 80],
    shapeType: 'box', boxBounds: [0, -10, 150, 60],
    style: { font: { name: 'TimesNewRomanPS-ItalicMT' }, fontSize: 12, tracking: 100, fillColor: { r: 0, g: 128, b: 255 }, autoLeading: false, leading: 18 },
    styleRuns: [{ length: 3, style: {} }, { length: 5, style: { fontSize: 20 } }],
    paragraphStyle: { justification: 'right' },
  }, m => warnings.push(m), ascentOf)!;
  assert.equal(t.font, 'Times New Roman');
  assert.equal(t.italic, true);
  assert.equal(t.bold, false);
  assert.equal(t.size, 24);
  assert.equal(t.lineHeight, 1.5);
  assert.equal(t.letterSpacing, 2.4);
  assert.equal(t.color, '#0080ff');
  assert.equal(t.align, 'right');
  assert.equal(t.x, 400);
  assert.equal(t.y, 60);
  assert.equal(t.text, 'Big\ntext');
  assert.ok(warnings.some(w => /Paragraph text/.test(w)));
  assert.ok(warnings.some(w => /mixed/.test(w)));
});

test('vertical text and text on a path stay as pixels', () => {
  assert.equal(textFromPsd({ text: 'x', orientation: 'vertical' }, () => {}, ascentOf), null);
  assert.equal(textFromPsd({ text: 'x', textPath: { data: {} } as any }, () => {}, ascentOf), null);
});

test('PostScript font names', () => {
  assert.deepEqual(parsePsFont('ArialMT'), { family: 'Arial', bold: false, italic: false });
  assert.deepEqual(parsePsFont('Arial-BoldItalicMT'), { family: 'Arial', bold: true, italic: true });
  assert.deepEqual(parsePsFont('OpenSans-SemiboldItalic'), { family: 'Open Sans', bold: true, italic: true });
  assert.deepEqual(parsePsFont('Roboto-Regular'), { family: 'Roboto', bold: false, italic: false });
  for (const fam of ['Arial', 'Times New Roman', 'Courier New', 'Open Sans', 'Georgia'])
    for (const b of [false, true]) for (const i of [false, true]) assert.deepEqual(parsePsFont(psFontName(fam, b, i)), { family: fam, bold: b, italic: i });
});

test('colour conversion', () => {
  assert.equal(colorToHex({ r: 255, g: 128, b: 0 }), '#ff8000');
  assert.equal(colorToHex({ fr: 0, fg: 0.5, fb: 1 }), '#0080ff');
  assert.equal(colorToHex({ k: 100 }), '#000000');
  assert.equal(colorToHex({ h: 120, s: 100, b: 100 }), '#00ff00');
  assert.equal(colorToHex(undefined, '#abcdef'), '#abcdef');
});

test('effects on a group round-trip', () => {
  const st: LayerStyles = { dropShadow: ALL_STYLES.dropShadow, gradientOverlay: ALL_STYLES.gradientOverlay, patternOverlay: ALL_STYLES.patternOverlay };
  const psd = roundTrip([{ name: 'g', effects: stylesToEffects(st), children: [{ name: 'inside' }] }], PATTERNS(st));
  const g = psd.children![0];
  assert.ok(g.children, 'still a group');
  assert.deepEqual(effectsToStyles(g.effects, 120, () => {}, psd.patterns), st);
});

test('patterns: each used once per document, pixels kept exactly', () => {
  const custom: PatternData = { id: 'my-tile', name: 'Mine', w: 3, h: 2, data: bytesToBase64(new Uint8Array([1, 2, 3, 255, 4, 5, 6, 128, 7, 8, 9, 0, 10, 11, 12, 255, 13, 14, 15, 255, 16, 17, 18, 64])) };
  const a: LayerStyles = { patternOverlay: { enabled: true, opacity: 1, scale: 100, pattern: custom } };
  const b: LayerStyles = { patternOverlay: { enabled: false, opacity: 0.5, scale: 50, pattern: custom } };
  const list = patternsOf([a, b, null, ALL_STYLES]);
  assert.deepEqual(list.map(p => p.id), ['my-tile', BUILTIN_PATTERNS[2].id]);
  const psd = roundTrip([{ name: 'a', effects: stylesToEffects(a) }, { name: 'b', effects: stylesToEffects(b) }], { patterns: list.map(patternToPsd) });
  const back = effectsToStyles(psd.children![1].effects, 120, () => {}, psd.patterns)!;
  assert.deepEqual(back, b);
  assert.deepEqual(Array.from(patternPixels(back.patternOverlay!.pattern)), Array.from(patternPixels(custom)));
});

test('gradients: separate PSD colour and opacity stops merge into one list', () => {
  const stops = gradientFromPsd({ name: 'x', type: 'solid', colorStops: [
    { color: { r: 0, g: 0, b: 0 }, location: 0, midpoint: 0.5 }, { color: { r: 255, g: 255, b: 255 }, location: 1, midpoint: 0.5 }],
  opacityStops: [{ opacity: 1, location: 0, midpoint: 0.5 }, { opacity: 0, location: 0.5, midpoint: 0.5 }, { opacity: 0, location: 1, midpoint: 0.5 }] }, () => {});
  assert.deepEqual(stops, [{ pos: 0, color: '#000000', opacity: 1 }, { pos: 0.5, color: '#808080', opacity: 0 }, { pos: 1, color: '#ffffff', opacity: 0 }]);
});

test('shape burst gradient overlays open as radial, with a warning', () => {
  const psd = roundTrip([{ name: 'burst', effects: { gradientOverlay: [{ enabled: true, type: 'shape burst', gradient: {
    name: 'g', type: 'solid', colorStops: [{ color: { r: 0, g: 0, b: 0 }, location: 0, midpoint: 0.5 }, { color: { r: 255, g: 255, b: 255 }, location: 1, midpoint: 0.5 }],
    opacityStops: [{ opacity: 1, location: 0, midpoint: 0.5 }, { opacity: 1, location: 1, midpoint: 0.5 }] } }] } }]);
  const warnings: string[] = [];
  const st = effectsToStyles(psd.children![0].effects, 120, w => warnings.push(w));
  assert.equal(st?.gradientOverlay?.style, 'radial');
  assert.deepEqual(warnings, ['Shape burst gradients are shown as radial']);
});

test('gradient lookup table and fill', () => {
  const lut = gradientLut([{ pos: 0, color: '#000000', opacity: 1 }, { pos: 1, color: '#ffffff', opacity: 0 }]);
  assert.deepEqual(Array.from(lut.subarray(0, 4)), [0, 0, 0, 255]);
  assert.deepEqual(Array.from(lut.subarray(255 * 4)), [255, 255, 255, 0]);
  assert.equal(gradientLut([{ pos: 0, color: '#000000', opacity: 1 }, { pos: 1, color: '#ffffff', opacity: 1 }], true)[0], 255, 'reverse');
  // a left-to-right linear gradient over a 10px box: dark at the left, light at the right, nothing outside the box
  const w = 12, h = 3, out = new Uint8ClampedArray(w * h * 4);
  const bw = gradientLut([{ pos: 0, color: '#000000', opacity: 1 }, { pos: 1, color: '#ffffff', opacity: 1 }]);
  fillGradient(out, w, h, { x: 1, y: 0, w: 10, h: 3 }, 'linear', 0, 100, bw);
  const at = (x: number, y = 1) => out[(y * w + x) * 4];
  assert.equal(out[(1 * w + 0) * 4 + 3], 0, 'outside the box untouched');
  assert.ok(at(1) < 30 && at(10) > 225 && at(1) < at(5) && at(5) < at(10), `ramp ${at(1)} ${at(5)} ${at(10)}`);
  for (const style of ['radial', 'angle', 'reflected', 'diamond'] as const) {
    out.fill(0); fillGradient(out, w, h, { x: 1, y: 0, w: 10, h: 3 }, style, 0, 100, bw);
    assert.equal(out[(1 * w + 5) * 4 + 3], 255, style);
  }
  out.fill(0); fillGradient(out, w, h, { x: 1, y: 0, w: 10, h: 3 }, 'reflected', 0, 100, bw);
  assert.ok(Math.abs(at(1) - at(10)) <= 30 && at(5) < at(1), 'reflected is symmetric about the centre');
});

test('built-in patterns are valid tiles', () => {
  for (const p of BUILTIN_PATTERNS) assert.equal(patternPixels(p).length, p.w * p.h * 4, p.name);
  assert.equal(new Set(BUILTIN_PATTERNS.map(p => p.id)).size, BUILTIN_PATTERNS.length);
});
