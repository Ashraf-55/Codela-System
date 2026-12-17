// Lighthouse (mobile profile, simulated throttling) on the login page and every product's demo site (npm run seed:demo first).
// Each page runs LH_RUNS times (default 3; the Lighthouse team's advice for its run-to-run variance). Fails when accessibility,
// best practices or SEO is under 100 in ANY run, or when the MEDIAN performance is under LH_MIN_PERF (default 90). Every run's
// performance is printed, so a page that passes on its median while one run was low is visible in the log.
// Usage: cd e2e && npm run lighthouse     (E2E_BASE_URL, CHROME_PATH or E2E_CHROMIUM_PATH, LH_MIN_PERF, LH_RUNS)
import { launch } from 'chrome-launcher';
import lighthouse from 'lighthouse';
import { chromium } from '@playwright/test';

const BASE = process.env.E2E_BASE_URL ?? 'http://localhost:3000';
const PRODUCTS = ['medical', 'realestate', 'ecommerce', 'restaurant', 'automotive', 'learning', 'construction', 'booking', 'fleet', 'business'];
const PAGES = ['/login', ...PRODUCTS.map((p) => `/sites/demo-${p}`)];
const RUNS = Math.max(1, Number(process.env.LH_RUNS ?? 3));
const MIN = { performance: Number(process.env.LH_MIN_PERF ?? 90), accessibility: 100, 'best-practices': 100, seo: 100 };
const chromePath = process.env.CHROME_PATH ?? process.env.E2E_CHROMIUM_PATH ?? chromium.executablePath();

const chrome = await launch({ chromePath, chromeFlags: ['--headless=new', '--no-sandbox', '--disable-gpu'] });
const failures = [];
try {
  for (const path of PAGES) {
    const runs = [];
    for (let i = 0; i < RUNS; i++) {
      const r = await lighthouse(`${BASE}${path}`, { port: chrome.port, output: 'json', logLevel: 'error', locale: 'ar', onlyCategories: Object.keys(MIN) });
      runs.push({ a: r.lhr.audits, s: Object.fromEntries(Object.keys(MIN).map((k) => [k, Math.round((r.lhr.categories[k]?.score ?? 0) * 100)])) });
    }
    // The median run by performance gives the performance score and the metrics shown; the other categories take their LOWEST score
    const mid = [...runs].sort((x, y) => x.s.performance - y.s.performance)[Math.floor((runs.length - 1) / 2)];
    const scores = Object.fromEntries(Object.keys(MIN).map((k) => [k, k === 'performance' ? mid.s.performance : Math.min(...runs.map((x) => x.s[k]))]));
    const a = mid.a; const low = Object.entries(MIN).filter(([k, m]) => scores[k] < m).map(([k]) => k);
    const perfRuns = runs.length > 1 ? `(runs ${runs.map((x) => x.s.performance).join('/')}) ` : '';
    const worstCls = Math.max(...runs.map((x) => x.a['cumulative-layout-shift'].numericValue ?? 0));
    console.log(`${low.length ? 'FAIL' : 'ok  '} ${path.padEnd(26)} ${Object.entries(scores).map(([k, v]) => `${k}=${v}`).join(' ')} ${perfRuns} LCP=${a['largest-contentful-paint'].displayValue} CLS(max)=${worstCls.toFixed(3)} TBT=${a['total-blocking-time'].displayValue}`);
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
