import { expect, test, type Page } from '@playwright/test';
import { PRODUCTS, loginUi, menuLinks } from './helpers';

/**
 * Every screen of every product, with the demo data (npm run seed:demo): the owner follows each side-menu link and opens each "new record" form,
 * at desktop and phone width, in Chromium, Firefox and WebKit (see playwright.config.ts). A screen fails the sweep on a script error, a refused API
 * call (other than 401), "undefined" / "NaN" / "[object Object]" in the text, or sideways scroll. At phone width it also fails on a control with
 * no name, a field with no label, or a tap target under 24x24 px (WCAG 2.2 AA, 2.5.8); targets under 32 px and text under 12 px are reported.
 * Moved here from the manual browser scripts (sweep + taps, P0-7). The slowest screens are attached to the report.
 */
const DEMO_PW = process.env.DEMO_PASSWORD ?? 'Demo-Pass-2026!'; // the seed's local-only default, the same as apps/api/src/seed-demo.ts
const WIDTHS = [1440, 390];
// Arabic (RTL) everywhere; English (LTR) too, in Chromium (playwright.config.ts leaves the [en] titles out of Firefox and WebKit). Audit M-6.
const LOCALES = ['ar', 'en'] as const;

/** Phone-width usability of the current screen: hard problems (fail) and soft ones (reported). */
const usability = (page: Page) => page.evaluate(() => {
  const hard: string[] = []; const soft: string[] = [];
  const vis = (e: Element) => { const r = e.getBoundingClientRect(); const s = getComputedStyle(e); return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none'; };
  // textContent, as a screen reader reads it (innerText is empty for a content-visibility section off screen)
  const name = (e: Element) => (e.textContent || e.getAttribute('aria-label') || e.getAttribute('title') || (e as HTMLInputElement).value || '').trim();
  const pane = document.querySelector('.shell > :has(main), .shell > main'); // on a phone the menu is a drawer, so the screen gets the whole width
  if (pane && innerWidth <= 860 && pane.getBoundingClientRect().width < innerWidth - 20) hard.push(`the screen is only ${Math.round(pane.getBoundingClientRect().width)}px wide of ${innerWidth}`);
  document.querySelectorAll('main button, main a[href], main input:not([type=hidden]), main select, main summary, header button, header a').forEach((e) => {
    if (!vis(e)) return; const r = e.getBoundingClientRect(); const type = (e as HTMLInputElement).type;
    const inText = e.tagName === 'A' && getComputedStyle(e).display === 'inline' && !!e.closest('p, td, th, li, span, .small, .muted, .leaflet-control-attribution'); // a link inside a sentence or a table cell is exempt (2.5.8 "inline")
    if (!inText && !['checkbox', 'radio'].includes(type)) {
      if (r.width < 24 || r.height < 24) hard.push(`tap target ${Math.round(r.width)}x${Math.round(r.height)} "${name(e).slice(0, 25)}"`);
      else if (r.width < 32 || r.height < 32) soft.push(`small target "${name(e).slice(0, 25)}"`);
    }
    if (['BUTTON', 'A'].includes(e.tagName) && !name(e) && !e.querySelector('img[alt]:not([alt=""])')) hard.push(`${e.tagName.toLowerCase()} without a name`);
    if (['INPUT', 'SELECT'].includes(e.tagName) && !(e as HTMLInputElement).labels?.length && !e.getAttribute('aria-label') && !e.getAttribute('aria-labelledby') && !e.getAttribute('placeholder')) hard.push(`field without a label (${(e as HTMLInputElement).name || type})`);
  });
  document.querySelectorAll('main *').forEach((e) => { if (e.children.length || !e.textContent?.trim() || !vis(e)) return; const fs = parseFloat(getComputedStyle(e).fontSize); if (fs < 12) soft.push(`text ${fs}px`); });
  return { hard, soft };
});

for (const locale of LOCALES) for (const product of PRODUCTS) for (const width of WIDTHS) {
  test(`${product} at ${width}px${locale === 'en' ? ' [en]' : ''}: every screen opens cleanly`, async ({ browser }) => {
    test.setTimeout(900_000); // 30-70 screens per product; Firefox and WebKit are slower than Chromium
    const base = test.info().project.use.baseURL ?? 'http://localhost:3000'; const origin = new URL(base).origin;
    const ctx = await browser.newContext({ viewport: { width, height: 900 } }); await ctx.addCookies([{ name: 'locale', value: locale, url: base }]);
    const page = await ctx.newPage(); let cur = ''; const errs: string[] = []; const soft = new Map<string, number>(); const times: [string, number][] = [];
    page.on('pageerror', (e) => {
      // WebKit reports a same-origin request it cancelled because the page was left (a link prefetch, a fetch in flight) as "... due to access control checks";
      // that is the browser's own abort (ERR_ABORTED in Chromium), not a failure of the screen. A cross-origin block is still reported.
      if (/due to access control checks/.test(e.message) && e.message.includes(origin.replace(/^https?:\/\//, ''))) return;
      errs.push(`${cur} [script] ${e.message.slice(0, 150)}`);
    });
    // P1-2: anything the Content-Security-Policy blocks is a failure (Chromium and WebKit say "Content Security Policy", Firefox "Content-Security-Policy")
    page.on('console', (m) => { if (/Content.Security.Policy/i.test(m.text())) errs.push(`${cur} [csp] ${m.text().slice(0, 160)}`); });
    page.on('response', (r) => { const u = r.url(); if (u.includes('/api/') && r.status() >= 400 && r.status() !== 401 && !u.includes('/me/avatar')) errs.push(`${cur} [${r.status()}] ${r.request().method()} ${new URL(u).pathname}`); });
    try {
      await loginUi(page, `demo-${product}@demo.local`, DEMO_PW);
      const links = [...new Set((await menuLinks(page)).map((l) => l.href))];
      const forms = links.filter((l) => /^\/app\/e\/[A-Za-z]+$/.test(l)).map((l) => `${l}/new`);
      expect(links.length, 'the menu lists screens').toBeGreaterThan(5);
      for (const p of [...links, ...forms]) {
        cur = p; const t0 = Date.now();
        await page.goto(p, { waitUntil: 'load', timeout: 30_000 }).catch((e: Error) => errs.push(`${p} [open] ${e.message.slice(0, 80)}`));
        await page.waitForLoadState('networkidle', { timeout: 5_000 }).catch(() => {}); // the screen's own data calls; live screens that poll never go idle
        times.push([p, Date.now() - t0]);
        const text = await page.locator('main').innerText().catch(() => '');
        if (/\bundefined\b|\bNaN\b|\[object Object\]/.test(text)) errs.push(`${p} [text] undefined / NaN / [object Object]`);
        const over = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth); if (over > 2) errs.push(`${p} [sideways scroll] ${over}px`);
        const dir = await page.evaluate(() => `${document.documentElement.lang}/${document.documentElement.dir}`); if (dir !== (locale === 'en' ? 'en/ltr' : 'ar/rtl')) errs.push(`${p} [direction] html is ${dir}`);
        if (width < 500) { const u = await usability(page); for (const h of u.hard) errs.push(`${p} [phone] ${h}`); for (const s of u.soft) soft.set(s, (soft.get(s) ?? 0) + 1); }
      }
    } finally {
      times.sort((a, z) => z[1] - a[1]);
      if (times.length) test.info().annotations.push({ type: 'screens', description: `${times.length} screens; slowest ${times.slice(0, 3).map(([p, t]) => `${p} ${t}ms`).join(', ')}; median ${times[Math.floor(times.length / 2)][1]}ms` });
      if (soft.size) test.info().annotations.push({ type: 'phone (report only)', description: [...soft].sort((a, z) => z[1] - a[1]).slice(0, 10).map(([k, n]) => `${n}x ${k}`).join('; ') });
    }
    expect([...new Set(errs)], [...new Set(errs)].join('\n')).toEqual([]);
    await ctx.close();
  });
}
