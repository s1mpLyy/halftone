// Turns low-level failures (browser decode errors, JSON errors, out of memory) into messages
// a person can act on. No DOM use, so it is tested in plain Node (test/errors.test.ts).

export const OPENS = 'PNG, JPEG, WebP, GIF, BMP, TIFF, SVG, AVIF, ICO, PSD and .halftone projects';

const RAW = ['cr2', 'cr3', 'nef', 'nrw', 'arw', 'srf', 'sr2', 'dng', 'raf', 'orf', 'rw2', 'pef', 'srw', 'x3f', 'raw', '3fr', 'iiq', 'erf', 'mrw'];
const OTHER: Record<string, string> = {
  pdf: 'PDF documents can’t be opened. Export the page as PNG or JPEG first.',
  ai: 'Illustrator files can’t be opened. Export as SVG or PNG first.',
  eps: 'EPS files can’t be opened. Export as SVG or PNG first.',
  xcf: 'GIMP files can’t be opened. Export as PSD or PNG from GIMP first.',
  kra: 'Krita files can’t be opened. Export as PSD or PNG from Krita first.',
  afphoto: 'Affinity Photo files can’t be opened. Export as PSD or PNG first.',
  sketch: 'Sketch files can’t be opened. Export as PNG or SVG first.',
  fig: 'Figma files can’t be opened. Export frames as PNG or SVG first.',
  jxl: 'JPEG XL isn’t supported by this browser. Convert it to PNG or JPEG first.',
  mp4: 'Videos can’t be opened. Save a frame as PNG first.', mov: 'Videos can’t be opened. Save a frame as PNG first.', webm: 'Videos can’t be opened. Save a frame as PNG first.',
  zip: 'Zip archives can’t be opened. Unzip it and open the images inside.',
};

function ext(name: string) { const i = name.lastIndexOf('.'); return i < 0 ? '' : name.slice(i + 1).toLowerCase(); }

/** What kind of file the first bytes say this is, when it's one we can name but not open. */
export function sniff(head: Uint8Array): 'heic' | 'pdf' | 'zip' | 'avif' | null {
  const s = (a: number, b: number) => String.fromCharCode(...head.subarray(a, b));
  if (head.length >= 12 && s(4, 8) === 'ftyp') {
    const brand = s(8, 12);
    if (/^(heic|heix|hevc|hevx|heim|heis|mif1|msf1)$/.test(brand)) return 'heic';
    if (/^avi[fs]$/.test(brand)) return 'avif';
  }
  if (s(0, 5) === '%PDF-') return 'pdf';
  if (head[0] === 0x50 && head[1] === 0x4b && head[2] === 0x03 && head[3] === 0x04) return 'zip';
  return null;
}

/** A message for a file that couldn't be opened (or placed). `head` is the start of the file, if read. */
export function openErrorMessage(name: string, err: unknown, info: { size?: number; head?: Uint8Array } = {}): string {
  const e = ext(name), msg = String((err as any)?.message ?? err ?? '');
  const lead = `Couldn’t open ${name}.`;
  if (info.size === 0) return `${lead} The file is empty (0 bytes).`;
  const kind = info.head ? sniff(info.head) : null;
  if (e === 'heic' || e === 'heif' || kind === 'heic')
    return `${lead} HEIC photos (the iPhone default) aren’t supported by browsers yet. On iPhone, set Settings › Camera › Formats to Most Compatible, or export the photo as JPEG.`;
  if (RAW.includes(e)) return `${lead} Camera RAW files can’t be opened. Export a JPEG or TIFF from your camera app first.`;
  if (OTHER[e]) return `${lead} ${OTHER[e]}`;
  if (kind === 'pdf') return `${lead} ${OTHER.pdf}`;
  if (kind === 'zip' && e !== 'halftone') return `${lead} ${OTHER.zip}`;
  if (e === 'avif' || kind === 'avif') return `${lead} This browser can’t decode AVIF images. Try Chrome, Edge or Firefox, or convert it to PNG first.`;
  if (/larger than the browser can hold|megapixels/.test(msg)) return `${lead} ${msg}.`.replace(/\.\.$/, '.');
  if (err instanceof RangeError || /allocation|out of memory|Array buffer/i.test(msg))
    return `${lead} It’s too large for the memory this browser tab has. Try a smaller copy of the image.`;
  if (e === 'halftone' || e === 'json') {
    if (/Not a Halftone project/.test(msg) || err instanceof SyntaxError) return `${lead} It isn’t a Halftone project, or the file is damaged.`;
    return `${lead} The project file is damaged or from a newer version of Halftone.`;
  }
  if (e === 'psd' || e === 'psb') {
    if (/version|psb|large document/i.test(msg)) return `${lead} Large Document (PSB) files aren’t supported. Save it as a regular PSD first.`;
    return `${lead} The PSD looks damaged or uses features we can’t read. Try saving it again from the app that made it.`;
  }
  if (e === 'svg') return `${lead} The SVG couldn’t be drawn. It may be damaged, or use external images or fonts.`;
  if (e === 'tif' || e === 'tiff') return `${lead} The TIFF looks damaged or uses a compression we can’t read. Try saving it as PNG.`;
  const known = ['png', 'jpg', 'jpeg', 'jfif', 'webp', 'gif', 'bmp', 'ico', 'svg', 'tif', 'tiff', 'psd', 'avif', 'halftone'];
  if (e && !known.includes(e)) return `${lead} .${e} files aren’t supported. Halftone opens ${OPENS}.`;
  return `${lead} The file looks damaged, or isn’t really ${e ? 'a ' + e.toUpperCase() : 'an image'}. Halftone opens ${OPENS}.`;
}

/** A message for an export or save that failed. */
export function exportErrorMessage(what: string, fmt: string, err: unknown): string {
  const msg = String((err as any)?.message ?? err ?? '');
  const lead = `Couldn’t export ${what} as ${fmt.toUpperCase()}.`;
  if (err instanceof RangeError || /allocation|out of memory|Array buffer|too large|Encoding failed/i.test(msg))
    return `${lead} The image is too large to encode in this browser. Try a smaller Scale in Export…, or a different format.`;
  if (/NotAllowed|permission/i.test(msg) || (err as any)?.name === 'NotAllowedError')
    return `${lead} The browser didn’t allow writing the file. Use Save as… to pick another place.`;
  if (/QuotaExceeded|quota|disk|space/i.test(msg) || (err as any)?.name === 'QuotaExceededError')
    return `${lead} There isn’t enough free disk space.`;
  return `${lead} ${msg ? msg.replace(/\.?$/, '.') + ' ' : ''}Try another format, or File › Save as… .halftone to keep your work.`;
}
