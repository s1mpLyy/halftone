// Decoding and encoding of image files with no UI: shared by the editor and the library build.
import { Doc, newLayer } from '../core/doc';
import { type Canvas, createCanvas, ctx2d, canvasToBlob, alphaBounds } from '../core/util';
import { compositeNew, renderLayerAlone } from '../render/composite';
import { encodeBMP, encodeGIF, encodePDF, encodeTIFF, decodeTIFF } from './encoders';
import { readPSDFile, writePSDFile } from './psd';
import { deserialize, saveProjectFile } from './project';

export function ext(name: string) { return (name.split('.').pop() || '').toLowerCase(); }
export function baseName(name: string) { return name.replace(/\.[^.]+$/, ''); }

/** Opens any supported file (image, PSD/PSB or .halftone project) as a document. `name` picks the format by extension. */
export async function readDoc(f: Blob, name: string): Promise<{ doc: Doc; warnings: string[] }> {
  const e = ext(name);
  if (e === 'psd' || e === 'psb' || f.type === 'image/vnd.adobe.photoshop') return readPSDFile(await f.arrayBuffer(), baseName(name));
  if (e === 'halftone' || e === 'json') return { doc: await deserialize(JSON.parse(await f.text())), warnings: [] };
  const c = await decodeImage(f, name);
  return { doc: docFromCanvas(c, baseName(name)), warnings: [] };
}

/** A one-layer document holding `c` as its Background layer. */
export function docFromCanvas(c: Canvas, name = 'Untitled'): Doc {
  const doc = new Doc(c.width, c.height, name);
  const l = newLayer('raster', c.width, c.height, 'Background'); l.canvas = c;
  doc.layers = [l]; doc.activeId = l.id;
  return doc;
}

export async function decodeImage(file: Blob, name: string): Promise<Canvas> {
  const e = ext(name);
  if (e === 'tif' || e === 'tiff' || file.type === 'image/tiff') return decodeTIFF(await file.arrayBuffer());
  if (e === 'svg' || file.type === 'image/svg+xml') {
    // force the SVG type: files without one (some pickers, drops, renamed files) won't load as images
    const url = URL.createObjectURL(file.type === 'image/svg+xml' ? file : new Blob([file], { type: 'image/svg+xml' }));
    try {
      // onload, not decode(): Chrome's decode() rejects valid SVGs that draw nothing (an empty image)
      const img = new Image();
      await new Promise<void>((res, rej) => { img.onload = () => res(); img.onerror = () => rej(new Error('Not a valid SVG image')); img.src = url; });
      const w = img.naturalWidth || 1024, h = img.naturalHeight || 1024;
      const c = createCanvas(w, h); ctx2d(c).drawImage(img, 0, 0, w, h); return c;
    } finally { URL.revokeObjectURL(url); }
  }
  const bmp = await createImageBitmap(file);
  const c = createCanvas(bmp.width, bmp.height); ctx2d(c).drawImage(bmp, 0, 0); bmp.close?.();
  return c;
}

// ---------------- Export ----------------
export type Fmt = 'png' | 'jpeg' | 'webp' | 'gif' | 'bmp' | 'tiff' | 'svg' | 'pdf' | 'psd' | 'halftone';
const MIME: Record<string, string> = { png: 'image/png', jpeg: 'image/jpeg', webp: 'image/webp' };
export const EXT: Record<Fmt, string> = { png: 'png', jpeg: 'jpg', webp: 'webp', gif: 'gif', bmp: 'bmp', tiff: 'tif', svg: 'svg', pdf: 'pdf', psd: 'psd', halftone: 'halftone' };

function scaled(c: Canvas, k: number): Canvas {
  if (k === 1) return c;
  const o = createCanvas(Math.max(1, Math.round(c.width * k)), Math.max(1, Math.round(c.height * k))), x = ctx2d(o);
  x.imageSmoothingQuality = 'high'; x.drawImage(c, 0, 0, o.width, o.height);
  return o;
}

async function svgOf(doc: Doc, k: number): Promise<Blob> {
  const W = Math.round(doc.w * k), H = Math.round(doc.h * k);
  const simple = !doc.all().some(l => l.kind === 'adjustment' || l.clip);
  const toURL = async (c: Canvas) => { const b = await canvasToBlob(c); return new Promise<string>(r => { const fr = new FileReader(); fr.onload = () => r(fr.result as string); fr.readAsDataURL(b); }); };
  const esc = (s: string) => s.replace(/[&<>"]/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[ch]!));
  let body = '';
  if (!simple) body = `<image width="${W}" height="${H}" href="${await toURL(scaled(compositeNew(doc), k))}"/>`;
  else {
    for (const l of doc.layers) {
      if (!l.visible) continue;
      const blend = l.blend === 'source-over' ? '' : `mix-blend-mode:${l.blend === 'lighter' ? 'plus-lighter' : l.blend};`;
      const style = `style="opacity:${l.opacity};${blend}"`;
      if (l.kind === 'text' && l.text && !l.mask && !l.styles) {
        const t = l.text, lh = t.size * t.lineHeight;
        const anchor = t.align === 'left' ? 'start' : t.align === 'center' ? 'middle' : 'end';
        body += `<text ${style} font-family="${esc(t.font)}" font-size="${t.size * k}" fill="${t.color}" ${t.bold ? 'font-weight="bold"' : ''} ${t.italic ? 'font-style="italic"' : ''} text-anchor="${anchor}" dominant-baseline="hanging">` +
          t.text.split('\n').map((line, i) => `<tspan x="${t.x * k}" y="${(t.y + i * lh + (lh - t.size) / 2) * k}">${esc(line)}</tspan>`).join('') + '</text>';
        continue;
      }
      const c = renderLayerAlone(doc, l);
      const b = alphaBounds(c); if (!b) continue;
      const crop = createCanvas(b.w, b.h); ctx2d(crop).drawImage(c, -b.x, -b.y);
      body += `<image ${style} x="${b.x * k}" y="${b.y * k}" width="${b.w * k}" height="${b.h * k}" href="${await toURL(scaled(crop, k))}"><title>${esc(l.name)}</title></image>`;
    }
  }
  return new Blob([`<?xml version="1.0" encoding="UTF-8"?>\n<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">${body}</svg>`], { type: 'image/svg+xml' });
}

export async function exportDocWith(doc: Doc, fmt: Fmt, quality = 0.9, k = 1, onWarnings?: (w: string[]) => void): Promise<Blob> {
  if (fmt === 'psd') { const { data, warnings } = writePSDFile(doc); if (warnings.length) onWarnings?.(warnings); return new Blob([data], { type: 'image/vnd.adobe.photoshop' }); }
  if (fmt === 'halftone') return saveProjectFile(doc);
  if (fmt === 'svg') return svgOf(doc, k);
  const c = scaled(compositeNew(doc), k);
  if (fmt === 'gif') return encodeGIF(c);
  if (fmt === 'bmp') return encodeBMP(c);
  if (fmt === 'tiff') return encodeTIFF(c);
  if (fmt === 'pdf') return encodePDF(c, quality);
  if (fmt === 'jpeg') { const w = createCanvas(c.width, c.height), x = ctx2d(w); x.fillStyle = '#fff'; x.fillRect(0, 0, w.width, w.height); x.drawImage(c, 0, 0); return canvasToBlob(w, MIME.jpeg, quality); }
  return canvasToBlob(c, MIME[fmt], quality);
}

