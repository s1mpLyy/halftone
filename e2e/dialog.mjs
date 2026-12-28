import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';

const browser = await chromium.launch({
  ...(process.env.CHROME ? { executablePath: process.env.CHROME } : {}),
  headless: true,
  args: ['--no-sandbox'],
});

try {
  const page = await browser.newPage();
  await page.addInitScript(() => localStorage.setItem('halftone.tips-seen', '1'));
  await page.goto(process.env.URL || 'http://localhost:4173/');
  await page.waitForFunction(() => !!window.__halftone);
  await page.evaluate(() => window.__halftone.demoDoc());

  const trigger = page.locator('.top-presets');
  await trigger.focus();
  await page.keyboard.press('Control+Alt+i');
  const dialog = page.locator('.dlg');
  await dialog.waitFor({ timeout: 3000 });
  await page.waitForFunction(() => document.activeElement?.matches('.dlg-body input'));

  const width = dialog.getByRole('spinbutton', { name: 'Width (px)' });
  assert.equal(await width.evaluate(el => document.activeElement === el), true);
  const first = dialog.getByRole('button', { name: 'Close' });
  const last = dialog.getByRole('button', { name: 'OK' });
  await last.focus();
  await page.keyboard.press('Tab');
  const forwardWrapped = await first.evaluate(el => document.activeElement === el);
  await first.focus();
  await page.keyboard.press('Shift+Tab');
  const backwardWrapped = await last.evaluate(el => document.activeElement === el);
  const namedDialog = await page.getByRole('dialog', { name: 'Image Size' }).count();

  await page.keyboard.press('Escape');
  await dialog.waitFor({ state: 'hidden' });
  const restored = await trigger.evaluate(el => document.activeElement === el);
  assert.deepEqual({ forwardWrapped, backwardWrapped, namedDialog, restored }, {
    forwardWrapped: true, backwardWrapped: true, namedDialog: 1, restored: true,
  });

  await page.keyboard.press('Control+Alt+i');
  assert.equal(await dialog.getAttribute('aria-modal'), 'true');
  assert.match(await dialog.ariaSnapshot(), /dialog "Image Size"/);
  await trigger.focus();
  assert.equal(await width.evaluate(el => document.activeElement === el), true);
  await dialog.getByRole('button', { name: 'Cancel' }).focus();
  await page.keyboard.press('Enter');
  await dialog.waitFor({ state: 'hidden' });
  assert.equal(await trigger.evaluate(el => document.activeElement === el), true);

  await page.keyboard.press('Control+Alt+i');
  await width.focus();
  await page.evaluate(() => window.__halftone.D.shortcutsDialog());
  const nested = page.getByRole('dialog', { name: /shortcuts/i });
  await nested.waitFor();
  assert.equal(await nested.evaluate(el => el.contains(document.activeElement)), true);
  await page.keyboard.press('Escape');
  assert.equal(await width.evaluate(el => document.activeElement === el), true);
  await page.keyboard.press('Escape');
  assert.equal(await trigger.evaluate(el => document.activeElement === el), true);

  console.log('Named modal dialogs contain Tab focus, preserve native button activation, and restore focus after closing.');
} finally {
  await browser.close();
}
