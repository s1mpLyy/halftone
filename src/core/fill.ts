// Gradient and pattern helpers for the gradient and pattern overlay layer styles.
// DOM-free on purpose, so the PSD mapping and its Node tests can use them too.
import type { GradientStop, GradientStyle, PatternData } from './doc';

// ---------- base64 <-> bytes ----------
export function bytesToBase64(b: Uint8Array | Uint8ClampedArray): string {
  let s = '';
  for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode.apply(null, Array.from(b.subarray(i, i + 0x8000)));
  return btoa(s);
}
export function base64ToBytes(s: string): Uint8ClampedArray {
  const bin = atob(s), out = new Uint8ClampedArray(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/** RGBA pixels of a pattern; a damaged pattern (wrong length) reads as transparent. */
export function patternPixels(p: PatternData): Uint8ClampedArray {
  const n = p.w * p.h * 4;
  let d: Uint8ClampedArray;
  try { d = base64ToBytes(p.data); } catch { d = new Uint8ClampedArray(0); }
  if (d.length === n) return d;
  const out = new Uint8ClampedArray(n); out.set(d.subarray(0, n)); return out;
}

/** Biggest pattern side kept; larger tiles are rare and would bloat every save. */
export const PATTERN_MAX = 1024;

// ---------- built-in patterns ----------
type Px = (x: number, y: number) => [number, number, number, number];
function makePattern(id: string, name: string, w: number, h: number, f: Px): PatternData {
  const d = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) d.set(f(x, y), (y * w + x) * 4);
  return { id, name, w, h, data: bytesToBase64(d) };
}
const INK: [number, number, number, number] = [40, 40, 40, 255], PAPER: [number, number, number, number] = [235, 235, 235, 255];
/** Small tiles drawn in code, offered in the Layer Style dialog. */
export const BUILTIN_PATTERNS: PatternData[] = [
  makePattern('halftone-checker', 'Checker', 16, 16, (x, y) => ((x >> 3) + (y >> 3)) & 1 ? INK : PAPER),
  makePattern('halftone-stripes', 'Diagonal stripes', 16, 16, (x, y) => ((x + y) & 15) < 6 ? INK : PAPER),
  makePattern('halftone-dots', 'Dots', 12, 12, (x, y) => {
    const d = Math.hypot(x - 5.5, y - 5.5), a = Math.max(0, Math.min(1, 3.5 - d));
    return [PAPER[0] + (INK[0] - PAPER[0]) * a, PAPER[1] + (INK[1] - PAPER[1]) * a, PAPER[2] + (INK[2] - PAPER[2]) * a, 255];
  }),
  makePattern('halftone-grid', 'Grid', 16, 16, (x, y) => x === 0 || y === 0 ? INK : PAPER),
  makePattern('halftone-linen', 'Linen', 32, 32, (x, y) => {
    let h = (x * 374761393 + y * 668265263) | 0; h = Math.imul(h ^ (h >>> 13), 1274126177); h ^= h >>> 16;
    const v = 200 + ((h & 255) % 40) - ((x & 1) ? 12 : 0) - ((y & 1) ? 8 : 0);
    return [v, v - 6, v - 16, 255];
  }),
];

// ---------- gradients ----------
const hexRgb = (hex: string) => { let h = (hex || '#000').replace('#', ''); if (h.length === 3) h = h.split('').map(c => c + c).join(''); const n = parseInt(h.slice(0, 6), 16) || 0; return [(n >> 16) & 255, (n >> 8) & 255, n & 255]; };

/** 256-entry RGBA lookup table for a list of stops (sorted by position; ends extend flat). */
export function gradientLut(stops: GradientStop[], reverse = false): Uint8ClampedArray {
  const s = [...stops].sort((a, b) => a.pos - b.pos);
  const lut = new Uint8ClampedArray(256 * 4);
  if (!s.length) return lut;
  const cols = s.map(st => hexRgb(st.color));
  for (let i = 0; i < 256; i++) {
    let t = i / 255; if (reverse) t = 1 - t;
    let k = 0; while (k < s.length - 1 && s[k + 1].pos < t) k++;
    let c: number[], a: number;
    if (t <= s[0].pos) { c = cols[0]; a = s[0].opacity; }
    else if (k >= s.length - 1) { c = cols[s.length - 1]; a = s[s.length - 1].opacity; }
    else {
      const span = s[k + 1].pos - s[k].pos, f = span > 0 ? (t - s[k].pos) / span : 1;
      c = cols[k].map((v, j) => v + (cols[k + 1][j] - v) * f); a = s[k].opacity + (s[k + 1].opacity - s[k].opacity) * f;
    }
    lut[i * 4] = c[0]; lut[i * 4 + 1] = c[1]; lut[i * 4 + 2] = c[2]; lut[i * 4 + 3] = Math.round(a * 255);
  }
  return lut;
}

/**
 * Fills `out` (w*h RGBA) with the gradient laid over the box (bx, by, bw, bh), like a gradient
 * aligned with the layer. Angle in degrees (counter-clockwise, 0 = left to right), scale in percent.
 * Only pixels inside the box are written: that is where the layer's content is.
 */
export function fillGradient(out: Uint8ClampedArray, w: number, h: number, box: { x: number; y: number; w: number; h: number },
  style: GradientStyle, angle: number, scale: number, lut: Uint8ClampedArray) {
  const a = (angle * Math.PI) / 180, ux = Math.cos(a), uy = -Math.sin(a);
  const cx = box.x + box.w / 2, cy = box.y + box.h / 2;
  const sc = Math.max(0.01, scale / 100);
  // half the length of the box seen along the gradient direction
  const L = Math.max(0.5, ((Math.abs(box.w * ux) + Math.abs(box.h * uy)) / 2) * sc);
  const R = Math.max(0.5, (Math.hypot(box.w, box.h) / 2) * sc);
  const x0 = Math.max(0, Math.floor(box.x)), x1 = Math.min(w, Math.ceil(box.x + box.w));
  const y0 = Math.max(0, Math.floor(box.y)), y1 = Math.min(h, Math.ceil(box.y + box.h));
  for (let y = y0; y < y1; y++) {
    const dy = y + 0.5 - cy;
    for (let x = x0; x < x1; x++) {
      const dx = x + 0.5 - cx, along = dx * ux + dy * uy;
      let t: number;
      switch (style) {
        case 'radial': t = Math.hypot(dx, dy) / R; break;
        case 'reflected': t = Math.abs(along) / L; break;
        case 'diamond': t = (Math.abs(along) + Math.abs(-dx * uy + dy * ux)) / L; break;
        case 'angle': { const ang = Math.atan2(-dy, dx) - a; t = ((ang / (2 * Math.PI)) % 1 + 1) % 1; break; }
        default: t = (along + L) / (2 * L);
      }
      const k = (t <= 0 ? 0 : t >= 1 ? 255 : Math.round(t * 255)) * 4, i = (y * w + x) * 4;
      out[i] = lut[k]; out[i + 1] = lut[k + 1]; out[i + 2] = lut[k + 2]; out[i + 3] = lut[k + 3];
    }
  }
}
