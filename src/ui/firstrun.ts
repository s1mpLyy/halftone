// First-run experience: the sample images on the start screen and the one-time tips card.
import { app } from '../core/app';
import { el } from '../core/util';
import { readDoc } from '../io/codec';
import { describeOpenError } from '../io/files';

export interface Sample { id: string; title: string; file?: string; credit: string; tip: string }

/** Photos are public domain or CC0 (see public/samples/CREDITS.md). `poster` is drawn in code. */
export const SAMPLES: Sample[] = [
  { id: 'poster', title: 'Layered poster', credit: 'Made in Halftone', tip: 'Double-click the text layer in Layers to edit it, or open Layer › Layer style… for effects.' },
  { id: 'portrait', title: 'Portrait', file: 'astronaut.jpg', credit: 'NASA, public domain', tip: 'Try Layer › Remove background. It runs on your device; nothing is uploaded.' },
  { id: 'coffee', title: 'Coffee', file: 'coffee.jpg', credit: 'Rachel Michetti, CC0', tip: 'Try Image › Adjustments › Curves…, or Layer › New adjustment layer to keep it editable.' },
  { id: 'cat', title: 'Cat', file: 'cat.jpg', credit: 'Stefan van der Walt, CC0', tip: 'Try Select › Subject, then Filter › Blur on the inverse (Ctrl+Shift+I) for a portrait look.' },
  { id: 'launch', title: 'Launch', file: 'rocket.jpg', credit: 'SpaceX, public domain', tip: 'Try the Spot Healing brush (J) on the clouds, or Filter for creative looks.' },
];

/** Opens a sample as a new tab. Photos are fetched from /samples (precached, so they work offline). */
export async function openSample(id: string, drawPoster: () => void): Promise<boolean> {
  const s = SAMPLES.find(x => x.id === id);
  if (!s) return false;
  if (!s.file) { drawPoster(); app.toast(s.tip); return true; }
  let blob: Blob;
  try {
    const r = await fetch(`samples/${s.file}`);
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    blob = await r.blob();
  } catch {
    app.toast(`Couldn’t load the ${s.title} sample. ${navigator.onLine === false ? 'You’re offline and it isn’t cached yet; reconnect and try again.' : 'Check your connection and try again.'}`, 'error');
    return false;
  }
  try {
    const { doc } = await readDoc(blob, s.file);
    doc.name = s.title; doc.dirty = false;
    app.openDoc(doc);
    app.toast(s.tip);
    return true;
  } catch (err) { app.toast(await describeOpenError(blob, s.file, err), 'error'); return false; }
}

/** The row of sample cards for the start screen. */
export function sampleRow(drawPoster: () => void): HTMLElement {
  const row = el('div', { class: 'samples', role: 'list' });
  for (const s of SAMPLES) {
    const img = s.file
      ? el('img', { src: `samples/${s.file}`, alt: '', loading: 'lazy', decoding: 'async' })
      : el('div', { class: 'poster-thumb' }, el('span', {}, 'Aa'));
    const b = el('button', { class: 'sample', role: 'listitem', 'data-sample': s.id, title: `Open the ${s.title} sample (${s.credit})` },
      img, el('span', { class: 'sample-name' }, s.title));
    b.onclick = async () => { b.disabled = true; try { await openSample(s.id, drawPoster); } finally { b.disabled = false; } };
    row.append(b);
  }
  return row;
}

// ---------------- tips card ----------------
const SEEN = 'halftone.tips-seen';
const seen = () => { try { return localStorage.getItem(SEEN) === '1'; } catch { return true; } };
let card: HTMLElement | null = null;

export function hideTips(remember = true) {
  card?.remove(); card = null;
  if (remember) try { localStorage.setItem(SEEN, '1'); } catch { /* private mode */ }
}

/** Shows the tips card in `host`. Without `force`, only the first time an image is opened. */
export function showTips(host: HTMLElement, onShortcuts: () => void, force = false) {
  if (card || (!force && seen())) return;
  const tip = (k: string, t: string) => el('li', {}, el('b', {}, k), ' ', t);
  card = el('div', { class: 'tips', role: 'dialog', 'aria-label': 'Getting started' },
    el('div', { class: 'tips-head' }, el('span', {}, 'Getting started'),
      el('button', { class: 'icon-btn xs', title: 'Close', 'aria-label': 'Close tips', onclick: () => hideTips() }, '×')),
    el('ul', {},
      tip('Tools', 'are on the left. Hover one for its shortcut; right-click for related tools.'),
      tip('Layers', 'are on the right. Every edit goes to the selected layer.'),
      tip('Undo', 'anything with Ctrl+Z, or click a step in History.'),
      tip('Your work', 'stays in this browser. Nothing is uploaded, and open images are autosaved.')),
    el('div', { class: 'tips-foot' },
      el('button', { class: 'btn', onclick: () => { hideTips(); onShortcuts(); } }, 'Keyboard shortcuts'),
      el('button', { class: 'btn primary', onclick: () => hideTips() }, 'Got it')));
  host.append(card);
}
