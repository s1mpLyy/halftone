// Halftone's mark: a disc that is half solid ink and half halftone screen. The left half is full tone;
// the right half is the same tone ramp broken into dots on a 45° screen, shrinking toward the edge,
// so the logo shows what a halftone does: turn continuous tone into dots.
// Pure string output, no DOM, so scripts and tests can share it.

export const BRAND = { ink: '#ff8a3d', tile: '#17181d', paper: '#f6f1ea', paperInk: '#1d1e24' };

/**
 * @param {object} o
 * @param {number} [o.size=512]   viewBox size (square)
 * @param {number} [o.pad=0.16]   fraction of the size kept clear on each side
 * @param {number} [o.cells=11]   screen frequency: dot rows across the disc
 * @param {string} [o.ink]        dot / solid colour
 * @param {string|null} [o.tile]  background tile colour, or null for transparent
 * @param {number} [o.round=0]    tile corner radius
 */
export function markSvg({ size = 512, pad = 0.16, cells = 11, ink = BRAND.ink, tile = BRAND.tile, round = 0 } = {}) {
  const S = size, R = S * (0.5 - pad), c = S / 2, step = (2 * R) / cells;
  const gap = 0.5 * step;          // clear seam between the solid half and the screen
  const floor = 0.18;              // tone at the far edge, so the outline still closes
  const a = Math.PI / 4, ca = Math.cos(a), sa = Math.sin(a);
  const f = (n) => +n.toFixed(2);
  const N = Math.ceil(cells * 1.6);
  let dots = '';
  for (let i = -N; i <= N; i++) for (let j = -N; j <= N; j++) {
    const u = i * step, v = j * step;
    const x = u * ca - v * sa, y = u * sa + v * ca;
    if (x < gap) continue;
    const d = Math.hypot(x, y);
    if (d > R * 1.02) continue;
    const t = floor + (1 - floor) * Math.pow(1 - x / R, 1.2);
    // dot area ∝ tone; at full tone neighbouring dots on the 45° screen just touch
    let r = step * 0.5 * Math.SQRT2 * Math.sqrt(t) * 0.92;
    const lim = R + step * 0.4 - d;  // keep the disc outline round
    if (r > lim) r = lim;
    if (r < step * 0.08) continue;
    dots += `<circle cx="${f(c + x)}" cy="${f(c + y)}" r="${f(r)}"/>`;
  }
  const solid = `<path d="M${f(c)} ${f(c - R)}A${f(R)} ${f(R)} 0 0 0 ${f(c)} ${f(c + R)}Z"/>`;
  const bg = tile ? `<rect width="${S}" height="${S}"${round ? ` rx="${round}"` : ''} fill="${tile}"/>` : '';
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${S} ${S}">${bg}<g fill="${ink}">${solid}${dots}</g></svg>`;
}

/** Horizontal lockup: mark + wordmark. Text uses the system UI font stack. */
export function lockupSvg({ ink = BRAND.ink, text = '#ecedf0', height = 120 } = {}) {
  const h = height, mark = markSvg({ size: h, pad: 0.06, cells: 11, ink, tile: null });
  const inner = mark.replace(/^<svg[^>]*>|<\/svg>$/g, '');
  const w = Math.round(h * 4.3);
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} ${h}" width="${w}" height="${h}">${inner}` +
    `<text x="${h * 1.12}" y="${h * 0.7}" font-family="Inter, 'Segoe UI', system-ui, -apple-system, Helvetica, Arial, sans-serif" font-size="${h * 0.6}" font-weight="700" letter-spacing="${-h * 0.01}" fill="${text}">Halftone</text></svg>`;
}
