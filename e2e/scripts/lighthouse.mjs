// Lighthouse (mobile profile, simulated throttling) on the login page and every product's demo site (npm run seed:demo first).
// Fails when accessibility, best practices or SEO is under 100, or performance under LH_MIN_PERF (default 90). One line per page.
// Usage: cd e2e && npm run lighthouse     (E2E_BASE_URL, CHROME_PATH or E2E_CHROMIUM_PATH, LH_MIN_PERF)
import { launch } from 'chrome-launcher';
import lighthouse from 'lighthouse';
import { chromium } from '@playwright/test';

const BASE = process.env.E2E_BASE_URL ?? 'http://localhost:3000';
const PRODUCTS = ['medical', 'realestate', 'ecommerce', 'restaurant', 'automotive', 'learning', 'construction', 'booking', 'fleet', 'business'];
const PAGES = ['/login', ...PRODUCTS.map((p) => `/sites/demo-${p}`)];
const MIN = { performance: Number(process.env.LH_MIN_PERF ?? 90), accessibility: 100, 'best-practices': 100, seo: 100 };
const chromePath = process.env.CHROME_PATH ?? process.env.E2E_CHROMIUM_PATH ?? chromium.executablePath();

const chrome = await launch({ chromePath, chromeFlags: ['--headless=new', '--no-sandbox', '--disable-gpu'] });
const failures = [];
try {
  for (const path of PAGES) {
    const r = await lighthouse(`${BASE}${path}`, { port: chrome.port, output: 'json', logLevel: 'error', locale: 'ar', onlyCategories: Object.keys(MIN) });
    const c = r.lhr.categories; const scores = Object.fromEntries(Object.keys(MIN).map((k) => [k, Math.round((c[k]?.score ?? 0) * 100)]));
    const a = r.lhr.audits; const low = Object.entries(MIN).filter(([k, m]) => scores[k] < m).map(([k]) => k);
    console.log(`${low.length ? 'FAIL' : 'ok  '} ${path.padEnd(26)} ${Object.entries(scores).map(([k, v]) => `${k}=${v}`).join(' ')}  LCP=${a['largest-contentful-paint'].displayValue} CLS=${a['cumulative-layout-shift'].displayValue} TBT=${a['total-blocking-time'].displayValue}`);
    // Below the bar: say why (LCP phases, what shifted and why, the web fonts), so a CI log alone shows the cause
    if (low.length) {
      const phases = a['lcp-phases-insight']?.details?.items ?? a['largest-contentful-paint-element']?.details?.items?.[1]?.items ?? [];
      console.log(`     LCP phases: ${phases.map((x) => `${x.phase ?? x.label} ${Math.round(x.timing ?? 0)}ms`).join(' | ')}`);
      for (const x of (a['layout-shifts']?.details?.items ?? []).slice(0, 3)) console.log(`     shift ${(x.score ?? 0).toFixed(3)} ${x.node?.snippet ?? ''} ${(x.subItems?.items ?? []).map((c) => c.cause).join(', ')}`);
      const fonts = (a['network-requests']?.details?.items ?? []).filter((x) => x.resourceType === 'Font');
      console.log(`     web fonts: ${fonts.length} files, ${Math.round(fonts.reduce((n, x) => n + (x.transferSize ?? 0), 0) / 1024)} KB, last at ${Math.round(Math.max(0, ...fonts.map((x) => x.networkEndTime ?? 0)))}ms`);
    }
    if (low.length) failures.push(`${path}: ${low.join(', ')}`);
  }
} finally { await chrome.kill(); }
if (failures.length) { console.error(`\nUnder the bar:\n${failures.join('\n')}`); process.exit(1); }
console.log('\nAll pages meet the bar.');
