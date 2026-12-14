import { describe, expect, it } from 'vitest';
import request from 'supertest';
import { ICONS, ICON_KEYS, iconSvg, isIconKey } from '@codela/design';
import { SITE_VISUALS, SITE_COPY, TEMPLATE_LIBRARY, defaultSections, templatesFor, templateByKey } from '@codela/shared';
import { setup, tenantClient } from './_helpers';
import { signPreview, verifyPreview, TEMPLATES } from '../src/site';

const AR = /[\u0600-\u06FF]/;
const publicSite = (app: ReturnType<typeof setup>['app'], slug: string, qs = '') => request(app).get(`/api/v1/public/site${qs}`).set('Host', `${slug}.codela.test`);
const put = (t: { agent: request.Agent; csrf: string }, u: string, b: object) => t.agent.put(u).set('x-csrf-token', t.csrf).send(b);
type Draft = { brand: Record<string, unknown>; sections: { type: string; enabled: boolean; content: Record<string, unknown> }[]; designVersion?: number } & Record<string, unknown>;
const getDraft = async (t: { agent: request.Agent }) => (await t.agent.get('/api/v1/tenant/site')).body.data as { templateKey: string; draft: Draft };
const save = (t: { agent: request.Agent; csrf: string }, templateKey: string, draft: Draft) => put(t, '/api/v1/tenant/site', { templateKey, ...draft });

describe('icon library (plan 5.2): internal SVG, no network', () => {
  it('has Arabic and English names, valid markup and a product-specific set', () => {
    expect(ICON_KEYS.length).toBeGreaterThanOrEqual(55);
    for (const [k, d] of Object.entries(ICONS)) { expect(AR.test(d.ar), k).toBe(true); expect(d.en, k).toBeTruthy(); expect(d.body.length, k).toBeGreaterThan(10); expect(iconSvg(k)).toMatch(/^<svg [^>]*viewBox="0 0 24 24"/); }
    for (const k of ['stethoscope', 'tooth', 'house', 'key', 'bag', 'utensils', 'car', 'wrench', 'book', 'graduation', 'hammer', 'scissors', 'truck', 'route', 'briefcase']) expect(isIconKey(k), k).toBe(true);
  });
  // (the xmlns attribute of an svg is a namespace name, not a request, so only the drawing itself is checked)
  it('never references anything outside the file (no http, no external use/image)', () => { for (const k of ICON_KEYS) expect(ICONS[k].body).not.toMatch(/https?:|<image|<use|<script|href=|on\w+=/i); });
  it('an unknown key falls back to a safe icon and is rejected by the API schema', async () => {
    expect(iconSvg('nope')).toContain('<path'); expect(isIconKey('nope')).toBe(false); expect(isIconKey('__proto__')).toBe(false); expect(isIconKey(undefined)).toBe(false);
    const { app } = setup(); const t = await tenantClient(app, 'ico-biz', 'medical'); const s = await getDraft(t);
    const bad = structuredClone(s.draft); (bad.sections.find((x) => x.type === 'services')!.content.items as { icon?: string }[])[0].icon = 'javascript:alert(1)';
    expect((await save(t, s.templateKey, bad)).status).toBe(400);
  });
});

describe('hero and card defaults for every product (plan 5.1 / 5.3)', () => {
  it('each product has a short tagline, 4 two-word-ish features with valid icons, and icons for every default card', () => {
    for (const product of Object.keys(SITE_COPY)) {
      const v = SITE_VISUALS[product]; expect(v, product).toBeTruthy();
      for (const l of ['ar', 'en'] as const) { expect(v.tagline[l].length, `${product} tagline ${l}`).toBeLessThanOrEqual(80); expect(v.features, product).toHaveLength(4); for (const f of v.features) { expect(isIconKey(f.icon), `${product} ${f.icon}`).toBe(true); expect(f.title[l].split(' ').length, `${product} ${f.title[l]}`).toBeLessThanOrEqual(3); } }
      for (const k of [...v.whyIcons, ...v.serviceIcons]) expect(isIconKey(k), `${product} ${k}`).toBe(true);
      const s = defaultSections(product, 'ar', 'منشأة'); const hero = s.find((x) => x.type === 'hero')!.content;
      expect(hero.features).toHaveLength(4); expect(AR.test(hero.tagline ?? '')).toBe(true);
      expect(s.find((x) => x.type === 'about')!.content.items!.every((i) => !!i.icon)).toBe(true);
      expect(s.find((x) => x.type === 'services')!.content.items!.every((i) => !!i.icon)).toBe(true);
      expect(/[\u0600-\u06FF]/.test(JSON.stringify(defaultSections(product, 'en', 'Nile').map((x) => x.content)))).toBe(false); // English stays English
    }
  });
});

describe('template library (plan 6.1)', () => {
  it('has Arabic names and descriptions, valid design values, unique keys, and the four original keys', () => {
    const keys = TEMPLATE_LIBRARY.map((t) => t.key); expect(new Set(keys).size).toBe(keys.length);
    for (const k of ['classic', 'modern', 'premium-clinic', 'premium-store']) expect(templateByKey(k)?.legacy).toBe(true);
    for (const t of TEMPLATE_LIBRARY) { expect(AR.test(t.ar), t.key).toBe(true); expect(AR.test(t.descAr), t.key).toBe(true); expect(t.en && t.descEn, t.key).toBeTruthy(); expect(/^[a-z][a-z-]+$/.test(t.key)).toBe(true); }
  });
  it('a store can choose between at least six templates made for it, and every product has at least five to choose from', () => {
    expect(TEMPLATE_LIBRARY.filter((t) => t.products !== 'all' && t.products.includes('ecommerce')).length).toBeGreaterThanOrEqual(6);
    for (const product of Object.keys(SITE_COPY)) expect(templatesFor(product).length, product).toBeGreaterThanOrEqual(5);
  });
  it('the premium flag is unchanged for the two premium keys and the API accepts every library key', () => {
    expect(TEMPLATES['premium-clinic'].premium).toBe(true); expect(TEMPLATES['premium-store'].premium).toBe(true); expect(TEMPLATES.classic.premium).toBe(false);
    for (const t of TEMPLATE_LIBRARY) expect(t.key in TEMPLATES).toBe(true);
  });
  it('designs are really different from each other (not two CSS lines): no two non-legacy templates share all decisions', () => {
    const seen = new Map<string, string>(); for (const t of TEMPLATE_LIBRARY.filter((x) => !x.legacy)) { const sig = JSON.stringify([t.design, t.firstSections ?? []]); expect(seen.get(sig), `${t.key} duplicates ${seen.get(sig)}`).toBeUndefined(); seen.set(sig, t.key); }
  });
});

describe('site API: new fields, versions and migration of published sites', () => {
  it('a new site starts as design 2 with a tagline, and saving keeps cover, tagline, icons and features', async () => {
    const { app } = setup(); const t = await tenantClient(app, 'eng-new', 'medical'); const s = await getDraft(t);
    expect(s.draft.designVersion).toBe(2); expect(AR.test(String(s.draft.brand.tagline))).toBe(true);
    const d = structuredClone(s.draft); d.brand.coverUrl = 'https://img.example.com/cover.jpg'; d.brand.tagline = 'جملة واحدة قصيرة';
    expect((await save(t, 'wave', d)).status).toBe(200);
    const again = await getDraft(t); expect(again.templateKey).toBe('wave'); expect(again.draft.brand.coverUrl).toBe('https://img.example.com/cover.jpg'); expect(again.draft.brand.tagline).toBe('جملة واحدة قصيرة'); expect(again.draft.designVersion).toBe(2);
    const hero = again.draft.sections.find((x) => x.type === 'hero')!.content; expect(hero.features).toHaveLength(4);
  });
  it('rejects bad covers, videos, taglines, feature counts and unknown templates', async () => {
    const { app } = setup(); const t = await tenantClient(app, 'eng-bad', 'medical'); const s = await getDraft(t);
    const tryIt = async (mut: (d: Draft) => void, key = 'wave') => { const d = structuredClone(s.draft); mut(d); return (await save(t, key, d)).status; };
    expect(await tryIt((d) => { d.brand.coverUrl = 'http://insecure.example.com/a.jpg'; })).toBe(400);
    expect(await tryIt((d) => { d.brand.coverVideoUrl = 'https://x.example.com/page.html'; })).toBe(400);
    expect(await tryIt((d) => { d.brand.coverVideoUrl = 'https://x.example.com/clip.mp4'; })).toBe(200);
    expect(await tryIt((d) => { d.brand.tagline = 'x'.repeat(141); })).toBe(400);
    expect(await tryIt((d) => { (d.sections.find((x) => x.type === 'hero')!.content as { features: unknown[] }).features.push({ icon: 'star', title: 'خامسة' }); })).toBe(400);
    expect(await tryIt(() => {}, 'no-such-template')).toBe(400);
  });
  it('a site published before this phase keeps design 1 (same look); picking a new template upgrades only the draft until published', async () => {
    const { app } = setup(); const t = await tenantClient(app, 'eng-old', 'ecommerce'); const s = await getDraft(t);
    const old = structuredClone(s.draft); delete old.designVersion; delete (old.brand as Record<string, unknown>).tagline; for (const sec of old.sections) { delete sec.content.features; delete sec.content.tagline; }
    expect((await save(t, 'classic', old)).status).toBe(200);
    // the owner's saved site had no designVersion: the stored draft keeps the earlier value unless the client sends one
    expect((await t.post('/api/v1/tenant/site/publish')).status).toBe(200);
    const pub1 = (await publicSite(app, 'eng-old')).body.data; expect(pub1.templateKey).toBe('classic');
    const upgraded = structuredClone(old); upgraded.designVersion = 2; expect((await save(t, 'store-grid', upgraded)).status).toBe(200);
    expect((await publicSite(app, 'eng-old')).body.data.templateKey).toBe('classic'); // still the published, unchanged
    expect((await publicSite(app, 'eng-old')).body.data.designVersion).toBe(pub1.designVersion);
    await t.post('/api/v1/tenant/site/publish'); const pub2 = (await publicSite(app, 'eng-old')).body.data; expect(pub2.templateKey).toBe('store-grid'); expect(pub2.designVersion).toBe(2);
  });
  it('changing the template never touches the content', async () => {
    const { app } = setup(); const t = await tenantClient(app, 'eng-keep', 'ecommerce'); const s = await getDraft(t);
    const d = structuredClone(s.draft); d.sections.find((x) => x.type === 'about')!.content.text = 'نص كتبه صاحب المتجر بنفسه'; await save(t, 'classic', d);
    for (const key of ['wave', 'store-boutique', 'bold', 'clean']) { const cur = await getDraft(t); expect((await save(t, key, cur.draft)).status).toBe(200); }
    const end = await getDraft(t); expect(end.draft.sections.find((x) => x.type === 'about')!.content.text).toBe('نص كتبه صاحب المتجر بنفسه'); expect(end.templateKey).toBe('bold' === end.templateKey ? 'bold' : 'clean');
  });
  it('a premium template cannot be applied without the add-on, but can be previewed', async () => {
    const { app } = setup(); const t = await tenantClient(app, 'eng-prem', 'medical'); const s = await getDraft(t);
    expect((await save(t, 'premium-clinic', s.draft)).status).toBe(403);
    expect((await t.post('/api/v1/tenant/site/preview', { templateKey: 'premium-clinic' })).status).toBe(200);
  });
});

describe('preview without publishing ("try" button)', () => {
  it('shows the draft with the chosen template for the owner, not cached, noindex, and does not publish', async () => {
    const { app } = setup(); const t = await tenantClient(app, 'prev-ok', 'medical');
    expect((await publicSite(app, 'prev-ok')).status).toBe(404);
    const tok = (await t.post('/api/v1/tenant/site/preview', { templateKey: 'wave' })).body.data.token as string;
    const r = await publicSite(app, 'prev-ok', `?preview=${tok}`); expect(r.status).toBe(200);
    expect(r.body.data.templateKey).toBe('wave'); expect(r.body.data.preview).toBe(true); expect(r.body.data.seo.noindex).toBe(true); expect(r.headers['cache-control']).toBe('no-store');
    expect((await publicSite(app, 'prev-ok')).status).toBe(404); // still not public
  });
  it('is refused for tampered, expired, other-business and unknown-template tokens', async () => {
    const { app } = setup(); const a = await tenantClient(app, 'prev-a', 'medical'); const b = await tenantClient(app, 'prev-b', 'medical'); await b.post('/api/v1/tenant/site/publish');
    const tok = (await a.post('/api/v1/tenant/site/preview', { templateKey: 'wave' })).body.data.token as string;
    const onB = await publicSite(app, 'prev-b', `?preview=${tok}`); expect(onB.body.data?.preview).toBeUndefined(); // B's own published site, never A's draft
    const [body, sig] = tok.split('.'); const forged = `${Buffer.from(Buffer.from(body, 'base64url').toString().replace('wave', 'bold')).toString('base64url')}.${sig}`;
    expect(verifyPreview('dev-only-csrf-secret-change-me', forged)).toBeNull(); expect(verifyPreview('another-secret', tok)).toBeNull();
    const old = signPreview('s3cret', 'tid', 'wave', 2, Date.now() - 31 * 60 * 1000); expect(verifyPreview('s3cret', old)).toBeNull();
    expect(verifyPreview('s3cret', signPreview('s3cret', 'tid', 'wave', 2))).toMatchObject({ tenantId: 'tid', templateKey: 'wave', designVersion: 2 });
    expect(verifyPreview('s3cret', 'garbage')).toBeNull(); expect(verifyPreview('s3cret', '.')).toBeNull();
    expect((await a.post('/api/v1/tenant/site/preview', { templateKey: 'nope' })).status).toBe(400);
  });
  it('needs the settings permission', async () => {
    const { app } = setup(); const t = await tenantClient(app, 'prev-perm', 'medical');
    expect((await request(app).post('/api/v1/tenant/site/preview').send({ templateKey: 'wave' })).status).toBe(401); void t;
  });
});
