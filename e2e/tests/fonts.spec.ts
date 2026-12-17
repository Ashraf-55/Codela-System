import { expect, test } from '@playwright/test';

/**
 * The fonts come from Codela itself, never from a third-party stylesheet: a stylesheet from another server in the page body held
 * back the first paint (and the scripts after it) until that server answered, which put the medical and business sites under the
 * Lighthouse bar on CI. Each product's font is drawn in its real face, and its main Arabic face is preloaded.
 */
for (const [slug, face] of [['medical', 'IBM Plex Sans Arabic'], ['business', 'IBM Plex Sans Arabic'], ['restaurant', 'El Messiri'], ['fleet', 'Cairo']] as const) {
  test(`${slug}: fonts from this site only, the theme face is used and preloaded`, async ({ page }) => {
    const foreign: string[] = []; const fontFiles: string[] = [];
    page.on('request', (r) => { const u = new URL(r.url()); if (!['localhost', '127.0.0.1'].includes(u.hostname) && ['stylesheet', 'font'].includes(r.resourceType())) foreign.push(r.url()); if (r.resourceType() === 'font') fontFiles.push(u.pathname); });
    await page.goto(`/sites/demo-${slug}`); await page.evaluate(() => document.fonts.ready);
    expect(foreign, 'stylesheets or fonts from another server').toEqual([]);
    expect(fontFiles.length, 'font files loaded').toBeGreaterThan(0);
    expect(await page.evaluate((f) => document.fonts.check(`700 32px "${f}"`, 'مرحبا') && [...document.fonts].some((x) => x.family.replace(/"/g, '') === f && x.status === 'loaded'), face), `${face} is loaded`).toBe(true);
    expect(await page.locator('head link[rel="preload"][as="font"]').count(), 'the main Arabic face is preloaded').toBeGreaterThan(0);
  });
}
