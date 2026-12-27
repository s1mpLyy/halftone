// Presets: named looks made of adjustments. No DOM here, so it runs anywhere.
// The JSON is the same in the iPhone and Android apps (see ios/HalftoneCore/.../Resources/presets.json).
import { adjustDef, adjuster, type AdjustType, type Pt } from './adjust';

export interface PresetStep { type: AdjustType; params: any; opacity: number; }
export interface Preset { id: string; name: string; steps: PresetStep[]; }
export interface PresetGroup { name: string; presets: Preset[]; }
/** Which preset a layer belongs to and how strong it is, so the preset can be changed or replaced later. */
export interface PresetMark { id: string; amount: number; }

/** The strongest setting; 1 is as designed. */
export const MAX_AMOUNT = 2;
const CHANNELS = ['rgb', 'r', 'g', 'b'] as const;
const clamp = (v: number, a: number, b: number) => (v < a ? a : v > b ? b : v);

/** A step at another strength: 0 changes nothing, 1 is as designed and 2 goes twice as far. */
export function scaleStep(s: PresetStep, amount: number): PresetStep {
  const fades = s.type === 'blackWhite' || s.type === 'invert' || s.type === 'threshold' || s.type === 'posterize' || (s.type === 'hueSaturation' && s.params.colorize >= 0.5);
  if (fades) return { type: s.type, params: structuredClone(s.params), opacity: s.opacity * Math.min(1, amount) }; // on or off, so these fade
  const params = structuredClone(s.params);
  if (s.type === 'curves') for (const c of CHANNELS) params[c] = params[c].map(([x, y]: Pt) => [x, clamp(x + (y - x) * amount, 0, 255)]);
  else for (const p of adjustDef(s.type).params) params[p.key] = clamp(p.def + (params[p.key] - p.def) * amount, p.min, p.max);
  return { type: s.type, params, opacity: s.opacity };
}

/** Applies a look to RGBA pixels in place, for thumbnails. */
export function applySteps(steps: PresetStep[], d: Uint8ClampedArray) {
  for (const s of steps) {
    const before = s.opacity < 1 ? d.slice() : null;
    adjuster(s.type, s.params)(d);
    if (before) for (let i = 0; i < d.length; i++) d[i] = before[i] + (d[i] - before[i]) * s.opacity;
  }
}

function readStep(s: any): PresetStep | null {
  const def = s && adjustDef(s.type);
  if (!def) return null;
  const params = def.defaults(), given = s.params || {};
  for (const p of def.params) if (Number.isFinite(given[p.key])) params[p.key] = clamp(given[p.key], p.min, p.max);
  if (s.type === 'curves') for (const c of CHANNELS) {
    const pts = Array.isArray(given[c]) ? given[c].filter((q: any) => Array.isArray(q) && Number.isFinite(q[0]) && Number.isFinite(q[1])) : [];
    if (pts.length > 1) params[c] = pts.map((q: Pt) => [clamp(q[0], 0, 255), clamp(q[1], 0, 255)]);
  }
  return { type: s.type, params, opacity: Number.isFinite(s.opacity) ? clamp(s.opacity, 0, 1) : 1 };
}

/** Reads a presets file. Presets with adjustments that don't exist here, from a newer version, are left out. */
export function decodePresets(j: any): PresetGroup[] {
  if (j?.format !== 'halftone-presets' || !Array.isArray(j.groups)) throw new Error('This isn’t a file with Halftone presets, or it is damaged');
  return j.groups.map((g: any) => ({
    name: String(g?.name ?? ''),
    presets: (Array.isArray(g?.presets) ? g.presets : []).flatMap((p: any): Preset[] => {
      if (typeof p?.id !== 'string' || typeof p.name !== 'string' || !Array.isArray(p.steps) || !p.steps.length) return [];
      const steps = p.steps.map(readStep);
      return steps.includes(null) ? [] : [{ id: p.id, name: p.name, steps }];
    }),
  }));
}
export const encodePresets = (groups: PresetGroup[]) => ({ format: 'halftone-presets', version: 1, groups });
