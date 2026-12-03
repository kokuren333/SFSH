/** A20: exercise a real math fixture build on every browser suite run. */
import { test, expect } from '@playwright/test';
import { mkdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { manifest } from './lib.ts';
import { mathFixture } from './math-fixture.ts';

test('A20: inline and display math render without JavaScript, with local fonts and no page overflow', async ({ browser }) => {
  const fixture = await mathFixture();
  const m = manifest();
  const context = await browser.newContext({ javaScriptEnabled: false, viewport: { width: 1280, height: 900 } });
  const failed: string[] = [], external: string[] = [];
  const page = await context.newPage();
  page.on('requestfailed', r => failed.push(r.url()));
  page.on('response', r => { if (r.status() >= 400) failed.push(`${r.status()} ${r.url()}`); });
  await context.route('**/*', route => {
    if (new URL(route.request().url()).origin !== new URL(fixture.url).origin) { external.push(route.request().url()); return route.abort(); }
    return route.continue();
  });
  try {
    await page.goto(fixture.url + fixture.path, { waitUntil: 'networkidle' });
    await page.evaluate(() => document.fonts.ready);
    await expect(page.locator('.katex-display')).toHaveCount(1);
    expect(await page.locator('.katex').count()).toBeGreaterThanOrEqual(5);
    await expect(page.locator('.katex-error')).toHaveCount(1);
    const metrics = await page.locator('.katex-html').evaluateAll(nodes => nodes.map(n => ({ width: n.getBoundingClientRect().width, height: n.getBoundingClientRect().height })));
    expect(metrics.every(m => m.width > 0 && m.height > 0 && m.height < 200)).toBeTruthy();
    expect(await page.evaluate(() => [...document.fonts].some(f => f.family.startsWith('KaTeX') && f.status === 'loaded'))).toBeTruthy();
    const screenshot = process.env.SFSH_MATH_SCREENSHOT || join(m.screensDir, 'math-sample.png');
    await mkdir(dirname(screenshot), { recursive: true });
    await page.screenshot({ path: screenshot, fullPage: true });
    await page.setViewportSize({ width: 390, height: 844 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBeTruthy();
    expect(external).toEqual([]);
    expect(failed).toEqual([]);
  } finally { await context.close(); await fixture.close(); }
});
