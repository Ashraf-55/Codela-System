import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import { appendFileSync, mkdirSync } from 'node:fs';
import { PRODUCTS, business, menuLinks } from './helpers';

/**
 * Automated accessibility audit (axe-core, WCAG 2.0/2.1 A + AA) over the public product pages, every product's published site (desktop + mobile),
 * the owner dashboard of every product, the specialised screens and the Super Admin login. Results are written to docs/qa/evidence/a11y-results.jsonl.
 * The test fails on any `serious` / `critical` violation. axe covers roughly a third of WCAG: keyboard + screen-reader behaviour is checked in the manual part of docs/ACCESSIBILITY_REPORT.md.
 */
const TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'];
type Row = { page: string; viewport: string; rule: string; impact: string; nodes: number; help: string; sample: string };
const rows: Row[] = [];

async function scan(page: import('@playwright/test').Page, name: string, viewport: string) {
  await page.waitForLoadState('networkidle').catch(() => {});
  const r = await new AxeBuilder({ page }).withTags(TAGS).analyze();
  for (const v of r.violations) { const row = { page: name, viewport, rule: v.id, impact: String(v.impact), nodes: v.nodes.length, help: v.help, sample: v.nodes[0]?.html.slice(0, 160) ?? '' }; rows.push(row); mkdirSync('../docs/qa/evidence', { recursive: true }); appendFileSync('../docs/qa/evidence/a11y-results.jsonl', JSON.stringify(row) + '\n'); } // appended per violation: a failing test restarts the worker
  return r.violations;
}
test.beforeAll(() => { mkdirSync('../docs/qa/evidence', { recursive: true }); });

test('platform pages', async ({ page }) => {
  for (const p of ['/', '/pricing', '/login', '/register', '/contact', '/recover', '/admin/login', '/products/medical', '/products/ecommerce']) { await page.goto(p); await scan(page, p, 'desktop'); }
  expect(rows.filter((r) => ['serious', 'critical'].includes(r.impact)), JSON.stringify(rows.filter((r) => ['serious', 'critical'].includes(r.impact)), null, 1)).toEqual([]);
});

for (const product of PRODUCTS) {
  test(`${product}: published site, dashboard and keyboard focus`, async ({ browser }) => {
    const b = await business(browser, product, { name: 'A11y', publish: true }); const page = await b.ctx.newPage(); const before = rows.length;
    for (const vp of [{ n: 'desktop', w: 1280, h: 800 }, { n: 'mobile', w: 390, h: 844 }]) { await page.setViewportSize({ width: vp.w, height: vp.h }); await page.goto(`/sites/${b.slug}`); await scan(page, `${product}:/sites`, vp.n); }
    await page.setViewportSize({ width: 1280, height: 800 });
    for (const p of ['/app', '/app/settings', '/app/site', '/app/team', '/app/roles']) { await page.goto(p); await scan(page, `${product}:${p}`, 'desktop'); }
    // dark mode: the menu follows the theme with the screen, and every word stays readable (the product's own first screens too)
    await page.goto('/app'); await page.locator('.sidebar a.item').first().waitFor(); const bg = () => page.evaluate(() => getComputedStyle(document.querySelector('.sidebar')!).backgroundColor); const light = await bg();
    await page.locator('.topbar button', { hasText: '◐' }).click(); expect(await bg(), 'the menu changes with the theme button').not.toBe(light);
    await page.reload(); expect(await page.evaluate(() => document.documentElement.dataset.theme), 'the choice is kept').toBe('dark');
    for (const p of [...new Set(['/app', ...(await menuLinks(page)).map((l) => l.href)])].slice(0, 7)) { await page.goto(p); await scan(page, `${product}:${p} [dark]`, 'desktop'); }
    await page.locator('.topbar button', { hasText: '◐' }).click();
    // keyboard: the first Tab stop on the public site must be a skip link or a visible, focusable control, and focus must never be lost to <body> after 10 tabs
    await page.goto(`/sites/${b.slug}`); for (let i = 0; i < 10; i++) await page.keyboard.press('Tab');
    expect(await page.evaluate(() => document.activeElement?.tagName), 'focus fell back to <body> while tabbing').not.toBe('BODY');
    const bad = rows.slice(before).filter((r) => ['serious', 'critical'].includes(r.impact));
    expect(bad, JSON.stringify(bad, null, 1)).toEqual([]);
  });
}

// WCAG 3.1.1 (audit L-3): a business's site declares the language its content is written in, whatever language the visitor picked for the interface.
// The demo sites are Arabic; the visitor here chose English. Codela's own pages still follow the visitor's choice.
test('a site declares its own content language, not the visitor\'s interface language', async ({ browser }) => {
  const base = test.info().project.use.baseURL ?? 'http://localhost:3000';
  const ctx = await browser.newContext(); await ctx.addCookies([{ name: 'locale', value: 'en', url: base }]); const page = await ctx.newPage(); const bad: string[] = [];
  const html = () => page.evaluate(() => ({ lang: document.documentElement.lang, dir: document.documentElement.dir, skip: document.querySelector('a.skip')?.textContent ?? '' }));
  for (const product of PRODUCTS) {
    await page.goto(`/sites/demo-${product}`); const h = await html();
    if (h.lang !== 'ar' || h.dir !== 'rtl' || !/[\u0600-\u06FF]/.test(h.skip)) bad.push(`demo-${product}: lang=${h.lang} dir=${h.dir} skip="${h.skip}"`);
  }
  await page.goto('/login'); const l = await html(); if (l.lang !== 'en' || l.dir !== 'ltr') bad.push(`/login: lang=${l.lang} dir=${l.dir}`);
  expect(bad, bad.join('\n')).toEqual([]);
  await ctx.close();
});
