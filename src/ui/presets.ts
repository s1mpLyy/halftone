// The Presets panel: ready-made and saved looks, how strong they are, and saving new ones.
import { app } from '../core/app';
import type { Layer } from '../core/doc';
import { createCanvas, ctx2d, el } from '../core/util';
import { BUILT_IN, addPreset, compositeWithoutPreset, deletePreset, isPartial, makePreset, presetLayers, presetMark, presetSources, renamePreset, savedPresets, usePreset } from '../core/presets';
import { MAX_AMOUNT, type Preset, applySteps } from '../ops/presets';
import { view } from '../render/view';
import { checkbox, slider } from './controls';
import { confirmDialog, dialog } from './dialog';

const OWN = 'Yours', THUMB = 168;

export function presetsDialog(saving = false) {
  const d = app.doc!, before = d.capture();
  const mark = presetMark(d);
  const groups = () => [{ name: OWN, presets: savedPresets() }, ...BUILT_IN];
  const found = mark && groups().find(g => g.presets.some(p => p.id === mark.id));
  const s = { group: saving ? OWN : found?.name ?? BUILT_IN[0].name, current: found?.presets.find(p => p.id === mark!.id) ?? null as Preset | null, pct: Math.round((mark?.amount ?? 1) * 100), show: true };

  // ---- the photo in small, once with each look ----
  let whole = view.comp;
  if (mark) whole = compositeWithoutPreset(d); else view.flush();
  const side = Math.min(whole.width, whole.height), small = createCanvas(THUMB, THUMB), sx = ctx2d(small);
  sx.imageSmoothingQuality = 'high';
  sx.drawImage(whole, (whole.width - side) / 2, (whole.height - side) / 2, side, side, 0, 0, THUMB, THUMB);
  const pixels = sx.getImageData(0, 0, THUMB, THUMB), thumbs = new Map<string, HTMLCanvasElement>();
  const thumb = (p: Preset | null) => {
    let c = thumbs.get(p?.id ?? '');
    if (!c) {
      const img = new ImageData(new Uint8ClampedArray(pixels.data), THUMB, THUMB);
      if (p) applySteps(p.steps, img.data);
      c = createCanvas(THUMB, THUMB); ctx2d(c).putImageData(img, 0, 0);
      thumbs.set(p?.id ?? '', c);
    }
    return c;
  };

  // ---- changing the picture ----
  let hidden: Layer[] = [];
  const reveal = () => { for (const l of hidden) l.visible = true; hidden = []; s.show = true; showBox.checked = true; };
  const changed = () => { d.events.emit('layers'); view.invalidate(); };
  /** A new look starts at full strength. Choosing the one in use changes nothing. */
  const choose = (p: Preset | null) => {
    if (p && p.id === s.current?.id) return;
    reveal();
    s.current = p; s.pct = 100;
    usePreset(d, p); changed(); render();
  };
  const strength = slider('Strength', s, 'pct', 0, MAX_AMOUNT * 100, 1, v => { if (!s.current) return; reveal(); usePreset(d, s.current, v / 100); changed(); }, '%');
  const show = checkbox('Preview', s, 'show', on => {
    if (on) reveal(); else { hidden = presetLayers(d).filter(l => l.visible); for (const l of hidden) l.visible = false; }
    changed();
  });
  const showBox = show.querySelector('input') as HTMLInputElement;

  // ---- controls ----
  const tabs = el('div', { class: 'pr-groups', role: 'tablist', 'aria-label': 'Preset groups' });
  const tiles = el('div', { class: 'pr-tiles' });
  const own = el('div', { class: 'pr-own' });
  const fail = (what: string, err: unknown) => app.toast(`${what} The browser’s storage may be full or turned off.${err instanceof Error && err.name ? ` (${err.name})` : ''}`, 'error');
  const tile = (name: string, on: boolean, pic: Node, action: () => void) =>
    el('button', { class: 'pr-tile' + (on ? ' on' : ''), title: name, 'aria-pressed': String(on), onclick: action }, el('span', { class: 'pr-pic' }, pic), el('span', { class: 'pr-name' }, name));
  const render = () => {
    const all = groups(), focused = [tabs, tiles].find(x => x.contains(document.activeElement)), at = focused ? [...focused.children].indexOf(document.activeElement!) : -1;
    tabs.replaceChildren(...all.map(g => el('button', { class: 'pr-group' + (g.name === s.group ? ' on' : ''), role: 'tab', 'aria-selected': String(g.name === s.group), onclick: () => { s.group = g.name; render(); tiles.scrollTo(0, 0); } }, g.name)));
    tiles.replaceChildren(
      ...(s.group === OWN ? [tile('Save current…', false, document.createTextNode('+'), startSaving)] : []),
      tile('Original', !s.current, thumb(null), () => choose(null)),
      ...all.find(g => g.name === s.group)!.presets.map(p => tile(p.name, p.id === s.current?.id, thumb(p), () => choose(p))));
    const mine = s.group === OWN && s.current && all[0].presets.find(p => p.id === s.current!.id);
    own.replaceChildren(...(mine ? [el('button', { class: 'btn', onclick: () => rename(mine) }, 'Rename…'), el('button', { class: 'btn', onclick: () => remove(mine) }, 'Delete…')] : []));
    (strength as any).setValue(s.pct);
    strength.querySelectorAll('input').forEach(i => { i.disabled = !s.current; });
    showBox.disabled = !s.current;
    if (focused) (focused.children[at] as HTMLElement | undefined)?.focus(); // drawing the buttons again would lose it
  };

  // ---- saved presets ----
  const startSaving = () => {
    reveal(); changed();
    if (!presetSources(d).length) { app.toast('Add an adjustment layer or choose a look first. Then you can save those settings as a preset.', 'error'); return; }
    savePresetDialog((name, from) => {
      const undone = d.capture(), p = makePreset(d, name, from);
      try { addPreset(p); } catch (err) { d.restore(undone); fail('The preset couldn’t be saved.', err); return false; }
      // the picture already looks like this, so the new preset is the one in use
      s.current = p; s.pct = 100; s.group = OWN;
      changed(); render();
      app.toast(`Saved “${name}” to Yours`);
    });
  };
  const rename = (p: Preset) => {
    const name = nameField(p.name);
    dialog('Rename Preset', [name.row], { ok: 'Rename', onOk: () => {
      const v = name.value(); if (!v) return false;
      try { renamePreset(p.id, v); } catch (err) { fail('The preset couldn’t be renamed.', err); return false; }
      if (s.current?.id === p.id) s.current = { ...s.current, name: v };
      render();
    } });
  };
  const remove = async (p: Preset) => {
    if (!await confirmDialog('Delete Preset', `Delete “${p.name}”? Pictures that use it keep their look.`, 'Delete')) return;
    try { deletePreset(p.id); } catch (err) { fail('The preset couldn’t be deleted.', err); return; }
    if (s.current?.id === p.id) s.current = null;
    render();
  };

  let putBack = () => {};
  const panel = dialog('Presets', [el('div', { class: 'pr', 'data-own-enter': true }, tabs, tiles, own), strength], {
    ok: 'Done', side: true, extraButtons: [show],
    onOk: () => {
      putBack();
      reveal();
      const m = presetMark(d);
      d.history.pushSnapshot(m ? 'Preset' + (s.current ? ': ' + s.current.name : '') : 'Remove Preset', before, d.capture());
      changed();
    },
    onCancel: () => { putBack(); d.restore(before); view.invalidate(); },
  });
  render();
  putBack = view.makeRoomFor(panel.el);
  tiles.querySelector('.on')?.scrollIntoView({ block: 'nearest', inline: 'center' });
  if (saving) startSaving();
}

/** Opens the panel with the form for a new preset. */
export function savePreset() {
  if (!presetSources(app.doc!).length) { app.toast('Add an adjustment layer or choose a look first. Then you can save those settings as a preset.', 'error'); return; }
  presetsDialog(true);
}

function nameField(value = '') {
  const input = el('input', { class: 'num wide', value, maxlength: 40, 'aria-label': 'Preset name' }) as HTMLInputElement;
  return { row: el('label', { class: 'row' }, el('span', {}, 'Name'), input), input, value: () => { const v = input.value.trim(); if (!v) input.focus(); return v; } };
}

function savePresetDialog(save: (name: string, from: Layer[]) => boolean | void) {
  const layers = presetSources(app.doc!), partial = new Set(layers.filter(isPartial));
  const on: Record<number, boolean> = {};
  for (const l of layers) on[l.id] = !partial.has(l) || partial.size === layers.length;
  const name = nameField();
  dialog('New Preset', [name.row, el('div', { class: 'pr-head' }, 'Settings to include'),
    ...layers.map(l => checkbox(l.name + (partial.has(l) ? ' (changes only part of this picture)' : ''), on, String(l.id))),
    el('p', { class: 'hint' }, 'A preset changes the whole picture, or the selection if there is one. Masks aren’t saved with it.')],
  { ok: 'Save', onOk: () => {
    const v = name.value(), from = layers.filter(l => on[l.id]);
    if (!v) { app.toast('Give the preset a name', 'error'); return false; }
    if (!from.length) { app.toast('Choose at least one setting', 'error'); return false; }
    return save(v, from);
  } });
}
