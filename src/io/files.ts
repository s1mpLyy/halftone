import { app } from '../core/app';
import { Doc, newLayer, type Layer } from '../core/doc';
import { type Canvas, createCanvas, ctx2d, canvasToBlob, downloadBlob, el, alphaBounds } from '../core/util';
import { compositeNew, renderLayerAlone, renderList } from '../render/composite';
import { view } from '../render/view';
import { dialog, alertDialog } from '../ui/dialog';
import { select, slider, checkbox } from '../ui/controls';
import { readPSDFile, writePSDFile } from './psd';
import { deserialize, saveProjectFile } from './project';
import { cannotPaint, pixelEdit } from '../core/edit';
import { openErrorMessage, exportErrorMessage } from './errors';

export const OPEN_ACCEPT = '.png,.jpg,.jpeg,.webp,.gif,.bmp,.tif,.tiff,.psd,.psb,.svg,.avif,.ico,.halftone,image/*';

import { decodeImage, readDoc, exportDocWith, ext, baseName, EXT, type Fmt } from './codec';
export { decodeImage, ext, baseName, EXT, type Fmt };

/** Exports with PSD warnings shown as a toast. */
export const exportDoc = (doc: Doc, fmt: Fmt, quality = 0.9, k = 1) => exportDocWith(doc, fmt, quality, k, w => app.toast(w.join('. ')));

export function pickFiles(accept = OPEN_ACCEPT, multiple = true): Promise<File[]> {
  return new Promise(res => {
    const i = el('input', { type: 'file', accept, multiple }) as HTMLInputElement;
    i.onchange = () => res([...(i.files || [])]);
    i.click();
  });
}

/** Opens each file in a new tab. `handles[i]`, when given, is where Save writes `files[i]` back. */
export async function openFiles(files: File[], handles: (FileSystemFileHandle | null)[] = []): Promise<Doc[]> {
  const out: Doc[] = [];
  for (let i = 0; i < files.length; i++) {
    const f = files[i];
    try {
      const { doc, warnings } = await readDoc(f, f.name);
      if (warnings.length) app.toast(warnings.join('. '));
      doc.fileHandleName = f.name;
      doc.fileHandle = handles[i] || null;
      app.openDoc(doc);
      out.push(doc);
    } catch (err: any) {
      console.error(err);
      app.toast(await describeOpenError(f, f.name, err), 'error');
    }
  }
  return out;
}

/** Adds images as new layers in the current doc (centered). */
export async function placeFiles(files: (File | Blob)[], names?: string[]) {
  const d = app.doc;
  if (!d) { await openFiles(files as File[]); return; }
  for (let i = 0; i < files.length; i++) {
    const f = files[i]; const name = names?.[i] || (f as File).name || 'Pasted';
    try {
      let c: Canvas;
      if (ext(name) === 'psd' || ext(name) === 'psb') { const { doc } = readPSDFile(await f.arrayBuffer(), name); c = compositeNew(doc); }
      else c = await decodeImage(f, name);
      placeCanvas(c, baseName(name));
    } catch (err: any) { console.error(err); app.toast((await describeOpenError(f, name, err)).replace('Couldn’t open', 'Couldn’t place'), 'error'); }
  }
}
/** A plain-language message for a file that failed to open, looking at its first bytes to name the format. */
export async function describeOpenError(f: Blob, name: string, err: unknown): Promise<string> {
  let head: Uint8Array | undefined;
  try { head = new Uint8Array(await f.slice(0, 16).arrayBuffer()); } catch { /* unreadable */ }
  return openErrorMessage(name, err, { size: f.size, head });
}

export function placeCanvas(c: Canvas, name: string, at?: { x: number; y: number }) {
  const d = app.doc!;
  d.transact('Place ' + name, () => {
    const l = newLayer('raster', 1, 1, name);
    l.canvas = c;
    l.x = at ? at.x : Math.round((d.w - c.width) / 2); l.y = at ? at.y : Math.round((d.h - c.height) / 2);
    d.addLayer(l);
  });
}

/** Downloads the image in `fmt`. Shows a message and returns null when encoding fails. */
export async function saveAs(doc: Doc, fmt: Fmt, quality = 0.9, k = 1): Promise<Blob | null> {
  let blob: Blob;
  try { blob = await exportDoc(doc, fmt, quality, k); }
  catch (err) { console.error(err); app.toast(exportErrorMessage(doc.name, EXT[fmt], err), 'error'); return null; }
  downloadBlob(blob, `${doc.name}.${EXT[fmt]}`);
  if (fmt === 'psd' || fmt === 'halftone') { doc.dirty = false; app.events.emit('docs'); }
  return blob;
}

export function exportDialog(initial: Fmt = 'png') {
  const d = app.doc; if (!d) return;
  const o = { fmt: initial, quality: 0.9, scale: 1 };
  const info = el('div', { class: 'hint' });
  const prev = createCanvas(1, 1); prev.className = 'export-prev';
  let token = 0;
  const update = async () => {
    const t = ++token;
    const nw = Math.round(d.w * o.scale), nh = Math.round(d.h * o.scale);
    info.textContent = `${nw} × ${nh} px · estimating size…`;
    try {
      const b = await exportDoc(d, o.fmt, o.quality, o.scale);
      if (t !== token) return;
      info.textContent = `${nw} × ${nh} px · ${(b.size / 1024 / 1024 >= 1 ? (b.size / 1024 / 1024).toFixed(2) + ' MB' : Math.max(1, Math.round(b.size / 1024)) + ' KB')}`;
      if (['jpeg', 'webp', 'png', 'gif', 'bmp'].includes(o.fmt)) {
        const bmp = await createImageBitmap(b); const k = Math.min(1, 320 / bmp.width, 200 / bmp.height);
        prev.width = Math.max(1, Math.round(bmp.width * k)); prev.height = Math.max(1, Math.round(bmp.height * k));
        ctx2d(prev).drawImage(bmp, 0, 0, prev.width, prev.height);
      }
    } catch (e: any) { if (t === token) info.textContent = exportErrorMessage('this image', EXT[o.fmt], e); }
  };
  let tm: any; const later = () => { clearTimeout(tm); tm = setTimeout(update, 250); };
  dialog('Export', [
    select('Format', o, 'fmt', [['PNG', 'png'], ['JPEG', 'jpeg'], ['WebP', 'webp'], ['GIF', 'gif'], ['BMP', 'bmp'], ['TIFF', 'tiff'], ['SVG', 'svg'], ['PDF', 'pdf'], ['PSD (layers)', 'psd'], ['Halftone project (keeps everything editable)', 'halftone']], later),
    slider('Quality', o, 'quality', 0.05, 1, 0.01, later),
    slider('Scale', o, 'scale', 0.05, 4, 0.05, later, '×'),
    info, prev,
  ], { ok: 'Download', onOk: async () => { if (!(await saveAs(d, o.fmt, o.quality, o.scale))) return false; } });
  update();
}

// ---------------- Clipboard ----------------
let internalClip: { canvas: Canvas; x: number; y: number } | null = null;

function selectionContent(merged: boolean): { canvas: Canvas; x: number; y: number } | null {
  const d = app.doc!; const l = d.active;
  let src: Canvas;
  if (merged) src = compositeNew(d);
  else { if (!l || l.kind === 'group' || l.kind === 'adjustment') return null; src = renderLayerAlone(d, { ...l, opacity: 1, styles: null } as Layer); }
  const c = createCanvas(d.w, d.h), x = ctx2d(c);
  x.drawImage(src, 0, 0);
  if (d.selection) { x.globalCompositeOperation = 'destination-in'; x.drawImage(d.selection, 0, 0); }
  const b = alphaBounds(c); if (!b) return null;
  const out = createCanvas(b.w, b.h); ctx2d(out).drawImage(c, -b.x, -b.y);
  return { canvas: out, x: b.x, y: b.y };
}

export async function copy(merged = false, cut = false) {
  const d = app.doc; if (!d) return;
  const r = selectionContent(merged);
  if (!r) { app.toast('Nothing to copy here', 'error'); return; }
  internalClip = r;
  try {
    const blob = await canvasToBlob(r.canvas);
    await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
  } catch { /* system clipboard may be unavailable; internal copy still works */ }
  if (cut) clearSelectionPixels('Cut');
  app.toast(cut ? 'Cut' : merged ? 'Copied merged' : 'Copied');
}

export function clearSelectionPixels(label = 'Clear') {
  const d = app.doc!, l = d.active;
  const target = d.editMask && l?.mask ? 'mask' : 'pixels';
  const why = cannotPaint(d, l, target); if (why) { app.toast(why, 'error'); return; }
  if (!d.selection) {
    if (target === 'pixels') { d.transact('Delete Layer', () => d.removeLayer(l!)); }
    return;
  }
  pixelEdit(d, l!, target, { x: 0, y: 0, w: d.w, h: d.h }, label, x => {
    if (target === 'mask') { x.globalCompositeOperation = 'destination-out'; x.drawImage(d.selection!, 0, 0); }
    else { x.globalCompositeOperation = 'destination-out'; x.drawImage(d.selection!, 0, 0); }
  });
}

export async function paste() {
  // Prefer the system clipboard (so images copied in other apps work); fall back to the internal one.
  try {
    if (navigator.clipboard?.read) {
      const items = await navigator.clipboard.read();
      for (const it of items) {
        const type = it.types.find(t => t.startsWith('image/'));
        if (type) { const b = await it.getType(type); return pasteBlob(b); }
      }
    }
  } catch { /* permission denied etc. */ }
  if (internalClip) {
    if (!app.doc) return newFromCanvas(internalClip.canvas, 'Pasted');
    placeCanvas(internalClip.canvas, 'Pasted', { x: internalClip.x, y: internalClip.y });
    return;
  }
  app.toast('Clipboard has no image. Press Ctrl+V in the page to paste from other apps.', 'error');
}
export async function pasteBlob(b: Blob) {
  let c: Canvas;
  try { c = await decodeImage(b, 'pasted.' + (b.type.split('/')[1] || 'png')); }
  catch (err) { console.error(err); app.toast('Couldn’t paste: the clipboard image is in a format this browser can’t read. Try copying it as PNG, or save it and open the file.', 'error'); return; }
  if (!app.doc) newFromCanvas(c, 'Pasted');
  else placeCanvas(c, 'Pasted');
}
export function newFromCanvas(c: Canvas, name: string) {
  const d = new Doc(c.width, c.height, name);
  const l = newLayer('raster', c.width, c.height, 'Background'); l.canvas = c;
  d.layers = [l]; d.activeId = l.id;
  app.openDoc(d);
}

export function newDocFromClipboardDialog() {
  if (!internalClip) { alertDialog('New from clipboard', 'Copy something first.'); return; }
  newFromCanvas(internalClip.canvas, 'Clipboard');
}

void renderList; void checkbox; void view;
