// Presets in an image: a preset adds ordinary adjustment layers, marked so the next one can take their place.
// Works the same way as in the iPhone and Android apps, and uses the same file of looks.
import builtIn from '../../ios/HalftoneCore/Sources/HalftoneCore/Resources/presets.json';
import { adjustDef } from '../ops/adjust';
import { type Preset, type PresetGroup, decodePresets, encodePresets, scaleStep } from '../ops/presets';
import { type Doc, type Layer, bump, newLayer } from './doc';
import { type Canvas, cloneCanvas, createCanvas, ctx2d } from './util';
import { renderList } from '../render/composite';

export const BUILT_IN: PresetGroup[] = decodePresets(builtIn);

/** Layers added by the preset in use, bottom to top. */
export const presetLayers = (d: Doc) => d.layers.filter(l => l.preset);
export const presetMark = (d: Doc) => presetLayers(d).at(-1)?.preset ?? null;

/**
 * Shows a preset instead of the one in use, or none. It goes on top of the picture, limited to the selection if there is one.
 * Not an undo step by itself, because it runs for every move of the strength slider.
 */
export function usePreset(d: Doc, p: Preset | null, amount = 1) {
  const old = presetLayers(d), steps = p ? p.steps.map(s => scaleStep(s, amount)) : [];
  const set = (l: Layer, i: number) => { const s = steps[i]; l.adjust = { type: s.type, params: s.params }; l.opacity = s.opacity; l.preset = { id: p!.id, amount }; bump(l); };
  // the same preset at another strength keeps its layers
  if (p && old.length === steps.length && old.every((l, i) => l.preset!.id === p.id && l.adjust?.type === steps[i].type)) { old.forEach(set); return; }
  const mask = d.selection || old[0]?.mask || null;
  const at = old.length ? d.layers.indexOf(old[0]) : d.layers.length;
  const added = steps.map((s, i) => {
    const l = newLayer('adjustment', 1, 1, `${p!.name}: ${adjustDef(s.type).label}`);
    set(l, i); l.mask = mask && cloneCanvas(mask);
    return l;
  });
  d.layers = [...d.layers.slice(0, at), ...added, ...d.layers.slice(at).filter(l => !l.preset)];
  // the layer being worked on stays active, so painting and filters keep working on the photo
  if (!d.active) d.activeId = (d.layers[at - 1] || d.layers.at(-1))?.id ?? 0;
}

/** Adjustments a new preset can be made from. Those inside groups or clipped to a layer change only that part of the picture. */
export const presetSources = (d: Doc) => d.layers.filter(l => l.kind === 'adjustment' && l.adjust && l.visible && !l.clip && l.opacity > 0);

/** Makes a preset from adjustment layers, which then count as this preset. */
export function makePreset(d: Doc, name: string, from: Layer[]): Preset {
  const p: Preset = { id: newId(), name, steps: from.map(l => ({ type: l.adjust!.type, params: structuredClone(l.adjust!.params), opacity: l.opacity })) };
  for (const l of d.layers) l.preset = from.includes(l) ? { id: p.id, amount: 1 } : null;
  return p;
}
// randomUUID exists only on https and localhost
const newId = () => crypto.randomUUID?.() ?? Date.now().toString(36) + Math.random().toString(36).slice(2, 10);

/** The picture as it is without the preset in use. */
export function compositeWithoutPreset(d: Doc): Canvas {
  const c = createCanvas(d.w, d.h);
  renderList(d, d.layers.filter(l => !l.preset), c, {});
  return c;
}

/** True when a layer's mask hides part of the picture. */
export function isPartial(l: Layer): boolean {
  if (!l.mask || !l.maskEnabled) return false;
  const px = ctx2d(l.mask).getImageData(0, 0, l.mask.width, l.mask.height).data;
  for (let i = 3; i < px.length; i += 4) if (px[i] !== 255) return true;
  return false;
}

// ---------------- saved presets ----------------
const KEY = 'halftone.presets';
/** Presets saved in this browser, newest first. */
export function savedPresets(): Preset[] {
  try { const s = localStorage.getItem(KEY); return s ? decodePresets(JSON.parse(s)).flatMap(g => g.presets) : []; } catch { return []; }
}
/** Reads the list again before changing it, so another tab's presets aren't lost. Throws when the browser won't store it. */
function change(f: (list: Preset[]) => Preset[]) { localStorage.setItem(KEY, JSON.stringify(encodePresets([{ name: 'Yours', presets: f(savedPresets()) }]))); }
export const addPreset = (p: Preset) => change(l => [p, ...l]);
export const renamePreset = (id: string, name: string) => change(l => l.map(p => (p.id === id ? { ...p, name } : p)));
export const deletePreset = (id: string) => change(l => l.filter(p => p.id !== id));
