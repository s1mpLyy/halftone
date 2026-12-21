// Draws Halftone's app icons and logo files (see scripts/brand.mjs for the mark) and renders the PNG sizes.
// Run: node scripts/make-icons.mjs   (needs Chrome/Chromium; set CHROME to its path)
import { writeFileSync, mkdirSync } from 'node:fs';
import { chromium } from 'playwright-core';
import { markSvg, lockupSvg, BRAND } from './brand.mjs';

const OUT = new URL('../public/icons/', import.meta.url);
mkdirSync(OUT, { recursive: true });
const any = markSvg({ pad: 0.16, round: 112 });
const maskable = markSvg({ pad: 0.24 });
// Small sizes (favicon, toolbar) get a coarser screen so the dots survive at 16-24 px.
const small = markSvg({ size: 64, pad: 0.06, cells: 7, tile: BRAND.tile, round: 14 });
writeFileSync(new URL('icon.svg', OUT), any);
writeFileSync(new URL('maskable.svg', OUT), maskable);
writeFileSync(new URL('favicon.svg', OUT), small);
const MEDIA = new URL('../docs/media/', import.meta.url);
mkdirSync(MEDIA, { recursive: true });
writeFileSync(new URL('logo-dark.svg', MEDIA), lockupSvg());
writeFileSync(new URL('logo-light.svg', MEDIA), lockupSvg({ ink: '#e8691c', text: BRAND.paperInk }));
writeFileSync(new URL('mark.svg', MEDIA), markSvg({ pad: 0.02, tile: null }));

const b = await chromium.launch({ executablePath: process.env.CHROME || '/usr/bin/google-chrome', args: ['--no-sandbox'] });
const p = await b.newPage();
for (const [svg, size, name] of [[any, 192, 'icon-192.png'], [any, 512, 'icon-512.png'], [maskable, 512, 'maskable-512.png'], [maskable, 180, 'apple-touch-icon.png']]) {
  await p.setViewportSize({ width: size, height: size });
  await p.setContent(`<style>html,body{margin:0;background:transparent}</style><img src="data:image/svg+xml,${encodeURIComponent(svg)}" width="${size}" height="${size}">`);
  await p.waitForTimeout(50);
  await p.screenshot({ path: new URL(name, OUT).pathname, omitBackground: true });
}
await b.close();
console.log('icons written to public/icons/');
