import { describe, expect, it } from 'vitest';
import { and, eq } from 'drizzle-orm';
import { auditLogs, records } from '@codela/db';
import { PRODUCTS } from '../src/products/registry';
import type { FieldDef } from '../src/products/framework';
import { employeeAgent, setup, tenantClient, type TC } from './_helpers';
import { runQuery } from '@codela/db';
import { withTransaction } from '@codela/db';

// CODELA 2.0 phase 4: reports a business builds itself are report definitions run by the same engine as the built-in ones.
const R = '/api/v1/tenant/custom-reports';
type Db = ReturnType<typeof setup>['db'];
const build = async (t: TC, b: object) => { const r = await t.agent.post(R).set('x-csrf-token', t.csrf).send(b); expect(r.status, JSON.stringify(r.body)).toBe(201); return r.body.data as { id: string; key: string }; };

/** A value of the field's type, drawn from a few so groups repeat (and filter values match about half the rows). */
function sample(f: FieldDef, i: number, want?: unknown): unknown {
  if (want !== undefined && i % 2 === 0) return Array.isArray(want) ? want[i % want.length] : want;
  switch (f.type) {
    case 'enum': return f.values![i % f.values!.length];
    case 'int': case 'money': return (i * 37) % 500;
    case 'bool': return i % 3 === 0;
    case 'date': return `2026-0${1 + (i % 3)}-1${i % 5}`;
    case 'ref': return `ref-${i % 4}`;
    default: return `v${i % 4}`;
  }
}
/** Rows straight into the records table (no hooks), covering every field any built-in report groups, adds or filters on. */
async function fill(db: Db, tenantId: string, slug: string) {
  const p = PRODUCTS[slug];
  for (const rep of p.reports) {
    const def = p.entities.find((e) => e.key === rep.entity)!;
    await withTransaction(db, async () => { for (let i = 0; i < 24; i++) {
      const data: Record<string, unknown> = {};
      if (i % 7 !== 6) data[rep.groupBy] = sample(def.fields[rep.groupBy], i); // some rows without the group: "unspecified"
      if (rep.field) data[rep.field] = sample(def.fields[rep.field], i);
      for (const [k, v] of Object.entries(rep.where ?? {})) data[k] = sample(def.fields[k], i, v);
      (await runQuery(db.insert(records).values({ tenantId, entityType: rep.entity, data })));
    } });
  }
}

describe('report builder', () => {
  it('equivalence: in all 10 products, every built-in report rebuilt with the builder gives exactly the same figures', async () => {
    const { db, app } = setup(); let compared = 0;
    for (const slug of Object.keys(PRODUCTS)) {
      const t = await tenantClient(app, `rb${slug.slice(0, 5)}`, slug); await fill(db, t.tenantId, slug);
      for (const rep of PRODUCTS[slug].reports) {
        const mine = await build(t, { name: `copy ${rep.key}`, def: { entity: rep.entity, groupBy: rep.groupBy, agg: rep.agg, ...(rep.field ? { field: rep.field } : {}), ...(rep.where ? { where: rep.where } : {}) } });
        const builtIn = await t.agent.get(`/api/v1/tenant/reports/${rep.key}`); const rebuilt = await t.agent.get(`/api/v1/tenant/reports/${mine.key}`);
        expect(builtIn.status, `${slug}.${rep.key}`).toBe(200); expect(rebuilt.status, `${slug}.${rep.key}`).toBe(200);
        expect(rebuilt.body.data, `${slug}.${rep.key}`).toEqual(builtIn.body.data);
        expect(builtIn.body.data.length, `${slug}.${rep.key} has data`).toBeGreaterThan(0);
        compared++;
      }
    }
    expect(compared).toBe(Object.values(PRODUCTS).reduce((n, p) => n + p.reports.length, 0)); expect(compared).toBeGreaterThan(20);
  }, 120_000);
  it('a built report shows on the dashboard / reports list with the built-in ones (pinned flag for the dashboard); edits give new figures at once', async () => {
    const { app } = setup(); const t = await tenantClient(app, 'rb2', 'business');
    for (const [n, st] of [['A', 'todo'], ['B', 'done'], ['C', 'done']]) await t.create('task', { title: n, status: st });
    const r = await build(t, { name: 'Tasks by status', pinned: true, def: { entity: 'task', groupBy: 'status', agg: 'count' } });
    const dash = (await t.agent.get('/api/v1/tenant/dashboard')).body.data.reports;
    const mine = dash.find((x: { key: string }) => x.key === r.key); expect(mine).toMatchObject({ labelAr: 'Tasks by status', custom: { id: r.id, pinned: true }, valueLabels: expect.any(Object) });
    expect(dash.filter((x: { custom?: unknown }) => !x.custom).length).toBe(PRODUCTS.business.reports.length); // the built-in ones are unchanged
    expect((await t.report(r.key)).sort((a, b) => a.key.localeCompare(b.key))).toEqual([{ key: 'done', value: 2 }, { key: 'todo', value: 1 }]);
    const edited = await t.agent.put(`${R}/${r.id}`).set('x-csrf-token', t.csrf).send({ name: 'Done tasks', pinned: true, def: { entity: 'task', groupBy: 'status', agg: 'count', where: { status: 'done' } } });
    expect(edited.status).toBe(200); expect(edited.body.data.key).not.toBe(r.key);
    expect(await t.report(edited.body.data.key)).toEqual([{ key: 'done', value: 2 }]);
    expect((await t.agent.patch(`${R}/${r.id}/pin`).set('x-csrf-token', t.csrf).send({ pinned: false })).body.data.pinned).toBe(false);
    expect((await t.agent.delete(`${R}/${r.id}`).set('x-csrf-token', t.csrf).send({})).status).toBe(200);
    expect((await t.agent.get(`/api/v1/tenant/reports/${r.key}`)).status).toBe(404);
  });
  it('can group by and add up a custom field', async () => {
    const { app } = setup(); const t = await tenantClient(app, 'rb3', 'business');
    await t.post('/api/v1/tenant/custom-fields', { entity: 'customer', labelAr: 'المدينة', labelEn: 'City', type: 'string' });
    await t.post('/api/v1/tenant/custom-fields', { entity: 'customer', labelAr: 'النقاط', labelEn: 'Points', type: 'int' });
    for (const [n, c, p] of [['A', 'Cairo', 5], ['B', 'Giza', 7], ['C', 'Cairo', 10]] as const) await t.create('customer', { name: n, cf_1: c, cf_2: p });
    const r = await build(t, { name: 'Points by city', def: { entity: 'customer', groupBy: 'cf_1', agg: 'sum', field: 'cf_2' } });
    expect(await t.report(r.key)).toEqual([{ key: 'Cairo', value: 15 }, { key: 'Giza', value: 7 }]);
  });
  it('the same permission rules as the built-in reports; only tenant.settings builds; definitions are checked; audited; private to the business', async () => {
    const { db, app } = setup(); const t = await tenantClient(app, 'rb4', 'business'); const other = await tenantClient(app, 'rb4b', 'business');
    const bad = (def: object) => t.agent.post(R).set('x-csrf-token', t.csrf).send({ name: 'x', def });
    expect((await bad({ entity: 'appointment', groupBy: 'status', agg: 'count' })).status).toBe(400);
    expect((await bad({ entity: 'task', groupBy: 'nope', agg: 'count' })).status).toBe(400);
    expect((await bad({ entity: 'task', groupBy: 'status', agg: 'sum', field: 'title' })).status).toBe(400); // not a number
    expect((await bad({ entity: 'task', groupBy: 'status', agg: 'count', where: { status: 'flying' } })).status).toBe(400);
    const r = await build(t, { name: 'Invoices', def: { entity: 'invoice', groupBy: 'status', agg: 'count' } });
    const e = await employeeAgent(app, t, 'rb4');
    expect((await e.agent.post(R).set('x-csrf-token', e.csrf).send({ name: 'x', def: { entity: 'task', groupBy: 'status', agg: 'count' } })).status).toBe(403);
    const builtInSame = PRODUCTS.business.reports.find((x) => x.entity === 'invoice');
    if (builtInSame) expect((await e.agent.get(`/api/v1/tenant/reports/${r.key}`)).status).toBe((await e.agent.get(`/api/v1/tenant/reports/${builtInSame.key}`)).status); // same answer as the built-in report on that table
    expect((await other.agent.get(`/api/v1/tenant/reports/${r.key}`)).status).toBe(404);
    expect((await other.agent.get(R)).body.data).toEqual([]);
    expect((await db.select().from(auditLogs).where(and(eq(auditLogs.tenantId, t.tenantId), eq(auditLogs.entity, 'customReport')))).map((x) => x.action)).toEqual(['custom_report.created']);
  });
});
