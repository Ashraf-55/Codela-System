import { describe, expect, it } from 'vitest';
import { and, eq } from 'drizzle-orm';
import { auditLogs, records } from '@codela/db';
import { PRODUCTS } from '../src/products/registry';
import { withCustomFields } from '../src/products/custom-fields';
import { employeeAgent, setup, tenantClient, type TC } from './_helpers';
import { getOne } from '@codela/db';

// CODELA 2.0 phase 4: a business's own fields, stored in the record JSON, through the existing forms, lists, filters, sorting, exports and rules.
const F = '/api/v1/tenant/custom-fields';
const add = async (t: TC, b: object) => { const r = await t.post(F, b); expect(r.status, JSON.stringify(r.body)).toBe(201); return r.body.data as { id: string; key: string }; };
async function biz(slug: string) { const { db, app } = setup(); const t = await tenantClient(app, slug, 'business'); return { db, app, t }; }
const tier = { entity: 'customer', labelAr: 'الفئة', labelEn: 'Tier', type: 'enum', options: [{ value: 'gold', ar: 'ذهبي', en: 'Gold' }, { value: 'silver', ar: 'فضي', en: 'Silver' }], inList: true };

describe('custom fields', () => {
  it('appear in the form metadata with both labels, are saved in the record JSON, validated by type, and never needed', async () => {
    const { db, t } = await biz('cf1');
    const f = await add(t, tier); const visits = await add(t, { entity: 'customer', labelAr: 'عدد الزيارات', labelEn: 'Visits', type: 'int' });
    expect([f.key, visits.key]).toEqual(['cf_1', 'cf_2']);
    const meta = (await t.agent.get('/api/v1/tenant/p-meta')).body.data.entities.find((e: { key: string }) => e.key === 'customer');
    expect(meta.fields.cf_1).toMatchObject({ type: 'enum', values: ['gold', 'silver'], labelAr: 'الفئة', labelEn: 'Tier', custom: true, inList: true, required: false, valueLabels: { gold: ['ذهبي', 'Gold'] } });
    expect(meta.filterable).toContain('cf_1');
    const c = await t.create('customer', { name: 'Ali', cf_1: 'gold', cf_2: 3 }); expect(c.status).toBe(201);
    expect((await getOne(db.select().from(records).where(eq(records.id, c.body.data.id))))!.data).toMatchObject({ name: 'Ali', cf_1: 'gold', cf_2: 3 });
    expect((await t.create('customer', { name: 'Bad', cf_1: 'platinum' })).status).toBe(400);
    expect((await t.create('customer', { name: 'Bad', cf_2: 'three' })).status).toBe(400);
    expect((await t.create('customer', { name: 'None' })).status).toBe(201); // optional
    expect((await t.patch('customer', c.body.data.id, { cf_1: 'silver' })).body.data.data.cf_1).toBe('silver');
  });
  it('filter, sort and export (CSV + Excel header) like any field', async () => {
    const { t } = await biz('cf2'); await add(t, tier); await add(t, { entity: 'customer', labelAr: 'النقاط', labelEn: 'Points', type: 'int' });
    for (const [n, tr, pts] of [['A', 'gold', 5], ['B', 'silver', 50], ['C', 'gold', 20]] as const) await t.create('customer', { name: n, cf_1: tr, cf_2: pts });
    expect((await t.list('customer', '?cf_1=gold&sort=cf_2&dir=desc')).body.data.map((r: { data: { name: string } }) => r.data.name)).toEqual(['C', 'A']);
    expect((await t.list('customer', '?cf_2_from=10&sort=cf_2&dir=asc')).body.data.map((r: { data: { name: string } }) => r.data.name)).toEqual(['C', 'B']);
    const csv = (await t.agent.get('/api/v1/tenant/p/customer/export.csv')).text; expect(csv.split('\r\n')[0]).toContain('"cf_1","cf_2"'); expect(csv).toContain('"gold","5"');
    const x = await t.agent.get('/api/v1/tenant/p/customer/export.xlsx?lang=en').buffer(true); expect(x.status).toBe(200);
  });
  it('a business without fields keeps the shared definition untouched; another business never sees mine', async () => {
    const { db, app, t } = await biz('cf3'); const other = await tenantClient(app, 'cf3b', 'business'); await add(t, tier);
    expect(await withCustomFields(db, other.tenantId, PRODUCTS.business)).toBe(PRODUCTS.business);
    expect(PRODUCTS.business.entities.find((e) => e.key === 'customer')!.fields.cf_1).toBeUndefined(); // the shared definition is never changed
    expect((await other.agent.get(F)).body.data).toEqual([]);
    const meta = (await other.agent.get('/api/v1/tenant/p-meta')).body.data.entities.find((e: { key: string }) => e.key === 'customer');
    expect(meta.fields.cf_1).toBeUndefined();
    expect((await other.create('customer', { name: 'X', cf_1: 'gold' })).body.data.data.cf_1).toBeUndefined(); // unknown fields are dropped there
  });
  it('hiding keeps the data (and the export), removes it from forms and filters; list values can be renamed or added, never removed', async () => {
    const { db, t } = await biz('cf4'); const f = await add(t, tier); const c = (await t.create('customer', { name: 'Ali', cf_1: 'gold' })).body.data;
    const p = (b: object) => t.agent.patch(`${F}/${f.id}`).set('x-csrf-token', t.csrf).send(b);
    expect((await p({ options: [{ value: 'gold', ar: 'ذهبي', en: 'Gold' }] })).status).toBe(409);
    expect((await p({ options: [{ value: 'gold', ar: 'ذهبي ممتاز', en: 'Gold+' }, { value: 'silver', ar: 'فضي', en: 'Silver' }, { value: 'bronze', ar: 'برونزي', en: 'Bronze' }] })).status).toBe(200);
    expect((await p({ hidden: true })).status).toBe(200);
    const meta = (await t.agent.get('/api/v1/tenant/p-meta')).body.data.entities.find((e: { key: string }) => e.key === 'customer');
    expect(meta.fields.cf_1.hidden).toBe(true); expect(meta.filterable).not.toContain('cf_1');
    expect((await getOne(db.select().from(records).where(eq(records.id, c.id))))!.data).toMatchObject({ cf_1: 'gold' });
    expect((await t.agent.get('/api/v1/tenant/p/customer/export.csv')).text).toContain('"gold"');
    expect((await db.select().from(auditLogs).where(and(eq(auditLogs.tenantId, t.tenantId), eq(auditLogs.entityId, f.id)))).map((x) => x.action)).toEqual(['custom_field.created', 'custom_field.updated', 'custom_field.hidden']);
  });
  it('validation and permissions: tenant.settings only; known entity; list fields need distinct values', async () => {
    const { app, t } = await biz('cf5'); const e = await employeeAgent(app, t, 'cf5');
    expect((await e.agent.post(F).set('x-csrf-token', e.csrf).send(tier)).status).toBe(403);
    expect((await t.post(F, { ...tier, entity: 'appointment' })).status).toBe(400);
    expect((await t.post(F, { ...tier, options: [{ value: 'a', ar: 'أ', en: 'A' }] })).status).toBe(400);
    expect((await t.post(F, { ...tier, options: [{ value: 'a', ar: 'أ', en: 'A' }, { value: 'a', ar: 'ب', en: 'B' }] })).status).toBe(400);
    expect((await t.post(F, { entity: 'customer', labelAr: 'x', labelEn: 'x', type: 'lines' })).status).toBe(400);
  });
  it('automation rules can watch and set a custom field', async () => {
    const { t } = await biz('cf6'); await add(t, tier); await add(t, { entity: 'customer', labelAr: 'النقاط', labelEn: 'Points', type: 'int' });
    const r = await t.post('/api/v1/tenant/automations', { name: 'gold', entity: 'customer', trigger: { on: 'field_matches' }, conditions: [{ field: 'cf_2', op: 'gte', value: 100 }], actions: [{ type: 'set_field', field: 'cf_1', value: 'gold' }] });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    const c = (await t.create('customer', { name: 'Ali', cf_2: 20 })).body.data; expect(c.data.cf_1).toBeUndefined();
    expect((await t.patch('customer', c.id, { cf_2: 150 })).body.data.data.cf_1).toBe('gold'); // numeric comparison on the custom field's own type
  });
});
