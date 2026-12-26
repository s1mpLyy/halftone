// Pure mapping between Halftone's text/layer-style model and ag-psd's PSD structures.
// Type-only imports on purpose: this module has no DOM or runtime dependencies,
// so the round-trip tests can load it straight into Node.
import type { Color, LayerEffectsInfo, LayerTextData, UnitsValue, BlendMode, PatternInfo, EffectSolidGradient, EffectNoiseGradient, ColorStop, OpacityStop } from 'ag-psd';
import type { GradientStop, LayerStyles, PatternData, TextData } from '../core/doc';

export type Warn = (msg: string) => void;

// ---------- small helpers ----------
const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
const hex2 = (v: number) => Math.round(clamp(v, 0, 255)).toString(16).padStart(2, '0');

/** Any ag-psd colour (RGB, float RGB, grayscale, HSB) → #rrggbb. CMYK/Lab fall back to a rough conversion. */
export function colorToHex(c: Color | undefined, fallback = '#000000'): string {
  if (!c) return fallback;
  const a = c as any;
  if ('r' in a) return '#' + hex2(a.r) + hex2(a.g) + hex2(a.b);
  if ('fr' in a) return '#' + hex2(a.fr * 255) + hex2(a.fg * 255) + hex2(a.fb * 255);
  if ('k' in a && !('c' in a)) { const v = 255 * (1 - a.k / 100); return '#' + hex2(v) + hex2(v) + hex2(v); }
  if ('h' in a && 's' in a) {
    const h = ((a.h % 360) + 360) % 360 / 60, s = a.s / 100, v = a.b / 100;
    const f = (n: number) => { const k = (n + h) % 6; return v - v * s * Math.max(0, Math.min(k, 4 - k, 1)); };
    return '#' + hex2(f(5) * 255) + hex2(f(3) * 255) + hex2(f(1) * 255);
  }
  if ('c' in a) { const k = a.k / 100, f = (x: number) => 255 * (1 - x / 100) * (1 - k); return '#' + hex2(f(a.c)) + hex2(f(a.m)) + hex2(f(a.y)); }
  return fallback;
}
export function hexToColor(hex: string): { r: number; g: number; b: number } {
  let h = (hex || '#000').replace('#', '');
  if (h.length === 3) h = h.split('').map(ch => ch + ch).join('');
  const n = parseInt(h.slice(0, 6), 16) || 0;
  return { r: (n >> 16) & 255, g: (n >> 8) & 255, b: n & 255 };
}
/** UnitsValue → pixels. Points are treated as pixels at 72 ppi, matching Photoshop's layer-style dialog. */
const px = (u: UnitsValue | number | undefined, scale: number, dflt: number) =>
  u === undefined ? dflt : Math.max(0, (typeof u === 'number' ? u : u.value) * scale);
const units = (v: number): UnitsValue => ({ units: 'Pixels', value: Math.round(v * 100) / 100 });
const r2 = (v: number) => Math.round(v * 1000) / 1000;

// ---------- layer effects ----------
/** Interpolates a stop list (sorted by location) at t, ignoring midpoints. */
function stopAt<T extends { location: number }>(list: T[], t: number, get: (s: T) => number[]): number[] {
  if (t <= list[0].location) return get(list[0]);
  for (let i = 1; i < list.length; i++) if (t <= list[i].location) {
    const a = list[i - 1], b = list[i], span = b.location - a.location, f = span > 0 ? (t - a.location) / span : 1;
    const va = get(a), vb = get(b);
    return va.map((v, j) => v + (vb[j] - v) * f);
  }
  return get(list[list.length - 1]);
}
/** PSD gradient (separate colour and opacity stops) → Halftone stops (one list, each with colour and opacity). */
export function gradientFromPsd(g: EffectSolidGradient | EffectNoiseGradient | undefined, warn: Warn): GradientStop[] {
  const fallback: GradientStop[] = [{ pos: 0, color: '#000000', opacity: 1 }, { pos: 1, color: '#ffffff', opacity: 1 }];
  if (!g) return fallback;
  if (g.type === 'noise') { warn('Noise gradients are shown as black to white'); return fallback; }
  const sg = g as EffectSolidGradient;
  const cs = [...(sg.colorStops || [])].sort((a, b) => a.location - b.location);
  const os = [...(sg.opacityStops || [])].sort((a, b) => a.location - b.location);
  if (!cs.length) return fallback;
  if ([...cs, ...os].some(s => s.midpoint !== undefined && Math.abs(s.midpoint - 0.5) > 0.01)) warn('Gradient midpoints are shown evenly spaced');
  const rgb = (s: ColorStop) => { const c = hexToColor(colorToHex(s.color, s.type === 'background' ? '#ffffff' : '#000000')); return [c.r, c.g, c.b]; };
  const locs = [...new Set([...cs, ...os].map(s => r2(clamp(s.location, 0, 1))))].sort((a, b) => a - b);
  return locs.map(pos => {
    const [r, g2, b] = stopAt(cs, pos, rgb);
    const op = os.length ? stopAt(os, pos, (s: OpacityStop) => [s.opacity])[0] : 1;
    return { pos, color: '#' + hex2(r) + hex2(g2) + hex2(b), opacity: r2(clamp(op, 0, 1)) };
  });
}
export function gradientToPsd(stops: GradientStop[]): EffectSolidGradient {
  const s = [...stops].sort((a, b) => a.pos - b.pos);
  return {
    name: 'Custom', type: 'solid', smoothness: 1,
    colorStops: s.map(st => ({ color: hexToColor(st.color), location: st.pos, midpoint: 0.5 })),
    opacityStops: s.map(st => ({ opacity: st.opacity, location: st.pos, midpoint: 0.5 })),
  };
}

// ---------- patterns ----------
// (Same encoding as src/core/fill.ts; repeated here so this module has no runtime imports.)
const PATTERN_MAX = 1024;
function bytesToBase64(b: Uint8Array): string {
  let s = '';
  for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode.apply(null, Array.from(b.subarray(i, i + 0x8000)));
  return btoa(s);
}
function patternBytes(p: PatternData): Uint8Array {
  const n = p.w * p.h * 4, out = new Uint8Array(n);
  let bin = '';
  try { bin = atob(p.data); } catch { /* damaged: transparent */ }
  for (let i = 0; i < Math.min(n, bin.length); i++) out[i] = bin.charCodeAt(i);
  return out;
}
export function patternFromPsd(p: PatternInfo, warn: Warn): PatternData | null {
  const w = p.bounds?.w | 0, h = p.bounds?.h | 0;
  if (w <= 0 || h <= 0 || !p.data || p.data.length < w * h * 4) return null;
  if (w > PATTERN_MAX || h > PATTERN_MAX) warn(`Pattern “${p.name}” is very large and makes files bigger`);
  return { id: p.id, name: (p.name || 'Pattern').replace(/\0+$/, ''), w, h, data: bytesToBase64(p.data.subarray(0, w * h * 4)) };
}
export function patternToPsd(p: PatternData): PatternInfo {
  return { name: p.name || 'Pattern', id: p.id, x: 0, y: 0, bounds: { x: 0, y: 0, w: p.w, h: p.h }, data: patternBytes(p) };
}
/** Every pattern the styles of these layers use, once each (PSD keeps patterns per document). */
export function patternsOf(styles: (LayerStyles | null | undefined)[]): PatternData[] {
  const seen = new Map<string, PatternData>();
  for (const st of styles) { const p = st?.patternOverlay?.pattern; if (p && !seen.has(p.id)) seen.set(p.id, p); }
  return [...seen.values()];
}

export function effectsToStyles(fx: LayerEffectsInfo | undefined, globalAngle: number, warn: Warn, patterns: PatternInfo[] = []): LayerStyles | null {
  if (!fx) return null;
  const off = !!fx.disabled;
  const scale = fx.scale ?? 1;
  const on = (e: { enabled?: boolean }) => !off && e.enabled !== false;
  const angleOf = (e: { angle?: number; useGlobalLight?: boolean }) => (e.useGlobalLight ? globalAngle : e.angle ?? globalAngle);
  const st: LayerStyles = {};
  const extra = (list: unknown[] | undefined, what: string) => { if (list && list.length > 1) warn(`Only the first ${what} of a layer is kept`); };

  const ds = fx.dropShadow?.[0];
  if (ds) {
    extra(fx.dropShadow, 'drop shadow');
    st.dropShadow = { enabled: on(ds), color: colorToHex(ds.color), opacity: r2(ds.opacity ?? 0.75), angle: angleOf(ds), distance: px(ds.distance, scale, 5), size: px(ds.size, scale, 5) };
  }
  const sk = fx.stroke?.[0];
  if (sk) {
    extra(fx.stroke, 'stroke');
    if (sk.fillType && sk.fillType !== 'color') warn(`Gradient and pattern strokes are shown as a solid colour`);
    st.stroke = { enabled: on(sk), color: colorToHex(sk.color), opacity: r2(sk.opacity ?? 1), size: px(sk.size, scale, 3), position: sk.position || 'outside' };
  }
  const og = fx.outerGlow;
  if (og) {
    if (!og.color && og.gradient) warn('Gradient glows are shown as a solid colour');
    st.outerGlow = { enabled: on(og), color: colorToHex(og.color, '#ffffbe'), opacity: r2(og.opacity ?? 0.75), size: px(og.size, scale, 5) };
  }
  const ig = fx.innerGlow;
  if (ig) {
    if (!ig.color && ig.gradient) warn('Gradient glows are shown as a solid colour');
    if (ig.source === 'center') warn('Inner glow from the centre is shown as an edge glow');
    st.innerGlow = { enabled: on(ig), color: colorToHex(ig.color, '#ffffbe'), opacity: r2(ig.opacity ?? 0.75), size: px(ig.size, scale, 5) };
  }
  const bv = fx.bevel;
  if (bv) {
    if (bv.style && bv.style !== 'inner bevel') warn(`Bevel style “${bv.style}” is shown as an inner bevel`);
    st.bevel = {
      enabled: on(bv), size: px(bv.size, scale, 5), depth: bv.strength ?? 100, angle: angleOf(bv),
      highlight: colorToHex(bv.highlightColor, '#ffffff'), shadow: colorToHex(bv.shadowColor, '#000000'),
      opacity: r2(bv.highlightOpacity ?? bv.shadowOpacity ?? 0.75),
    };
  }
  const sf = fx.solidFill?.[0];
  if (sf) {
    extra(fx.solidFill, 'colour overlay');
    st.colorOverlay = { enabled: on(sf), color: colorToHex(sf.color), opacity: r2(sf.opacity ?? 1) };
  }
  const is = fx.innerShadow?.[0];
  if (is) {
    extra(fx.innerShadow, 'inner shadow');
    st.innerShadow = { enabled: on(is), color: colorToHex(is.color), opacity: r2(is.opacity ?? 0.75), angle: angleOf(is), distance: px(is.distance, scale, 5), size: px(is.size, scale, 5) };
  }
  const sa = fx.satin;
  if (sa) {
    st.satin = { enabled: on(sa), color: colorToHex(sa.color), opacity: r2(sa.opacity ?? 0.5), angle: sa.angle ?? 19, distance: px(sa.distance, scale, 11), size: px(sa.size, scale, 14), invert: !!sa.invert };
  }
  const go = fx.gradientOverlay?.[0];
  if (go) {
    extra(fx.gradientOverlay, 'gradient overlay');
    if (go.offset && (Math.abs(go.offset.x) > 0.01 || Math.abs(go.offset.y) > 0.01)) warn('Gradient overlay offsets aren’t kept');
    if (go.type === 'shape burst') warn('Shape burst gradients are shown as radial');
    st.gradientOverlay = {
      enabled: on(go), opacity: r2(go.opacity ?? 1), style: go.type === 'shape burst' ? 'radial' : go.type || 'linear', angle: go.angle ?? 90,
      scale: r2(go.scale ?? 100), reverse: !!go.reverse, stops: gradientFromPsd(go.gradient as any, warn),
    };
  }
  const po = fx.patternOverlay;
  if (po) {
    const src = po.pattern && patterns.find(p => p.id === po.pattern!.id);
    const pat = src && patternFromPsd(src, warn);
    if (!pat) warn(`Pattern overlay “${po.pattern?.name || ''}” has no pattern in the file and was dropped`);
    else {
      if (po.angle) warn('Rotated pattern overlays are shown unrotated');
      st.patternOverlay = { enabled: on(po), opacity: r2(po.opacity ?? 1), scale: r2(po.scale ?? 100), pattern: pat };
    }
  }
  return Object.keys(st).length ? st : null;
}

export function stylesToEffects(st: LayerStyles | null | undefined): LayerEffectsInfo | undefined {
  if (!st) return undefined;
  const fx: LayerEffectsInfo = { scale: 1 };
  const base = (enabled: boolean) => ({ present: true, showInDialog: true, enabled });
  // Halftone draws every effect in Normal mode, so write Normal to keep the look identical.
  const normal: BlendMode = 'normal';
  if (st.dropShadow) {
    const s = st.dropShadow;
    fx.dropShadow = [{ ...base(s.enabled), color: hexToColor(s.color), opacity: s.opacity, angle: s.angle, useGlobalLight: false, distance: units(s.distance), size: units(s.size), choke: units(0), blendMode: normal, antialiased: false, layerConceals: true }];
  }
  if (st.stroke) {
    const s = st.stroke;
    fx.stroke = [{ ...base(s.enabled), fillType: 'color', color: hexToColor(s.color), opacity: s.opacity, size: units(s.size), position: s.position, blendMode: normal, overprint: false }];
  }
  if (st.outerGlow) {
    const s = st.outerGlow;
    fx.outerGlow = { ...base(s.enabled), color: hexToColor(s.color), opacity: s.opacity, size: units(s.size), blendMode: normal, technique: 'softer', choke: units(0), range: 0.5, noise: 0, jitter: 0, antialiased: false };
  }
  if (st.innerGlow) {
    const s = st.innerGlow;
    fx.innerGlow = { ...base(s.enabled), color: hexToColor(s.color), opacity: s.opacity, size: units(s.size), blendMode: normal, technique: 'softer', source: 'edge', choke: units(0), range: 0.5, noise: 0, jitter: 0, antialiased: false };
  }
  if (st.bevel) {
    const s = st.bevel;
    fx.bevel = {
      ...base(s.enabled), style: 'inner bevel', technique: 'smooth', direction: 'up', size: units(s.size), soften: units(0), strength: s.depth,
      angle: s.angle, altitude: 30, useGlobalLight: false, highlightColor: hexToColor(s.highlight), shadowColor: hexToColor(s.shadow),
      highlightOpacity: s.opacity, shadowOpacity: s.opacity, highlightBlendMode: normal, shadowBlendMode: normal,
    };
  }
  if (st.colorOverlay) {
    const s = st.colorOverlay;
    fx.solidFill = [{ ...base(s.enabled), color: hexToColor(s.color), opacity: s.opacity, blendMode: normal }];
  }
  if (st.innerShadow) {
    const s = st.innerShadow;
    fx.innerShadow = [{ ...base(s.enabled), color: hexToColor(s.color), opacity: s.opacity, angle: s.angle, useGlobalLight: false, distance: units(s.distance), size: units(s.size), choke: units(0), blendMode: normal, antialiased: false }];
  }
  if (st.satin) {
    const s = st.satin;
    fx.satin = { ...base(s.enabled), color: hexToColor(s.color), opacity: s.opacity, angle: s.angle, distance: units(s.distance), size: units(s.size), invert: s.invert, blendMode: normal, antialiased: false };
  }
  if (st.gradientOverlay) {
    const s = st.gradientOverlay;
    fx.gradientOverlay = [{ ...base(s.enabled), opacity: s.opacity, blendMode: normal, align: true, scale: s.scale, dither: false, reverse: s.reverse, type: s.style, angle: s.angle, offset: { x: 0, y: 0 }, gradient: gradientToPsd(s.stops), interpolationMethod: 'classic' }];
  }
  if (st.patternOverlay) {
    const s = st.patternOverlay;
    fx.patternOverlay = { ...base(s.enabled), opacity: s.opacity, blendMode: normal, scale: s.scale, angle: 0, align: true, phase: { x: 0, y: 0 }, pattern: { name: s.pattern.name || 'Pattern', id: s.pattern.id } };
  }
  return Object.keys(fx).length > 1 ? fx : undefined;
}

// ---------- fonts ----------
// PostScript names for common families whose names aren't simply "Family-Style".
const PS_FONTS: Record<string, [string, string, string, string]> = {
  'Arial': ['ArialMT', 'Arial-BoldMT', 'Arial-ItalicMT', 'Arial-BoldItalicMT'],
  'Times New Roman': ['TimesNewRomanPSMT', 'TimesNewRomanPS-BoldMT', 'TimesNewRomanPS-ItalicMT', 'TimesNewRomanPS-BoldItalicMT'],
  'Courier New': ['CourierNewPSMT', 'CourierNewPS-BoldMT', 'CourierNewPS-ItalicMT', 'CourierNewPS-BoldItalicMT'],
};
const PS_LOOKUP = new Map<string, { family: string; bold: boolean; italic: boolean }>();
for (const [family, names] of Object.entries(PS_FONTS)) names.forEach((n, i) => PS_LOOKUP.set(n, { family, bold: i === 1 || i === 3, italic: i >= 2 }));

/** "OpenSans-BoldItalic" → { family: "Open Sans", bold, italic }. */
export function parsePsFont(name: string | undefined): { family: string; bold: boolean; italic: boolean } {
  if (!name) return { family: 'Arial', bold: false, italic: false };
  const known = PS_LOOKUP.get(name);
  if (known) return { ...known };
  const [fam, ...rest] = name.split('-');
  const style = rest.join('-');
  const family = fam.replace(/(PSMT|MT|PS)$/, '').replace(/([a-z])([A-Z])/g, '$1 $2').trim() || fam;
  return { family, bold: /bold|black|heavy|semibold|demi/i.test(style), italic: /italic|oblique/i.test(style) };
}
export function psFontName(family: string, bold: boolean, italic: boolean): string {
  const known = PS_FONTS[family];
  if (known) return known[(bold ? 1 : 0) + (italic ? 2 : 0)];
  const style = bold && italic ? 'BoldItalic' : bold ? 'Bold' : italic ? 'Italic' : 'Regular';
  return `${family.replace(/\s+/g, '')}-${style}`;
}

// ---------- text ----------
/** Distance from TextData.y (top of the first line box) down to the first baseline, in pixels.
 *  `ascent` is the font's em-top → alphabetic-baseline distance as a fraction of the font size. */
export const baselineOffset = (t: Pick<TextData, 'size' | 'lineHeight'>, ascent: number) => (t.size * t.lineHeight - t.size) / 2 + ascent * t.size;

const DEFAULT_AUTO_LEADING = 1.2;

/** PSD text layer → Halftone text. Returns null for text Halftone can't edit (vertical, on a path). */
export function textFromPsd(t: LayerTextData, warn: Warn, ascentOf: (font: string, bold: boolean, italic: boolean) => number): TextData | null {
  if (t.orientation === 'vertical') { warn('Vertical text was kept as pixels'); return null; }
  if (t.textPath) { warn('Text on a path was kept as pixels'); return null; }
  const runs = t.styleRuns || [];
  const st = { ...(t.style || {}), ...(runs[0]?.style || {}) };
  const key = (s: any) => JSON.stringify([s.font?.name, s.fontSize, colorToHex(s.fillColor), s.fauxBold, s.fauxItalic]);
  if (runs.length > 1 && runs.some(r => key({ ...t.style, ...r.style }) !== key(st))) warn('Text with mixed fonts, sizes or colours uses the first style when edited');
  const tr = t.transform || [1, 0, 0, 1, 0, 0];
  const scale = Math.hypot(tr[0], tr[1]) || 1;
  if (Math.abs(tr[1]) > 1e-3 || Math.abs(tr[2]) > 1e-3) warn('Rotated or skewed text loses its rotation if you edit it');
  if (t.warp && t.warp.style && t.warp.style !== 'none') warn('Warped text loses its warp if you edit it');
  const f = parsePsFont(st.font?.name);
  const bold = f.bold || !!st.fauxBold, italic = f.italic || !!st.fauxItalic;
  const fontSize = st.fontSize ?? 12;
  const size = r2(fontSize * scale);
  const lineHeight = st.autoLeading === false && st.leading ? r2(st.leading / fontSize) : r2(t.paragraphStyle?.autoLeading ?? DEFAULT_AUTO_LEADING);
  const just = (t.paragraphStyleRuns?.[0]?.style.justification) || t.paragraphStyle?.justification || 'left';
  if (just.startsWith('justify')) warn('Justified paragraphs are shown left/centre/right aligned');
  const align: TextData['align'] = just === 'center' || just === 'justify-center' ? 'center' : just === 'right' || just === 'justify-right' ? 'right' : 'left';
  const out: TextData = {
    text: t.text.replace(/\r\n?/g, '\n'), font: f.family, size, color: colorToHex(st.fillColor),
    bold, italic, align, x: 0, y: 0, lineHeight, letterSpacing: r2(((st.tracking ?? 0) / 1000) * size),
  };
  const ox = tr[4], oy = tr[5];
  if (t.shapeType === 'box' && t.boxBounds) {
    warn('Paragraph text is converted to point text; automatic line wrapping isn’t kept');
    const [bl, bt, br] = t.boxBounds;
    out.x = r2(ox + scale * (align === 'left' ? bl : align === 'right' ? br : (bl + br) / 2));
    out.y = r2(oy + scale * bt);
  } else {
    out.x = r2(ox);
    out.y = r2(oy - baselineOffset(out, ascentOf(out.font, bold, italic)));
  }
  return out;
}

/** Halftone text → PSD point-text data. The origin is the first baseline, as Photoshop expects. */
export function textToPsd(t: TextData, ascent: number): LayerTextData {
  const leading = t.size * t.lineHeight;
  const auto = Math.abs(t.lineHeight - DEFAULT_AUTO_LEADING) < 1e-6;
  return {
    text: t.text.replace(/\n/g, '\r'),
    transform: [1, 0, 0, 1, t.x, t.y + baselineOffset(t, ascent)],
    antiAlias: 'smooth',
    orientation: 'horizontal',
    shapeType: 'point',
    style: {
      font: { name: psFontName(t.font, t.bold, t.italic) },
      fontSize: t.size,
      fauxBold: false, fauxItalic: false,
      autoLeading: auto,
      ...(auto ? {} : { leading: r2(leading) }),
      tracking: Math.round((t.letterSpacing / t.size) * 1000),
      fillColor: hexToColor(t.color),
    },
    paragraphStyle: { justification: t.align, autoLeading: DEFAULT_AUTO_LEADING },
  };
}
