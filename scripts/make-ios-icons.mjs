// Renders the iOS app icons from the same drawing as the web icons: standard, dark (transparent background) and tinted (gray).
// Run: node scripts/make-ios-icons.mjs   (needs Chrome/Chromium; set CHROME to its path)
import { readFileSync } from 'node:fs';
import { chromium } from 'playwright-core';

const OUT = new URL('../ios/Halftone/Assets.xcassets/AppIcon.appiconset/', import.meta.url);
const svg = readFileSync(new URL('../public/icons/maskable.svg', import.meta.url), 'utf8').replace('viewBox="0 0 512 512"', 'viewBox="40 40 432 432"');
const bare = svg.replace(/<rect[^>]*\/>/, '');
const b = await chromium.launch({ executablePath: process.env.CHROME || '/usr/bin/google-chrome', args: ['--no-sandbox'] });
const p = await b.newPage({ viewport: { width: 1024, height: 1024 } });
for (const [art, name, clear] of [[svg, 'icon.png', false], [bare, 'icon-dark.png', true], [bare.replace(/fill="#[0-9a-f]{6}"/g, 'fill="#ffffff"'), 'icon-tinted.png', true]]) {
  await p.setContent(`<style>html,body{margin:0;background:transparent}</style><img src="data:image/svg+xml,${encodeURIComponent(art)}" width="1024" height="1024">`);
  await p.waitForTimeout(50);
  await p.screenshot({ path: new URL(name, OUT).pathname, omitBackground: clear });
}
await b.close();
console.log('icons written to ios/Halftone/Assets.xcassets/');
