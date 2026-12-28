// Run against the production preview. Use the synthetic sample, not a local file.
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';

const browser = await chromium.launch({
  executablePath: process.env.CHROME || '/usr/bin/google-chrome',
  args: ['--no-sandbox'],
});
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  await page.addInitScript(() => localStorage.setItem('halftone.tips-seen', '1'));
  await page.goto(process.env.URL || 'http://localhost:4173/');
  await page.waitForFunction(() => !!window.__halftone);
  await page.evaluate(() => window.__halftone.demoDoc());

  const first = page.locator('.history .hist-row').first();
  const rename = (from, to) => page.evaluate(([from, to]) => {
    const d = window.__halftone.app.doc;
    for (let n = from; n <= to; n++) {
      d.transact('Rename Layer', () => { d.layers[0].name = 'Step ' + n; });
    }
  }, [from, to]);
  const layerName = () => page.evaluate(() => window.__halftone.app.doc.layers[0].name);

  assert.equal(await first.textContent(), 'Opened “Sample”');
  await rename(1, 80);
  assert.equal(await first.textContent(), 'Opened “Sample”');
  await rename(81, 100);
  assert.equal(await first.textContent(), 'Oldest available step');

  await first.click();
  assert.equal(await layerName(), 'Step 20');
  // Creating a new branch from the oldest reachable state drops redo entries,
  // but does not bring back the original document.
  await rename(101, 101);
  assert.equal(await first.textContent(), 'Oldest available step');
  await first.click();
  assert.equal(await layerName(), 'Step 20');

  await page.evaluate(() => window.__halftone.demoDoc());
  assert.equal(await first.textContent(), 'Opened “Sample”');
  console.log('History shows the correct starting state before and after truncation.');
} finally {
  await browser.close();
}
