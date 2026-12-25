// Open and save through the File System Access API, so Save writes back to the file you opened.
// Browsers without it (Firefox, Safari) fall back to the file input and downloads.
import { app } from '../core/app';
import type { Doc } from '../core/doc';
import { openFiles, pickFiles, exportDoc, saveAs, ext, baseName, EXT, type Fmt } from './files';
import { addRecent } from './storage';
import { exportErrorMessage } from './errors';

export const canPickFiles = () => typeof window.showOpenFilePicker === 'function';
export const canSaveFiles = () => typeof window.showSaveFilePicker === 'function';

const OPEN_TYPES: FilePickerAcceptType[] = [{
  description: 'Images and Halftone projects',
  accept: {
    'image/*': ['.png', '.jpg', '.jpeg', '.webp', '.gif', '.bmp', '.tif', '.tiff', '.svg', '.avif', '.ico'],
    'image/vnd.adobe.photoshop': ['.psd', '.psb'],
    'application/x-halftone': ['.halftone'],
  },
}];

const SAVE_TYPES: Record<Fmt, FilePickerAcceptType> = {
  halftone: { description: 'Halftone project (keeps everything editable)', accept: { 'application/x-halftone': ['.halftone'] } },
  psd: { description: 'Photoshop document (layers)', accept: { 'image/vnd.adobe.photoshop': ['.psd'] } },
  png: { description: 'PNG image', accept: { 'image/png': ['.png'] } },
  jpeg: { description: 'JPEG image', accept: { 'image/jpeg': ['.jpg', '.jpeg'] } },
  webp: { description: 'WebP image', accept: { 'image/webp': ['.webp'] } },
  gif: { description: 'GIF image', accept: { 'image/gif': ['.gif'] } },
  bmp: { description: 'BMP image', accept: { 'image/bmp': ['.bmp'] } },
  tiff: { description: 'TIFF image', accept: { 'image/tiff': ['.tif', '.tiff'] } },
  svg: { description: 'SVG image', accept: { 'image/svg+xml': ['.svg'] } },
  pdf: { description: 'PDF document', accept: { 'application/pdf': ['.pdf'] } },
};

/** The format a file name implies, or null for extensions Halftone can't write. */
export function fmtFromName(name: string): Fmt | null {
  const e = ext(name);
  const map: Record<string, Fmt> = { halftone: 'halftone', json: 'halftone', psd: 'psd', png: 'png', jpg: 'jpeg', jpeg: 'jpeg', webp: 'webp', gif: 'gif', bmp: 'bmp', tif: 'tiff', tiff: 'tiff', svg: 'svg', pdf: 'pdf' };
  return map[e] || null;
}

const isAbort = (e: any) => e?.name === 'AbortError';

async function permitted(h: FileSystemHandle, mode: 'read' | 'readwrite') {
  if (!h.queryPermission) return true;   // browsers without the permission methods grant access with the handle
  if ((await h.queryPermission({ mode })) === 'granted') return true;
  return (await h.requestPermission?.({ mode })) === 'granted';
}

// ---------------- Open ----------------
export async function openWithPicker() {
  if (!canPickFiles()) { await openFiles(await pickFiles()); return; }
  let handles: FileSystemFileHandle[];
  try { handles = await window.showOpenFilePicker!({ id: 'halftone-open', multiple: true, types: OPEN_TYPES }); }
  catch (e) { if (!isAbort(e)) app.toast('Couldn’t open the file picker: ' + ((e as any)?.message || e), 'error'); return; }
  await openHandles(handles);
}

/** Opens files we hold handles for (picker, drag and drop, OS "Open with", recent files). */
export async function openHandles(handles: readonly FileSystemHandle[]): Promise<Doc[]> {
  const fh = handles.filter((h): h is FileSystemFileHandle => h.kind === 'file');
  const files: File[] = [], kept: FileSystemFileHandle[] = [];
  for (const h of fh) {
    try {
      if (!(await permitted(h, 'read'))) { app.toast(`No permission to read ${h.name}`, 'error'); continue; }
      files.push(await h.getFile()); kept.push(h);
    } catch (e: any) { app.toast(`Couldn’t open ${h.name}. ${e?.name === 'NotFoundError' ? 'It was moved or deleted since you last opened it.' : 'The browser couldn’t read it' + (e?.message ? ` (${e.message})` : '') + '.'}`, 'error'); }
  }
  const docs = await openFiles(files, kept);
  for (const d of docs) if (d.fileHandle) await addRecent(d.fileHandle);
  app.events.emit('docs');
  return docs;
}

// ---------------- Save ----------------
const flattenWarned = new WeakSet<Doc>();
const keepsLayers = (f: Fmt) => f === 'halftone' || f === 'psd';

async function writeTo(doc: Doc, handle: FileSystemFileHandle, fmt: Fmt) {
  if (!(await permitted(handle, 'readwrite'))) throw new Error(`No permission to write ${handle.name}`);
  const blob = await exportDoc(doc, fmt, 0.92);
  const w = await handle.createWritable();
  try { await w.write(blob); await w.close(); }
  catch (e) { await w.abort().catch(() => {}); throw e; }
  doc.fileHandle = handle; doc.fileHandleName = handle.name;
  doc.dirty = false;
  await addRecent(handle);
  app.events.emit('docs');
  const flat = !keepsLayers(fmt) && (doc.all().length > 1 || doc.all().some(l => l.kind !== 'raster'));
  if (flat && !flattenWarned.has(doc)) {
    flattenWarned.add(doc);
    app.toast(`Saved ${handle.name}. ${EXT[fmt].toUpperCase()} files hold one flat image, so use Save as… with .halftone or .psd to keep layers.`);
  } else app.toast(`Saved ${handle.name}`);
}

/** Ctrl+S: write back to the file this image came from, or ask where to save it. */
export async function save(doc: Doc) {
  const fmt = doc.fileHandle && fmtFromName(doc.fileHandle.name);
  if (doc.fileHandle && fmt) {
    try { await writeTo(doc, doc.fileHandle, fmt); return; }
    catch (e: any) {
      if (isAbort(e)) return;
      app.toast(`${exportErrorMessage(doc.fileHandle.name, fmt, e).replace(/^Couldn’t export (.*) as \w+\./, 'Couldn’t save to $1.')} Choose where to save instead.`, 'error');
    }
  }
  await saveAsPicker(doc, fmt || 'halftone');
}

/** Save as…: pick a file (and so a format) with the system dialog. Falls back to a download. */
export async function saveAsPicker(doc: Doc, prefer: Fmt = 'halftone') {
  if (!canSaveFiles()) { await saveAs(doc, prefer); return; }
  const order: Fmt[] = [prefer, ...(Object.keys(SAVE_TYPES) as Fmt[]).filter(f => f !== prefer)];
  let handle: FileSystemFileHandle;
  try {
    handle = await window.showSaveFilePicker!({
      id: 'halftone-save',
      suggestedName: `${doc.name}.${EXT[prefer]}`,
      types: order.map(f => SAVE_TYPES[f]),
      excludeAcceptAllOption: true,
      ...(doc.fileHandle ? { startIn: doc.fileHandle } : {}),
    });
  } catch (e: any) { if (!isAbort(e)) app.toast('Couldn’t open the save dialog: ' + (e?.message || e), 'error'); return; }
  const fmt = fmtFromName(handle.name) || prefer;
  try {
    await writeTo(doc, handle, fmt);
    doc.name = baseName(handle.name);
    app.events.emit('docs');
  } catch (e: any) { if (!isAbort(e)) app.toast(exportErrorMessage(handle.name, fmt, e).replace(/^Couldn’t export (.*) as \w+\./, 'Couldn’t save $1.'), 'error'); }
}
