// What each public page makes the browser download before it can draw (performance plan, stage 0): the HTML, the stylesheets it links
// and the scripts it loads, raw and gzip. Fails when a page is over its budget in site-size-budget.json, so the weight cannot creep back.
// Scripts a page fetches later on its own (a lazily loaded product island) are not counted: they do not hold up the first paint.
// Usage: cd e2e && npm run size     (E2E_BASE_URL; the demo data must be seeded). --write records the current sizes, plus 3%, as the budget.
import { readFileSync, writeFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';

const BASE = process.env.E2E_BASE_URL ?? 'http://localhost:3000';
const PRODUCTS = ['medical', 'realestate', 'ecommerce', 'restaurant', 'automotive', 'learning', 'construction', 'booking', 'fleet', 'business'];
const PAGES = ['/login', ...PRODUCTS.map((p) => `/sites/demo-${p}`)];
const BUDGET_FILE = new URL('./site-size-budget.json', import.meta.url);
const budget = JSON.parse(readFileSync(BUDGET_FILE, 'utf8'));
const KB = (n) => Math.round(n / 1024);

const cache = new Map(); // a chunk shared by several pages is fetched once
async function size(url) {
  if (!cache.has(url)) {
    const r = await fetch(url); if (!r.ok) throw new Error(`${url}: HTTP ${r.status}`);
    const b = Buffer.from(await r.arrayBuffer()); cache.set(url, { raw: b.length, gz: gzipSync(b).length });
  }
  return cache.get(url);
}
const attrs = (html, re) => [...new Set([...html.matchAll(re)].map((m) => m[1].replaceAll('&amp;', '&')))];

const rows = []; const over = [];
for (const path of PAGES) {
  const r = await fetch(`${BASE}${path}`); if (!r.ok) throw new Error(`${path}: HTTP ${r.status}`);
  const html = await r.text(); const hb = Buffer.from(html);
  const css = attrs(html, /<link[^>]+rel="stylesheet"[^>]*href="([^"]+)"/g).concat(attrs(html, /<link[^>]+href="([^"]+)"[^>]*rel="stylesheet"/g));
  // a script marked noModule is the legacy-browser fallback (polyfills): modern browsers, and Lighthouse, never download it
  const js = [...html.matchAll(/<script([^>]*)>/g)].map((m) => m[1]).filter((a) => !/\bnomodule\b/i.test(a)).map((a) => /\bsrc="([^"]+)"/.exec(a)?.[1]).filter(Boolean).map((u) => u.replaceAll('&amp;', '&'));
  const sum = async (list) => { let raw = 0, gz = 0; for (const u of new Set(list)) { const s = await size(new URL(u, BASE).href); raw += s.raw; gz += s.gz; } return { raw, gz, n: new Set(list).size }; };
  const row = { path, html: { raw: hb.length, gz: gzipSync(hb).length, n: 1 }, css: await sum(css), js: await sum(js) };
  rows.push(row);
  const b = budget[path];
  for (const k of ['html', 'css', 'js']) if (b && KB(row[k].raw) > b[k]) over.push(`${path} ${k} ${KB(row[k].raw)} KB > budget ${b[k]} KB`);
  if (!b && !process.argv.includes('--write')) over.push(`${path} has no budget: run with --write and commit site-size-budget.json`);
}

for (const x of rows) console.log(`${x.path.padEnd(26)} ${['html', 'css', 'js'].map((k) => `${k} ${String(KB(x[k].raw)).padStart(4)} KB (gzip ${String(KB(x[k].gz)).padStart(3)}, ${x[k].n} file${x[k].n === 1 ? '' : 's'})`).join('   ')}`);
if (process.argv.includes('--write')) {
  writeFileSync(BUDGET_FILE, `${JSON.stringify(Object.fromEntries(rows.map((x) => [x.path, Object.fromEntries(['html', 'css', 'js'].map((k) => [k, Math.ceil(KB(x[k].raw) * 1.03)]))])), null, 2)}\n`);
  console.log('budget written: site-size-budget.json (raw KB, current size + 3%)');
} else if (over.length) { console.error(`\nsize: over budget\n  ${over.join('\n  ')}`); process.exit(1); } else console.log('\nsize: every page within its budget (raw KB, site-size-budget.json)');
