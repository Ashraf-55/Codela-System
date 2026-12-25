import { describe, it, expect, beforeEach } from 'vitest';
import request from 'supertest';
import { createDb, seedPlatform, records, parties, partyLinks, partyRoles } from '@codela/db';
import { eq } from 'drizzle-orm';
import { createApp } from '../src/app';
import { backfillParties, normEmail, normPhone, rollbackBackfill } from '../src/parties';
import { runQuery, getOne } from '@codela/db';

let db: ReturnType<typeof createDb>; let app: ReturnType<typeof createApp>;
beforeEach(() => { db = createDb(':memory:'); seedPlatform(db); app = createApp({ db, secureCookies: false, authRateLimitMax: 1000, publicFormRateLimitMax: 1000, rootDomain: 'codela.test' }); });

async function biz(slug: string, product: string) {
  const agent = request.agent(app);
  const r = await agent.post('/api/v1/auth/register-business').send({ businessName: `B ${slug}`, slug, productSlug: product, name: 'Owner', email: `o@${slug}.test`, password: 'Str0ng-Pass!1' });
  expect(r.status).toBe(201); const csrf = r.body.data.csrfToken as string; const base = '/api/v1/tenant';
  return { tenantId: r.body.data.tenant.id as string,
    create: (e: string, b: object, qs = '') => agent.post(`${base}/p/${e}${qs}`).set('x-csrf-token', csrf).send(b),
    patch: (e: string, id: string, b: object) => agent.patch(`${base}/p/${e}/${id}`).set('x-csrf-token', csrf).send(b),
    del: (e: string, id: string) => agent.delete(`${base}/p/${e}/${id}`).set('x-csrf-token', csrf),
    get: (u: string) => agent.get(`${base}${u}`), post: (u: string, b: object = {}) => agent.post(`${base}${u}`).set('x-csrf-token', csrf).send(b) };
}

describe('phone and email normalisation', () => {
  it('treats every way of typing the same Egyptian mobile as one number', () => {
    for (const v of ['01012345678', '+20 101 234 5678', '0020-101-234-5678', '٠١٠١٢٣٤٥٦٧٨', '1012345678']) expect(normPhone(v)).toBe('01012345678');
    expect(normPhone('abc')).toBeNull(); expect(normPhone('')).toBeNull(); expect(normPhone(undefined)).toBeNull();
  });
  it('lowercases emails and ignores non-emails', () => { expect(normEmail(' A@B.COM ')).toBe('a@b.com'); expect(normEmail('nope')).toBeNull(); });
});

describe('one contact, several roles (plan 4.2)', () => {
  it('a record creates a contact; the same phone under another entity reuses it and adds a role', async () => {
    const b = await biz('re1', 'realestate');
    const lead = (await b.create('lead', { name: 'منى سالم', phone: '01012345678' })).body.data;
    const client = (await b.create('client', { name: 'منى سالم', phone: '+20 101 234 5678' })).body.data;
    const list = (await b.get('/parties')).body.data;
    expect(list).toHaveLength(1);
    expect(list[0].roles.sort()).toEqual(['client', 'lead']);
    expect(list[0].links.map((l: { entityType: string }) => l.entityType).sort()).toEqual(['client', 'lead']);
    const of = (await b.get(`/parties/of/client/${client.id}`)).body.data;
    expect(of.roles.sort()).toEqual(['client', 'lead']); expect(lead.id).not.toBe(client.id); // the original records stay separate and untouched
  });
  it('different people stay different contacts', async () => {
    const b = await biz('re2', 'realestate');
    await b.create('client', { name: 'A', phone: '01011111111' }); await b.create('client', { name: 'B', phone: '01022222222' });
    expect((await b.get('/parties')).body.data).toHaveLength(2);
  });
  it('contacts are isolated between tenants', async () => {
    const a = await biz('ten-a', 'realestate'); const c = await biz('ten-b', 'realestate');
    await a.create('client', { name: 'Only A', phone: '01033333333' });
    expect((await c.get('/parties')).body.data).toHaveLength(0);
    expect((await c.get('/parties/match?phone=01033333333')).body.data).toHaveLength(0);
  });
  it('editing the only record keeps the contact in step; deleting it removes the link but not the contact', async () => {
    const b = await biz('re3', 'realestate');
    const c = (await b.create('client', { name: 'Old Name', phone: '01044444444' })).body.data;
    await b.patch('client', c.id, { name: 'New Name' });
    expect((await b.get('/parties?q=New')).body.data).toHaveLength(1);
    await b.del('client', c.id);
    const left = (await b.get('/parties?q=New')).body.data; expect(left).toHaveLength(1); expect(left[0].links).toEqual([]);
  });
});

describe('duplicate detection', () => {
  it('match endpoint finds a person by phone or email', async () => {
    const b = await biz('md1', 'medical');
    await b.create('patient', { name: 'Ahmed Ali', phone: '01112223334', email: 'a@x.com', gender: 'male', birthDate: '1990-05-01' });
    expect((await b.get('/parties/match?phone=%2B201112223334')).body.data[0].name).toBe('Ahmed Ali');
    expect((await b.get('/parties/match?email=A@X.COM')).body.data).toHaveLength(1);
    expect((await b.get('/parties/match?phone=01999999999')).body.data).toHaveLength(0);
  });
  it('the app form (dupCheck) refuses the same person twice in one entity; force confirms; plain API calls are unchanged', async () => {
    const b = await biz('md2', 'medical'); const body = { name: 'Ahmed Ali', phone: '01112223334', gender: 'male', birthDate: '1990-05-01' };
    expect((await b.create('patient', body, '?dupCheck=1')).status).toBe(201);
    const dup = await b.create('patient', { ...body, name: 'Ahmed A.' }, '?dupCheck=1');
    expect(dup.status).toBe(409); expect(dup.body.error.code).toBe('DUPLICATE_CONTACT'); expect(dup.body.error.messageAr).toMatch(/مسجل/);
    expect((await b.create('patient', { ...body, name: 'Ahmed A.' }, '?dupCheck=1&force=1')).status).toBe(201);
    expect((await b.create('patient', { ...body, name: 'Third' })).status).toBe(201);
  });
  it('same phone under a different entity is not a duplicate (it adds a role)', async () => {
    const b = await biz('md3', 'realestate');
    expect((await b.create('lead', { name: 'X', phone: '01055555555' }, '?dupCheck=1')).status).toBe(201);
    expect((await b.create('client', { name: 'X', phone: '01055555555' }, '?dupCheck=1')).status).toBe(201);
  });
  it('lists suggested merges for contacts sharing a phone', async () => {
    const b = await biz('md4', 'medical');
    await b.create('patient', { name: 'P1', phone: '01066666666', gender: 'male', birthDate: '1990-05-01' }, '');
    const ctx = (await db.select().from(parties))[0];
    (await runQuery(db.insert(parties).values({ tenantId: ctx.tenantId, name: 'P1 copy', phone: '0106 666 6666', phoneNorm: '01066666666' })));
    const g = (await b.get('/parties/duplicates')).body.data; expect(g).toHaveLength(1); expect(g[0].kind).toBe('phone'); expect(g[0].parties).toHaveLength(2);
  });
});

describe('merge and undo', () => {
  async function two() {
    const b = await biz('mg1', 'realestate');
    await b.create('lead', { name: 'Lead One', phone: '01077777777' }); await b.create('broker', { name: 'Broker Two', phone: '01088888888' });
    const list = (await b.get('/parties')).body.data as { id: string; name: string }[];
    return { b, from: list.find((p) => p.name === 'Broker Two')!.id, into: list.find((p) => p.name === 'Lead One')!.id };
  }
  it('moves roles and links, hides the source, writes an audit row', async () => {
    const { b, from, into } = await two();
    const m = await b.post('/parties/merge', { fromId: from, intoId: into }); expect(m.status).toBe(201);
    const list = (await b.get('/parties')).body.data; expect(list).toHaveLength(1); expect(list[0].roles.sort()).toEqual(['broker', 'lead']);
    expect((await getOne(db.select().from(parties).where(eq(parties.id, from))))!.mergedInto).toBe(into); // nothing deleted
  });
  it('undo restores both contacts exactly', async () => {
    const { b, from, into } = await two();
    const m = await b.post('/parties/merge', { fromId: from, intoId: into });
    const u = await b.post(`/parties/merges/${m.body.data.mergeId}/undo`); expect(u.status).toBe(200);
    const list = (await b.get('/parties')).body.data as { roles: string[]; name: string }[];
    expect(list).toHaveLength(2); expect(list.find((p) => p.name === 'Lead One')!.roles).toEqual(['lead']); expect(list.find((p) => p.name === 'Broker Two')!.roles).toEqual(['broker']);
    expect((await b.post(`/parties/merges/${m.body.data.mergeId}/undo`)).status).toBe(409);
  });
  it('refuses merging a contact into itself and across tenants', async () => {
    const { b, from } = await two(); const other = await biz('mg2', 'realestate'); await other.create('lead', { name: 'Elsewhere', phone: '01099999999' });
    const foreign = (await getOne(db.select().from(parties).where(eq(parties.name, 'Elsewhere'))))!.id;
    expect((await b.post('/parties/merge', { fromId: from, intoId: from })).status).toBe(400);
    expect((await b.post('/parties/merge', { fromId: from, intoId: foreign })).status).toBe(404);
  });
});

describe('backfill of existing records (no deletion, mapping table, rollback)', () => {
  async function legacy() {
    const b = await biz('bf1', 'realestate');
    // records that exist from before contacts: inserted straight into the table so no hook runs
    const ins = async (entityType: string, data: Record<string, unknown>) => (await getOne(db.insert(records).values({ tenantId: b.tenantId, entityType, data }).returning()));
    const l = (await ins('lead', { name: 'Sara', phone: '01011112222' })); const c = (await ins('client', { name: 'Sara', phone: '+201011112222' })); const o = (await ins('client', { name: 'Omar', phone: '01033334444' }));
    (await ins('client', { phone: '01000000000' })); // no name: skipped
    return { b, l, c, o };
  }
  it('dry run changes nothing', async () => {
    await legacy(); const s = await backfillParties(db, 'dry', { apply: false });
    expect(s.linked).toBe(3); expect((await db.select().from(parties))).toHaveLength(0); expect((await db.select().from(partyLinks))).toHaveLength(0);
  });
  it('apply links every record, merges same phone, leaves records untouched, is idempotent', async () => {
    const { l } = await legacy(); const before = JSON.stringify((await db.select().from(records)));
    const s = await backfillParties(db, 'b1', { apply: true });
    expect(s).toMatchObject({ scanned: 4, linked: 3, createdParties: 2, reused: 1, skipped: 1 });
    expect((await db.select().from(partyLinks))).toHaveLength(3); expect((await db.select().from(partyRoles))).toHaveLength(3);
    expect(JSON.stringify((await db.select().from(records)))).toBe(before);
    const again = await backfillParties(db, 'b2', { apply: true }); expect(again.linked).toBe(0);
    expect((await getOne(db.select().from(partyLinks).where(eq(partyLinks.recordId, l.id))))!.entityType).toBe('lead');
  });
  it('rollback removes exactly what that batch created', async () => {
    await legacy(); await backfillParties(db, 'b1', { apply: true });
    const r = await rollbackBackfill(db, 'b1'); expect(r).toEqual({ links: 3, roles: 3, parties: 2 });
    expect((await db.select().from(parties))).toHaveLength(0); expect((await db.select().from(records)).length).toBe(4);
  });
});

describe('one reusable address (plan 4.2)', () => {
  const addr = { governorate: 'القاهرة', city: 'مدينة نصر', area: 'الحي الثامن', street: 'شارع مصطفى النحاس', landmark: 'مول سيتي ستارز', lat: 30.0731, lng: 31.3452 };
  it('lists the 27 governorates in Arabic and English', async () => {
    const b = await biz('ad1', 'realestate'); const g = (await b.get('/geo/governorates')).body.data; expect(g).toHaveLength(27); expect(g[0]).toEqual({ ar: 'القاهرة', en: 'Cairo' });
  });
  it('saves once and reuses: the same address posted twice is one row', async () => {
    const b = await biz('ad2', 'realestate');
    const a = await b.post('/addresses', addr); expect(a.status).toBe(201); expect(a.body.data.text).toContain('شارع مصطفى النحاس');
    const again = await b.post('/addresses', addr); expect(again.status).toBe(200); expect(again.body.data.id).toBe(a.body.data.id);
    expect((await b.get('/addresses')).body.data).toHaveLength(1);
  });
  it('suggests cities and areas the business already used, per governorate', async () => {
    const b = await biz('ad3', 'realestate'); await b.post('/addresses', addr); await b.post('/addresses', { governorate: 'الجيزة', city: 'الشيخ زايد', area: 'الحي المتميز' });
    const o = (await b.get(`/addresses/options?governorate=${encodeURIComponent('القاهرة')}`)).body.data;
    expect(o.cities).toEqual(['مدينة نصر']); expect(o.areas).toEqual(['الحي الثامن']);
  });
  it('rejects an empty address and a half map point; is isolated between tenants', async () => {
    const b = await biz('ad4', 'realestate'); const o = await biz('ad5', 'realestate');
    expect((await b.post('/addresses', {})).status).toBe(400); expect((await b.post('/addresses', { city: 'x', lat: 30 })).status).toBe(400);
    await b.post('/addresses', addr); expect((await o.get('/addresses')).body.data).toHaveLength(0);
  });
});
