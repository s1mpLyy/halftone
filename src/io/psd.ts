import { readPsd, writePsd, type Layer as PsdLayer, type Psd } from 'ag-psd';
import { type Canvas, createCanvas, ctx2d } from '../core/util';
import { compositeNew } from '../render/composite';
import { adjustDef, type AdjustType } from '../ops/adjust';
import { effectsToStyles, patternToPsd, patternsOf, stylesToEffects, textFromPsd, textToPsd } from './psdmap';
import { Doc, type Layer, newLayer, BLEND_MODES, fontString, type TextData } from '../core/doc';
import { sizeProblem } from '../core/docops';

/** Em-top → alphabetic-baseline distance as a fraction of font size, measured with the browser's font. */
const ascentCache = new Map<string, number>();
export function fontAscent(font: string, bold: boolean, italic: boolean): number {
  const k = `${font}|${bold}|${italic}`;
  let a = ascentCache.get(k);
  if (a === undefined) {
    const c = ctx2d(createCanvas(1, 1));
    c.font = fontString({ font, bold, italic, size: 100 } as TextData);
    c.textBaseline = 'top';
    const m = c.measureText('Hg');
    a = Math.abs(m.alphabeticBaseline) / 100;
    if (!isFinite(a) || a < 0.3 || a > 1.5) a = 0.8;
    ascentCache.set(k, a);
  }
  return a;
}

const toPsdBlend = (op: GlobalCompositeOperation): any => (op === 'source-over' ? 'normal' : op === 'lighter' ? 'linear dodge' : op.replace('-', ' '));
function fromPsdBlend(b: string | undefined, warn: (message: string) => void): GlobalCompositeOperation {
  if (!b || b === 'normal' || b === 'pass through') return 'source-over';
  if (b === 'linear dodge') return 'lighter';
  const op = b.replace(' ', '-') as GlobalCompositeOperation;
  if (BLEND_MODES.some(m => m[1] === op)) return op;
  warn(`Blend mode “${b}” isn’t supported and is shown as Normal`);
  return 'source-over';
}

/** Grayscale PSD mask (white = visible) → our doc-sized alpha mask. */
function maskToAlpha(w: number, h: number, m: { canvas?: HTMLCanvasElement; left?: number; top?: number; defaultColor?: number }): Canvas {
  const out = createCanvas(w, h), x = ctx2d(out);
  const def = m.defaultColor ?? 0;
  if (def > 0) { x.fillStyle = `rgba(0,0,0,${def / 255})`; x.fillRect(0, 0, w, h); }
  if (m.canvas) {
    const mc = m.canvas, d = ctx2d(mc).getImageData(0, 0, mc.width, mc.height);
    for (let i = 0; i < d.data.length; i += 4) { d.data[i + 3] = d.data[i]; d.data[i] = d.data[i + 1] = d.data[i + 2] = 0; }
    const t = createCanvas(mc.width, mc.height); ctx2d(t).putImageData(d, 0, 0);
    x.clearRect(m.left || 0, m.top || 0, mc.width, mc.height);
    x.drawImage(t, m.left || 0, m.top || 0);
  }
  return out;
}
function alphaToMask(m: Canvas): HTMLCanvasElement {
  const d = ctx2d(m).getImageData(0, 0, m.width, m.height);
  for (let i = 0; i < d.data.length; i += 4) { const a = d.data[i + 3]; d.data[i] = d.data[i + 1] = d.data[i + 2] = a; d.data[i + 3] = 255; }
  const c = createCanvas(m.width, m.height); ctx2d(c).putImageData(d, 0, 0);
  return c;
}

function adjustFromPsd(a: any, warn: (m: string) => void = () => {}): { type: AdjustType; params: any } | null {
  const P = (t: AdjustType, p: any) => ({ type: t, params: { ...adjustDef(t).defaults(), ...p } });
  switch (a?.type) {
    case 'brightness/contrast': return P('brightnessContrast', { brightness: a.brightness ?? 0, contrast: a.contrast ?? 0 });
    case 'exposure': return P('exposure', { exposure: a.exposure ?? 0, offset: a.offset ?? 0, gamma: a.gamma ?? 1 });
    case 'vibrance': return P('vibrance', { vibrance: a.vibrance ?? 0, saturation: a.saturation ?? 0 });
    case 'hue/saturation': return P('hueSaturation', { hue: a.master?.hue ?? 0, saturation: a.master?.saturation ?? 0, lightness: a.master?.lightness ?? 0, colorize: a.colorize ? 1 : 0 });
    case 'invert': return P('invert', {});
    case 'posterize': return P('posterize', { levels: a.levels ?? 4 });
    case 'threshold': return P('threshold', { level: a.level ?? 128 });
    case 'levels': { const c = a.channels?.[0]; if (!c) return null; return P('levels', { inBlack: c.shadowInput, inWhite: c.highlightInput, outBlack: c.shadowOutput, outWhite: c.highlightOutput, gamma: c.midtoneInput ?? 1 }); }
    case 'curves': { const c = a.channels?.[0]; if (!c) return null; return P('curves', { rgb: c.map((p: any) => [p.input, p.output]) }); }
    case 'color balance': {
      if (a.preserveLuminosity === false) warn('Color Balance: preserve luminosity is always on in Halftone');
      const ch = (c: any) => ({ cyanRed: c?.cyanRed ?? 0, magentaGreen: c?.magentaGreen ?? 0, yellowBlue: c?.yellowBlue ?? 0 });
      const s = ch(a.shadows), m = ch(a.midtones), h = ch(a.highlights);
      return P('colorBalance', {
        sCR: s.cyanRed, sMG: s.magentaGreen, sYB: s.yellowBlue,
        mCR: m.cyanRed, mMG: m.magentaGreen, mYB: m.yellowBlue,
        hCR: h.cyanRed, hMG: h.magentaGreen, hYB: h.yellowBlue,
      });
    }
    case 'black & white': {
      if (a.useTint) warn('Black & White: the tint isn’t kept');
      const d = adjustDef('blackWhite').defaults();
      return P('blackWhite', {
        reds: a.reds ?? d.reds, yellows: a.yellows ?? d.yellows, greens: a.greens ?? d.greens,
        cyans: a.cyans ?? d.cyans, blues: a.blues ?? d.blues, magentas: a.magentas ?? d.magentas,
      });
    }
  }
  return null;
}
function adjustToPsd(l: Layer): any {
  const p = l.adjust!.params;
  switch (l.adjust!.type) {
    case 'brightnessContrast': return { type: 'brightness/contrast', brightness: p.brightness, contrast: p.contrast };
    case 'exposure': return { type: 'exposure', exposure: p.exposure, offset: p.offset, gamma: p.gamma };
    case 'vibrance': return { type: 'vibrance', vibrance: p.vibrance, saturation: p.saturation };
    case 'hueSaturation': return { type: 'hue/saturation', colorize: p.colorize >= 0.5, master: { hue: p.hue, saturation: p.saturation, lightness: p.lightness } };
    case 'invert': return { type: 'invert' };
    case 'posterize': return { type: 'posterize', levels: p.levels };
    case 'threshold': return { type: 'threshold', level: p.level };
    case 'levels': return { type: 'levels', channels: [{ shadowInput: p.inBlack, highlightInput: p.inWhite, shadowOutput: p.outBlack, highlightOutput: p.outWhite, midtoneInput: p.gamma }] };
    case 'curves': return { type: 'curves', channels: [p.rgb.map((q: number[]) => ({ input: Math.round(q[0]), output: Math.round(q[1]) }))] };
    case 'colorBalance': return {
      type: 'color balance', preserveLuminosity: true,
      shadows: { cyanRed: p.sCR, magentaGreen: p.sMG, yellowBlue: p.sYB },
      midtones: { cyanRed: p.mCR, magentaGreen: p.mMG, yellowBlue: p.mYB },
      highlights: { cyanRed: p.hCR, magentaGreen: p.hMG, yellowBlue: p.hYB },
    };
    case 'blackWhite': return {
      type: 'black & white', useTint: false,
      reds: p.reds, yellows: p.yellows, greens: p.greens, cyans: p.cyans, blues: p.blues, magentas: p.magentas,
    };
  }
  return null;
}

/** Pixel size from the PSD/PSB header (rows come before columns), or a message when a browser canvas can't hold it. */
function psdSizeProblem(buf: ArrayBuffer): string | null {
  if (buf.byteLength < 26) return null;
  const v = new DataView(buf);
  if (v.getUint32(0) !== 0x38425053) return null;   // '8BPS'
  const w = v.getUint32(18), h = v.getUint32(14);
  return w >= 1 && h >= 1 ? sizeProblem(w, h) : null;
}

export function readPSDFile(buf: ArrayBuffer, name: string): { doc: Doc; warnings: string[] } {
  const tooBig = psdSizeProblem(buf);
  if (tooBig) throw new Error(tooBig);
  const psd: Psd = readPsd(buf, { skipThumbnail: true });
  const doc = new Doc(psd.width, psd.height, name);
  const warnings = new Set<string>();
  const warn = (m: string) => warnings.add(m);
  const globalAngle = psd.imageResources?.globalAngle ?? 120;
  const conv = (pl: PsdLayer): Layer | null => {
    let l: Layer;
    if (pl.children) {
      l = newLayer('group', 1, 1, pl.name || 'Group');
      l.children = pl.children.map(conv).filter(Boolean) as Layer[];
      l.expanded = !!pl.opened;
    } else if ((pl as any).adjustment) {
      const a = adjustFromPsd((pl as any).adjustment, warn);
      if (!a) { warnings.add(`Adjustment “${(pl as any).adjustment.type}” isn’t supported and was skipped`); return null; }
      l = newLayer('adjustment', 1, 1, pl.name || 'Adjustment');
      l.adjust = a;
    } else {
      l = newLayer('raster', 1, 1, pl.name || 'Layer');
      if (pl.canvas) { l.canvas = pl.canvas; l.x = pl.left || 0; l.y = pl.top || 0; }
      else l.canvas = createCanvas(1, 1);
      if (pl.text) {
        const t = textFromPsd(pl.text, warn, fontAscent);
        // keep Photoshop's rendered pixels until the text is edited
        if (t) { l.kind = 'text'; l.text = t; }
      }
    }
    l.opacity = pl.opacity ?? 1;
    l.visible = !pl.hidden;
    l.clip = !!pl.clipping;
    l.blend = fromPsdBlend(pl.blendMode, warn);
    if (pl.effects && l.kind !== 'adjustment') {
      l.styles = effectsToStyles(pl.effects, globalAngle, warn, psd.patterns);
    }
    if (pl.mask && (pl.mask.canvas || pl.mask.defaultColor !== undefined)) { l.mask = maskToAlpha(doc.w, doc.h, pl.mask); l.maskEnabled = !pl.mask.disabled; }
    return l;
  };
  doc.layers = (psd.children || []).map(conv).filter(Boolean) as Layer[];
  if (!doc.layers.length) {
    const l = newLayer('raster', doc.w, doc.h, 'Background');
    if (psd.canvas) l.canvas = psd.canvas;
    doc.layers = [l];
  }
  doc.activeId = doc.layers[doc.layers.length - 1].id;
  const g = psd.imageResources?.gridAndGuidesInformation?.guides;
  if (g) for (const gd of g) (gd.direction === 'horizontal' ? doc.guidesH : doc.guidesV).push(gd.location);
  return { doc, warnings: [...warnings] };
}

export function writePSDFile(doc: Doc): { data: ArrayBuffer; warnings: string[] } {
  const warnings = new Set<string>();
  const conv = (l: Layer): PsdLayer | null => {
    const base: PsdLayer = { name: l.name, opacity: l.opacity, hidden: !l.visible, clipping: l.clip, blendMode: toPsdBlend(l.blend) };
    if (l.kind === 'group') { const fx = stylesToEffects(l.styles); if (fx) base.effects = fx; }
    if (l.mask) base.mask = { canvas: alphaToMask(l.mask), left: 0, top: 0, defaultColor: 0, disabled: !l.maskEnabled };
    if (l.kind === 'group') return { ...base, opened: l.expanded, children: l.children.map(conv).filter(Boolean) as PsdLayer[] };
    if (l.kind === 'adjustment') {
      const a = adjustToPsd(l);
      if (!a) { warnings.add(`${l.name}: this adjustment type can’t be saved to PSD`); return null; }
      return { ...base, adjustment: a } as any;
    }
    const out: PsdLayer = { ...base, canvas: l.canvas, left: l.x, top: l.y };
    const fx = stylesToEffects(l.styles);
    if (fx) out.effects = fx;
    if (l.kind === 'text' && l.text) out.text = textToPsd(l.text, fontAscent(l.text.font, l.text.bold, l.text.italic));
    return out;
  };
  const psd: Psd = { width: doc.w, height: doc.h, imageResources: { globalAngle: 120, globalAltitude: 30 } as any, children: doc.layers.map(conv).filter(Boolean) as PsdLayer[], canvas: compositeNew(doc) };
  const patterns = patternsOf(doc.all().map(l => l.styles));
  if (patterns.length) psd.patterns = patterns.map(patternToPsd);
  if (doc.guidesH.length || doc.guidesV.length) {
    psd.imageResources = { ...psd.imageResources, gridAndGuidesInformation: { guides: [...doc.guidesH.map(location => ({ location, direction: 'horizontal' as const })), ...doc.guidesV.map(location => ({ location, direction: 'vertical' as const }))] } } as any;
  }
  return { data: writePsd(psd, { generateThumbnail: true, trimImageData: true }), warnings: [...warnings] };
}
