// Shared helpers for the large-image benchmark and the region-render check.
import { chromium } from 'playwright-core';

export async function openPage() {
  const browser = await chromium.launch({ executablePath: process.env.CHROME || '/usr/bin/google-chrome', args: ['--no-sandbox'] });
  const page = await (await browser.newContext({ viewport: { width: 1440, height: 900 } })).newPage();
  await page.addInitScript(() => { try { localStorage.setItem('halftone.tips-seen', '1'); } catch {} });
  const errs = [];
  page.on('pageerror', e => errs.push(e.message));
  page.on('console', m => { if (m.type() === 'error') errs.push(m.text()); });
  await page.goto(process.env.URL || 'http://localhost:4173/');
  await page.waitForTimeout(500);
  return { browser, page, errs };
}

/**
 * Opens a W x H document that exercises every compositing path: blend modes, opacity, a layer mask,
 * an adjustment layer, a group with a clipped layer, an offset layer, layer styles and text.
 */
export async function buildDoc(page, W, H, { styles = true, groupStyles = false } = {}) {
  await page.evaluate(({ W, H, styles, groupStyles }) => {
    const { app, DOCM, setTool } = window.__halftone;
    const ctx = c => c.getContext('2d', { willReadFrequently: true });
    const d = new DOCM.Doc(W, H, 'Big');
    const L = (kind, name) => DOCM.newLayer(kind, W, H, name);
    const bg = L('raster', 'Background'); { const x = ctx(bg.canvas);
      const g = x.createLinearGradient(0, 0, W, H); g.addColorStop(0, '#1d3b6b'); g.addColorStop(0.5, '#f08a5d'); g.addColorStop(1, '#2a1b3d'); x.fillStyle = g; x.fillRect(0, 0, W, H);
      for (let i = 0; i < 400; i++) { x.fillStyle = `hsla(${i * 37 % 360},70%,${30 + i % 40}%,${0.4 + (i % 7) / 10})`; x.beginPath(); x.arc((i * 7919) % W, (i * 104729) % H, (20 + i % 120) * W / 6000, 0, 7); x.fill(); } }
    const mult = L('raster', 'Multiply'); { const x = ctx(mult.canvas); x.fillStyle = '#88aaff'; x.fillRect(W * .1, H * .1, W * .6, H * .7); }
    mult.blend = 'multiply'; mult.opacity = 0.8;
    mult.mask = document.createElement('canvas'); mult.mask.width = W; mult.mask.height = H;
    { const x = ctx(mult.mask); const g = x.createLinearGradient(0, 0, W, 0); g.addColorStop(0, '#fff'); g.addColorStop(1, 'rgba(255,255,255,0)'); x.fillStyle = g; x.fillRect(0, 0, W, H); }
    const lev = L('adjustment', 'Levels'); lev.adjust = { type: 'levels', params: { inBlack: 10, inWhite: 240, gamma: 1.2, outBlack: 0, outWhite: 255 } };
    lev.opacity = 0.9;
    const grp = L('group', 'Group'); grp.opacity = 0.95;
    const g1 = L('raster', 'In group'); { const x = ctx(g1.canvas); x.fillStyle = '#e0e0e0'; x.beginPath(); x.ellipse(W * .6, H * .5, W * .2, H * .25, 0, 0, 7); x.fill(); }
    const g2 = L('raster', 'Clipped'); g2.clip = true; g2.blend = 'overlay'; { const x = ctx(g2.canvas); x.fillStyle = '#ff3366'; x.fillRect(W * .4, 0, W * .3, H); }
    const hue = L('adjustment', 'Hue (clipped)'); hue.clip = true; hue.adjust = { type: 'hueSaturation', params: { hue: 40, saturation: 20, lightness: 0, colorize: 0 } };
    grp.children = [g1, g2, hue];
    if (groupStyles) grp.styles = {
      dropShadow: { enabled: true, color: '#000000', opacity: 0.6, angle: 120, distance: 25, size: 40 },
      innerShadow: { enabled: true, color: '#200010', opacity: 0.7, angle: 60, distance: 15, size: 20 },
      satin: { enabled: true, color: '#000044', opacity: 0.3, angle: 19, distance: 30, size: 40, invert: false },
      gradientOverlay: { enabled: true, opacity: 0.4, style: 'radial', angle: 90, scale: 100, reverse: false, stops: [{ pos: 0, color: '#ffffff', opacity: 0 }, { pos: 1, color: '#ff8800', opacity: 1 }] },
    };
    const off = DOCM.newLayer('raster', Math.round(W / 4), Math.round(H / 4), 'Offset'); off.x = Math.round(W * 0.05) + 3; off.y = Math.round(H * 0.55) + 7; off.blend = 'screen';
    { const x = ctx(off.canvas); x.fillStyle = '#33ff99'; x.fillRect(0, 0, off.canvas.width, off.canvas.height); x.clearRect(10, 10, off.canvas.width / 2, off.canvas.height / 2); }
    const layers = [bg, mult, lev, grp, off];
    if (styles) {
      const t = L('text', 'Title');
      t.text = { text: 'Halftone', font: 'Georgia', size: Math.round(H / 8), color: '#ffffff', bold: true, italic: false, align: 'left', x: W * 0.08, y: H * 0.1, lineHeight: 1.2, letterSpacing: 2 };
      t.styles = { dropShadow: { enabled: true, color: '#000000', opacity: 0.5, angle: 120, distance: 8, size: 16 }, stroke: { enabled: true, color: '#223344', opacity: 1, size: 3, position: 'outside' } };
      DOCM.refreshVector(t, W, H);
      layers.push(t);
    }
    const paint = L('raster', 'Paint here');
    layers.push(paint);
    d.layers.push(...layers); d.activeId = paint.id; d.dirty = false;
    app.openDoc(d);
    setTool('brush');
  }, { W, H, styles, groupStyles });
  await page.waitForTimeout(1500);
}

export const frames = page => page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
