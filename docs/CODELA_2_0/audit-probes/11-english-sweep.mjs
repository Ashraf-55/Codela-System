// Every product's site and dashboard in English (LTR) at 1440 and 390: direction, horizontal overflow, console errors.
const { chromium } = await import(new URL('../../../e2e/node_modules/playwright/index.mjs', import.meta.url).href);
const P = ['medical','realestate','ecommerce','restaurant','automotive','learning','construction','booking','fleet','business'];
(async () => { const b = await chromium.launch({ executablePath: process.env.E2E_CHROMIUM_PATH }); const out = [];
 for (const s of P) for (const w of [1440, 390]) {
  const ctx = await b.newContext({ viewport: { width: w, height: 900 } }); await ctx.addCookies([{ name: 'locale', value: 'en', url: 'http://localhost:3000' }]);
  const p = await ctx.newPage(); const errs = []; p.on('console', (m) => { if (m.type() === 'error') errs.push(m.text().slice(0, 80)); }); p.on('pageerror', (e) => errs.push('PAGEERR ' + e.message.slice(0, 80)));
  const check = async (label) => { await p.waitForLoadState('networkidle'); const r = await p.evaluate(() => { const main = document.querySelector('main') ?? document.body; const txt = main.innerText; const ar = (txt.match(/[\u0600-\u06FF]+/g) || []);
    return { dir: document.documentElement.dir, overflow: document.documentElement.scrollWidth - window.innerWidth, arabicWords: ar.length, sample: [...new Set(ar)].slice(0, 6).join(' ') }; });
    out.push(`${s.padEnd(12)} ${String(w).padEnd(4)} ${label.padEnd(5)} dir=${r.dir} overflowX=${r.overflow} arabicWords=${r.arabicWords} ${r.arabicWords ? '[' + r.sample + ']' : ''} errors=${errs.length}${errs.length ? ' ' + errs[0] : ''}`); errs.length = 0; };
  await p.goto(`http://localhost:3000/sites/demo-${s}`); await check('site');
  await p.goto('http://localhost:3000/login'); await p.getByLabel(/email/i).fill(`demo-${s}@demo.local`); await p.getByLabel(/password/i).fill('Demo-Pass-2026!'); await p.getByRole('button', { name: /sign in|log in|login/i }).click(); await p.waitForURL(/\/app/); await check('app');
  await ctx.close(); }
 console.log(out.join('\n')); await b.close(); })();
