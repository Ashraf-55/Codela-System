import { expect, test } from '@playwright/test';
import { business, PW } from './helpers';


test('tenant isolation: business B cannot read or change business A records', async ({ browser }) => {
  const a = await business(browser, 'medical'); const b = await business(browser, 'medical');
  const p = await a.ctx.request.post('/api/v1/tenant/p/patient', { data: { name: 'Secret Patient', phone: '01011112222' }, headers: { 'x-csrf-token': a.csrf } }); expect(p.status()).toBe(201);
  const pid = (await p.json()).data.id;
  expect((await b.ctx.request.get(`/api/v1/tenant/p/patient/${pid}`)).status()).toBe(404);
  expect((await b.ctx.request.patch(`/api/v1/tenant/p/patient/${pid}`, { data: { name: 'x' }, headers: { 'x-csrf-token': b.csrf } })).status()).toBe(404);
  expect(JSON.stringify(await (await b.ctx.request.get('/api/v1/tenant/p/patient')).json())).not.toContain('Secret Patient');
});

test('protected routes: anonymous users are bounced and admin APIs refuse tenant sessions', async ({ page, browser }) => {
  await page.goto('/app'); await expect(page).toHaveURL(/login/);
  const a = await business(browser, 'medical'); expect((await a.ctx.request.get('/api/v1/platform/tenants')).status()).toBe(401);
});

test('login lock-out after repeated wrong passwords', async ({ browser }) => {
  const a = await business(browser, 'medical'); const anon = (await browser.newContext()).request;
  for (let i = 0; i < 5; i++) await anon.post('/api/v1/auth/login', { data: { email: a.email, password: 'wrong-pass-1' } });
  const r = await anon.post('/api/v1/auth/login', { data: { email: a.email, password: PW } }); expect(r.status()).toBe(429);
});

test('uploads: a script disguised as an image is rejected', async ({ browser }) => {
  const a = await business(browser, 'medical');
  const r = await a.ctx.request.post('/api/v1/tenant/files?purpose=logo', { data: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'), headers: { 'x-csrf-token': a.csrf, 'content-type': 'application/octet-stream', 'x-file-name': 'logo.png' } });
  expect(r.status()).toBe(415);
});

/* Live checks against the running app (moved from the manual browser probe, P0-7): what a deployment must still do once it is built and served. */
test('session cookies: HttpOnly and SameSite; a write without the CSRF token is refused', async ({ browser }) => {
  const ctx = await browser.newContext(); const slug = `ck${Date.now().toString(36)}`;
  const r = await ctx.request.post('/api/v1/auth/register-business', { data: { businessName: `Cookie ${slug}`, slug, productSlug: 'business', name: 'Owner', email: `o@${slug}.test`, password: PW } }); expect(r.status()).toBe(201);
  const sid = r.headersArray().filter((h) => h.name.toLowerCase() === 'set-cookie').map((h) => h.value).find((v) => v.startsWith('sid=')) ?? '';
  expect(sid).toMatch(/HttpOnly/i); expect(sid).toMatch(/SameSite=(Lax|Strict)/i);
  expect((await ctx.request.post('/api/v1/tenant/p/customer', { data: { name: 'No token' } })).status()).toBe(403);
});

test('hostile input: SQL in search, sort and filters leaks nothing; path traversal on files is refused; read-only fields stay', async ({ browser }) => {
  const a = await business(browser, 'business'); const rq = a.api; await a.mk('customer', { name: 'Visible Co' });
  const search = await rq.get(`/api/v1/tenant/p/customer?q=${encodeURIComponent("' OR 1=1 --")}`); expect(search.status()).toBe(200); expect((await search.json()).data).toHaveLength(0);
  expect([200, 400]).toContain((await rq.get(`/api/v1/tenant/p/customer?sort=${encodeURIComponent('data); DROP TABLE records; --')}`)).status());
  const flt = await rq.get(`/api/v1/tenant/p/project?status=${encodeURIComponent("x' OR '1'='1")}`); expect(flt.status() === 400 || (await flt.json()).data.length === 0).toBe(true);
  expect((await (await rq.get('/api/v1/tenant/p/customer')).json()).data.map((c: { data: { name: string } }) => c.data.name)).toContain('Visible Co'); // the table is still there
  expect([400, 404]).toContain((await rq.get('/api/v1/files/..%2F..%2F..%2Fetc%2Fpasswd')).status());
  const pid = await a.mk('project', { name: 'Fit-out' }); const u = await a.call('patch', `/tenant/p/project/${pid}`, { name: 'Fit-out 2', progress: 99, spent: 5 });
  expect(u.status()).toBe(200); expect((await u.json()).data.data).toMatchObject({ name: 'Fit-out 2', progress: 0, spent: 0 }); // computed fields cannot be written
});

test('a staff login sees only its own part: a lab technician cannot open invoices or payments', async ({ browser }) => {
  const a = await business(browser, 'medical');
  expect((await a.call('post', '/tenant/employees', { name: 'Lab Tech', email: `lab@${a.slug}.test`, password: 'Emp-Pass-1234!', role: 'lab_technician' })).status()).toBe(201);
  const lab = (await browser.newContext()).request; expect((await lab.post('/api/v1/auth/login', { data: { email: `lab@${a.slug}.test`, password: 'Emp-Pass-1234!' } })).status()).toBe(200);
  expect((await lab.get('/api/v1/tenant/p/invoice')).status()).toBe(403); expect((await lab.get('/api/v1/tenant/p/payment')).status()).toBe(403);
  expect((await lab.get('/api/v1/tenant/p/patient')).status()).toBe(200);
});

test('stored markup is shown as text, never run; login never sends the user to another site', async ({ browser }) => {
  const a = await business(browser, 'business'); const name = `<img src=x onerror="window.__xss=1">XSS-${a.slug}`; await a.mk('customer', { name });
  const page = await a.ctx.newPage(); let dialog = false; page.on('dialog', (d) => { dialog = true; void d.dismiss(); });
  await page.goto('/app/e/customer?q=XSS'); await expect(page.getByText(`XSS-${a.slug}`).first()).toBeVisible();
  expect(await page.evaluate(() => (window as unknown as { __xss?: number }).__xss)).toBeUndefined(); expect(dialog).toBe(false);
  await expect(page.getByText(name).first()).toBeVisible(); // the markup itself is visible text
  const fresh = await (await browser.newContext()).newPage(); await fresh.goto(`/login?next=${encodeURIComponent('https://evil.example/steal')}`);
  await fresh.getByLabel(/email|البريد/i).fill(a.email); await fresh.getByLabel(/password|كلمة/i).fill(PW); await fresh.getByRole('button', { name: /login|دخول/i }).click();
  await fresh.waitForURL((u) => u.pathname.startsWith('/app')); expect(new URL(fresh.url()).host).toBe(new URL(test.info().project.use.baseURL ?? 'http://localhost:3000').host);
});
