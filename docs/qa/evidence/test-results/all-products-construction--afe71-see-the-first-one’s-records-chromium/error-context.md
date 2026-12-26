# Instructions

- Following Playwright test failed.
- Explain why, be concise, respect Playwright best practices.
- Provide a snippet of code with the fix, if possible.

# Test info

- Name: all-products.spec.ts >> construction >> tenant isolation: a second business of the same product cannot see the first one’s records
- Location: tests/all-products.spec.ts:37:5

# Error details

```
Error: {"error":{"code":"RATE_LIMITED","message":"Too many attempts, try again later","messageAr":"محاولات كثيرة جدًا، حاول مرة أخرى بعد قليل"}}

expect(received).toBe(expected) // Object.is equality

Expected: 201
Received: 429
```

# Page snapshot

```yaml
- generic [active] [ref=f2e1]:
  - link "تخطَّ إلى المحتوى" [ref=f2e2] [cursor=pointer]:
    - /url: "#main"
  - generic [ref=f2e3]:
    - banner [ref=f2e4]:
      - generic [ref=f2e5]:
        - generic [ref=f2e6]:
          - generic [aria-hidden] [ref=f2e7]: E
          - generic [ref=f2e8]: E2E medical e2eea9qln4
        - navigation "Site" [ref=f2e9]:
          - link "من نحن" [ref=f2e10] [cursor=pointer]:
            - /url: "#sec-about"
          - link "ماذا نقدّم" [ref=f2e11] [cursor=pointer]:
            - /url: "#sec-services"
          - link "مواعيد العمل" [ref=f2e12] [cursor=pointer]:
            - /url: "#sec-hours"
          - link "احجز الآن" [ref=f2e13] [cursor=pointer]:
            - /url: "#book"
          - link "تواصل" [ref=f2e14] [cursor=pointer]:
            - /url: "#contact"
          - link "حسابي" [ref=f2e15] [cursor=pointer]:
            - /url: /sites/e2eea9qln4/portal
    - main [ref=f2e16]:
      - region "E2E medical e2eea9qln4 رعاية طبية تثق فيها" [ref=f2e17]:
        - generic [ref=f2e47]:
          - heading "E2E medical e2eea9qln4 رعاية طبية تثق فيها" [level=1] [ref=f2e48]:
            - generic [ref=f2e49]: E2E medical e2eea9qln4
            - text: رعاية طبية تثق فيها
          - paragraph [ref=f2e50]: احجز موعدك أونلاين مع أطباء متخصصين.
          - generic [ref=f2e51]:
            - link "تعرّف على أطبائنا" [ref=f2e52] [cursor=pointer]:
              - /url: "#doctors"
            - link "تواصل معنا" [ref=f2e53] [cursor=pointer]:
              - /url: "#contact"
          - list "أهم المميزات" [ref=f2e54]:
            - listitem [ref=f2e55]:
              - generic [ref=f2e60]: حجز أونلاين
            - listitem [ref=f2e61]:
              - generic [ref=f2e66]: أطباء متخصصون
            - listitem [ref=f2e67]:
              - generic [ref=f2e71]: تحاليل وأشعة
            - listitem [ref=f2e72]:
              - generic [ref=f2e77]: خصوصية كاملة
      - generic [ref=f2e79]:
        - heading "من نحن" [level=2] [ref=f2e81]
        - generic [ref=f2e82]:
          - article [ref=f2e84]:
            - heading "أطباء متخصصون في كل التخصصات" [level=3] [ref=f2e89]
          - article [ref=f2e91]:
            - heading "حجز أونلاين بدون انتظار" [level=3] [ref=f2e96]
          - article [ref=f2e98]:
            - heading "خصوصية كاملة لملفك الطبي" [level=3] [ref=f2e103]
          - article [ref=f2e105]:
            - heading "أسعار معلنة وواضحة" [level=3] [ref=f2e109]
        - group [ref=f2e110]:
          - generic "اعرف أكثر" [ref=f2e111] [cursor=pointer]
      - generic [ref=f2e113]:
        - heading "خدماتنا" [level=2] [ref=f2e115]
        - generic [ref=f2e116]:
          - article [ref=f2e118]:
            - heading "الكشف والاستشارات" [level=3] [ref=f2e123]
            - paragraph [ref=f2e124]: كشف واستشارة مع أطباء كل التخصصات.
          - article [ref=f2e126]:
            - heading "التحاليل الطبية" [level=3] [ref=f2e130]
            - paragraph [ref=f2e131]: تحاليل دقيقة مع نتائج واضحة.
          - article [ref=f2e133]:
            - heading "الأشعة والتصوير" [level=3] [ref=f2e137]
            - paragraph [ref=f2e138]: أشعة وتصوير تشخيصي بتقارير مكتوبة.
          - article [ref=f2e140]:
            - heading "الصيدلية" [level=3] [ref=f2e145]
            - paragraph [ref=f2e146]: صرف الأدوية والروشتات داخل المركز.
        - group [ref=f2e147]:
          - generic "اعرف أكثر" [ref=f2e148] [cursor=pointer]
      - generic [ref=f2e150]:
        - heading "أطباؤنا" [level=2] [ref=f2e151]
        - paragraph [ref=f2e152]: لا يوجد أطباء في هذا التخصص حاليًا.
      - generic [ref=f2e154]:
        - generic [ref=f2e155]:
          - heading "احجز موعدًا" [level=3] [ref=f2e156]
          - generic [ref=f2e157]:
            - generic [ref=f2e158]:
              - text: الطبيب
              - combobox "الطبيب" [ref=f2e159]:
                - option "اختر الطبيب…" [selected]
            - generic [ref=f2e160]:
              - text: الخدمة (اختياري)
              - combobox "الخدمة (اختياري)" [ref=f2e161]:
                - option "كشف عام" [selected]
            - generic [ref=f2e162]:
              - text: التاريخ
              - textbox "التاريخ" [ref=f2e163]: 2026-12-26
        - generic [ref=f2e164]:
          - heading "متابعة موعدك" [level=3] [ref=f2e165]
          - generic [ref=f2e166]:
            - generic [ref=f2e167]:
              - text: رقم الحجز
              - textbox "رقم الحجز" [ref=f2e168]:
                - /placeholder: AP-0001
            - generic [ref=f2e169]:
              - text: الهاتف
              - textbox "الهاتف" [ref=f2e170]
            - button "بحث" [ref=f2e171] [cursor=pointer]
      - generic [ref=f2e173]:
        - heading "ادفع عبر إنستا باي أو فودافون كاش" [level=2] [ref=f2e174]
        - generic [ref=f2e175]:
          - generic [ref=f2e176]:
            - text: رقم الفاتورة *
            - textbox "رقم الفاتورة *" [ref=f2e177]
          - generic [ref=f2e178]:
            - text: رقم هاتفك *
            - textbox "رقم هاتفك *" [ref=f2e179]
          - button "عرض المبلغ المستحق" [ref=f2e181] [cursor=pointer]
      - generic [ref=f2e183]:
        - heading "ساعات العمل" [level=2] [ref=f2e184]
        - table "ساعات العمل" [ref=f2e187]:
          - caption [ref=f2e188]: ساعات العمل
          - rowgroup [ref=f2e189]:
            - row [ref=f2e190]:
              - columnheader "اليوم" [ref=f2e191]
              - columnheader "الساعات" [ref=f2e192]
          - rowgroup [ref=f2e193]:
            - row [ref=f2e194]:
              - rowheader "السبت" [ref=f2e195]
              - cell "09:00 – 17:00" [ref=f2e196]
            - row [ref=f2e198]:
              - rowheader "الأحد" [ref=f2e199]
              - cell "09:00 – 17:00" [ref=f2e200]
            - row [ref=f2e202]:
              - rowheader "الاثنين" [ref=f2e203]
              - cell "09:00 – 17:00" [ref=f2e204]
            - row [ref=f2e206]:
              - rowheader "الثلاثاء" [ref=f2e207]
              - cell "09:00 – 17:00" [ref=f2e208]
            - row [ref=f2e210]:
              - rowheader "الأربعاء" [ref=f2e211]
              - cell "09:00 – 17:00" [ref=f2e212]
            - row [ref=f2e214]:
              - rowheader "الخميس" [ref=f2e215]
              - cell "09:00 – 17:00" [ref=f2e216]
            - row [ref=f2e218]:
              - rowheader "الجمعة" [ref=f2e219]
              - cell "مغلق" [ref=f2e220]
      - generic [ref=f2e222]:
        - heading "تواصل معنا" [level=2] [ref=f2e223]
        - generic [ref=f2e225]:
          - form "استفسار" [ref=f2e226]:
            - heading "استفسار" [level=3] [ref=f2e227]
            - generic [ref=f2e228]:
              - generic [ref=f2e229]:
                - text: الاسم *
                - textbox "الاسم *" [ref=f2e230]
              - generic [ref=f2e231]:
                - text: الهاتف *
                - textbox "الهاتف *" [ref=f2e232]
              - generic [ref=f2e233]:
                - text: البريد الإلكتروني
                - textbox "البريد الإلكتروني" [ref=f2e234]
              - generic [ref=f2e235]:
                - text: الرسالة *
                - textbox "الرسالة *" [ref=f2e236]
            - textbox [aria-hidden]
            - button "إرسال" [ref=f2e238] [cursor=pointer]
          - form "طلب حجز" [ref=f2e239]:
            - heading "طلب حجز" [level=3] [ref=f2e240]
            - generic [ref=f2e241]:
              - generic [ref=f2e242]:
                - text: الاسم *
                - textbox "الاسم *" [ref=f2e243]
              - generic [ref=f2e244]:
                - text: الهاتف *
                - textbox "الهاتف *" [ref=f2e245]
              - generic [ref=f2e246]:
                - text: الطبيب
                - combobox "الطبيب" [ref=f2e247]:
                  - option [selected]
              - generic [ref=f2e248]:
                - text: الخدمة
                - combobox "الخدمة" [ref=f2e249]:
                  - option [selected]
              - generic [ref=f2e250]:
                - text: التاريخ المفضل
                - textbox "التاريخ المفضل" [ref=f2e251]
              - generic [ref=f2e252]:
                - text: الوقت المفضل
                - textbox "الوقت المفضل" [ref=f2e253]
              - generic [ref=f2e254]:
                - text: الرسالة
                - textbox "الرسالة" [ref=f2e255]
            - textbox [aria-hidden]
            - button "إرسال" [ref=f2e257] [cursor=pointer]
    - contentinfo [ref=f2e258]:
      - generic [ref=f2e260]:
        - text: © 2026 E2E medical e2eea9qln4 · بدعم من
        - link "Codela" [ref=f2e261] [cursor=pointer]:
          - /url: https://codela.tech
  - alert [ref=f2e262]
```

# Test source

```ts
  1  | import { createHmac } from 'node:crypto';
  2  | import { expect, type Browser, type Page } from '@playwright/test';
  3  | 
  4  | /** Shared by the specs (one copy only): a throw-away business per journey, the owner's password, the problem watcher and the UI login. */
  5  | export const PW = 'Str0ng-Pass!1';
  6  | export const PRODUCTS = ['medical', 'realestate', 'ecommerce', 'restaurant', 'automotive', 'learning', 'construction', 'booking', 'fleet', 'business'] as const;
  7  | export const uid = () => `e2e${Math.random().toString(36).slice(2, 9)}`;
  8  | 
  9  | /** Registers a new business through the API; its browser context is already signed in as the owner. */
  10 | export async function business(browser: Browser, product: string, opts: { name?: string; publish?: boolean } = {}) {
  11 |   const slug = uid(); const ctx = await browser.newContext(); const api = ctx.request;
  12 |   const r = await api.post('/api/v1/auth/register-business', { data: { businessName: `${opts.name ?? 'E2E'} ${product} ${slug}`, slug, productSlug: product, name: 'Owner', email: `o@${slug}.test`, password: PW } });
> 13 |   expect(r.status(), await r.text()).toBe(201); const csrf = (await r.json()).data.csrfToken as string;
     |                                      ^ Error: {"error":{"code":"RATE_LIMITED","message":"Too many attempts, try again later","messageAr":"محاولات كثيرة جدًا، حاول مرة أخرى بعد قليل"}}
  14 |   const call = (m: 'post' | 'put' | 'patch', u: string, data: object = {}) => api[m](`/api/v1${u}`, { data, headers: { 'x-csrf-token': csrf } });
  15 |   if (opts.publish) { const pub = await call('post', '/tenant/site/publish'); expect(pub.status(), await pub.text()).toBe(200); }
  16 |   const h = { 'x-csrf-token': csrf };
  17 |   /** Creates a record through the API (must succeed) and returns its id. */
  18 |   const mk = async (entity: string, data: object) => { const x = await api.post(`/api/v1/tenant/p/${entity}`, { data, headers: h }); expect(x.status(), await x.text()).toBe(201); return (await x.json()).data.id as string; };
  19 |   return { ctx, api, slug, csrf, h, call, mk, name: `${opts.name ?? 'E2E'} ${product} ${slug}`, email: `o@${slug}.test` };
  20 | }
  21 | 
  22 | /** Collects script errors, failed requests and 5xx answers while a page is used. Browser-cancelled requests and unreachable font hosts are not problems. */
  23 | export function watch(page: Page) {
  24 |   const problems: string[] = [];
  25 |   page.on('pageerror', (e) => problems.push(`pageerror: ${e.message}`));
  26 |   page.on('requestfailed', (r) => { const err = r.failure()?.errorText ?? ''; if (err.includes('ERR_ABORTED') || /^https:\/\/fonts\.(googleapis|gstatic)\.com\//.test(r.url())) return; problems.push(`requestfailed: ${r.url()} ${err}`); });
  27 |   page.on('response', (r) => { if (r.status() >= 500) problems.push(`HTTP ${r.status()}: ${r.url()}`); });
  28 |   return problems;
  29 | }
  30 | 
  31 | export async function loginUi(page: Page, email: string, password = PW) {
  32 |   await page.goto('/login'); await page.getByLabel(/email|البريد/i).fill(email); await page.getByLabel(/password|كلمة/i).fill(password);
  33 |   await page.getByRole('button', { name: /log ?in|دخول/i }).click(); await page.waitForURL(/\/app/);
  34 | }
  35 | 
  36 | /** Every link of the side menu with its visible name (emoji and icons stripped), all groups opened. */
  37 | export async function menuLinks(page: Page) {
  38 |   await page.locator('aside a[href^="/app"]').first().waitFor({ state: 'attached' }); // the menu is drawn once the app has loaded the user (a cold server is slower)
  39 |   // the essential menu (P1-1) keeps the other pages under «كل الأقسام»: open it so every page is listed
  40 |   const all = page.locator('aside').getByRole('button', { name: /كل الأقسام|All sections/, includeHidden: true }); if (await all.count()) { await all.evaluate((b) => (b as HTMLElement).click()); await page.locator('aside').getByRole('button', { name: /القائمة الأساسية|Essential menu/, includeHidden: true }).waitFor({ state: 'attached' }); } // works with the phone drawer closed too
  41 |   await page.locator('aside details:not([open]) > summary').evaluateAll((els) => els.forEach((e) => (e as HTMLElement).click()));
  42 |   return page.locator('aside a[href^="/app"]').evaluateAll((as) => as.map((a) => ({ href: a.getAttribute('href') ?? '', name: (a.textContent ?? '').replace(/[^\p{L}\p{N} ]/gu, '').replace(/\s+/g, ' ').trim() })));
  43 | }
  44 | 
  45 | /** The app's own messages (role="alert"). Next.js keeps a hidden route announcer with role="alert" on every page, so a bare getByRole('alert') matches at once and a test would not wait for the real message (that was the flaky site-builder test, P0-6). */
  46 | export const notice = (page: Page) => page.locator('[role="alert"]:not(#__next-route-announcer__)');
  47 | 
  48 | /**
  49 |  * P1-3: platform staff must use two-step sign-in. The test admin is created with E2E_ADMIN_TOTP_SECRET (npm run verify does it),
  50 |  * and every admin sign-in sends the current code. A code is accepted once per account, so a second sign-in in the same
  51 |  * 30 seconds uses the next step (still within the server's allowed drift) or waits for it.
  52 |  */
  53 | const lastStep = new Map<string, number>(); // per secret: a code is accepted once per account
  54 | export async function adminOtp(secret = process.env.E2E_ADMIN_TOTP_SECRET ?? ''): Promise<string> {
  55 |   expect(secret, 'E2E_ADMIN_TOTP_SECRET (the admin is created with ADMIN_TOTP_SECRET)').toMatch(/^[A-Z2-7]{16,64}$/);
  56 |   const cur = Math.floor(Date.now() / 30_000); const step = Math.max(cur, (lastStep.get(secret) ?? 0) + 1);
  57 |   if (step > cur + 1) { await new Promise((r) => setTimeout(r, (step - 1) * 30_000 - Date.now() + 500)); }
  58 |   lastStep.set(secret, step);
  59 |   let bits = ''; for (const c of secret) bits += 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'.indexOf(c).toString(2).padStart(5, '0');
  60 |   const key = Buffer.from(bits.match(/.{8}/g)!.map((b) => parseInt(b, 2)));
  61 |   const msg = Buffer.alloc(8); msg.writeBigUInt64BE(BigInt(step)); const h = createHmac('sha1', key).update(msg).digest(); const o = h[h.length - 1] & 15;
  62 |   return String((((h[o] & 0x7f) << 24) | (h[o + 1] << 16) | (h[o + 2] << 8) | h[o + 3]) % 1_000_000).padStart(6, '0');
  63 | }
  64 | /** Signs the platform admin in through the login page, including the code step. */
  65 | export async function adminLoginUi(page: Page) {
  66 |   await page.goto('/admin/login'); await page.getByLabel(/email|البريد/i).fill(process.env.E2E_ADMIN_EMAIL!); await page.getByLabel(/password|كلمة/i).fill(process.env.E2E_ADMIN_PASSWORD!);
  67 |   await page.getByRole('button', { name: /login|دخول/i }).click();
  68 |   const code = page.getByLabel(/verification code|رمز التحقق/i); await code.waitFor();
  69 |   await code.fill(await adminOtp()); await page.getByRole('button', { name: /login|دخول/i }).click();
  70 |   await page.waitForURL((u) => u.pathname.startsWith('/admin') && !u.pathname.startsWith('/admin/login'));
  71 | }
  72 | 
```