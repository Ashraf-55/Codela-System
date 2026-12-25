import { describe, it, expect, beforeEach } from 'vitest';
import request from 'supertest';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { eq } from 'drizzle-orm';
import { addOns, createDb, seedPlatform, tenantAddOns } from '@codela/db';
import { createApp } from '../src/app';
import { runQuery, getOne } from '@codela/db';

/** Audit H-1: add-ons whose feature does not exist in the product must not be offered or sold (no code reads their grants). */
const UNBUILT = ['ai_assistant', 'kitchen_display_pro', 'lab_integration'];
const MIGRATION = path.resolve(__dirname, '../../../packages/db/migrations/0031_unbuilt_addons.sql');
const PAUSE_REPORTS = path.resolve(__dirname, '../../../packages/db/migrations/0032_pause_advanced_reports.sql');

let db: ReturnType<typeof createDb>; let app: ReturnType<typeof createApp>;
beforeEach(() => { db = createDb(':memory:'); seedPlatform(db); app = createApp({ db, secureCookies: false, authRateLimitMax: 1000, sandboxBilling: true }); });

async function signup(slug: string, productSlug: string) {
  const agent = request.agent(app);
  const r = await agent.post('/api/v1/auth/register-business').send({ businessName: `Biz ${slug}`, slug, productSlug, name: 'Owner', email: `o@${slug}.test`, password: 'Str0ng-Pass!1' });
  expect(r.status).toBe(201);
  return { agent, csrf: r.body.data.csrfToken as string, id: r.body.data.tenant.id as string };
}

describe('add-ons that are not built yet (audit H-1)', () => {
  it('are not offered to any product, in the add-on list or the manual-payment instructions', async () => {
    for (const p of ['medical', 'restaurant', 'business']) {
      const t = await signup(`u-${p}`, p);
      const list = (await t.agent.get('/api/v1/tenant/addons')).body.data.map((a: { key: string }) => a.key) as string[];
      const pay = ((await t.agent.get('/api/v1/tenant/subscription/manual-payment/instructions')).body.data.addOns as { key: string }[]).map((a) => a.key);
      for (const k of UNBUILT) { expect(list).not.toContain(k); expect(pay).not.toContain(k); }
      expect(list).toContain('extra_employees'); // the built ones are still offered
    }
  });
  it('cannot be activated or paid for', async () => {
    const t = await signup('u-buy', 'medical');
    expect((await t.agent.post('/api/v1/tenant/addons/ai_assistant/activate').set('x-csrf-token', t.csrf)).status).toBe(404);
    expect((await t.agent.post('/api/v1/tenant/addons/lab_integration/activate').set('x-csrf-token', t.csrf)).status).toBe(404);
  });
  it.skipIf(!!process.env.TEST_PG_URL)('the migration switches them off in an existing database without touching what a business already has', async () => {
    const t = await signup('u-old', 'medical');
    for (const k of UNBUILT) (await runQuery(db.update(addOns).set({ active: true }).where(eq(addOns.key, k)))); // a database from before the migration
    (await runQuery(db.insert(tenantAddOns).values({ tenantId: t.id, addOnKey: 'ai_assistant', status: 'active', startedAt: new Date().toISOString() })));
    db.$client.exec(readFileSync(MIGRATION, 'utf8'));
    for (const k of UNBUILT) expect((await getOne(db.select({ a: addOns.active }).from(addOns).where(eq(addOns.key, k))))!.a).toBe(false);
    expect((await getOne(db.select({ a: addOns.active }).from(addOns).where(eq(addOns.key, 'extra_employees'))))!.a).toBe(true);
    expect((await db.select().from(tenantAddOns).where(eq(tenantAddOns.tenantId, t.id)))).toHaveLength(1); // nothing deleted
  });
  it('a business that already holds one still sees it, marked as no longer sold, and can cancel it but not buy it again', async () => {
    const t = await signup('u-holder', 'restaurant'); const ends = new Date(Date.now() + 20 * 86_400_000).toISOString();
    (await runQuery(db.insert(tenantAddOns).values({ tenantId: t.id, addOnKey: 'kitchen_display_pro', status: 'active', startedAt: new Date().toISOString(), expiresAt: ends })));
    const mine = ((await t.agent.get('/api/v1/tenant/addons')).body.data as { key: string; status: string; onSale: boolean; expiresAt: string }[]).find((a) => a.key === 'kitchen_display_pro');
    expect(mine).toMatchObject({ status: 'active', onSale: false, expiresAt: ends });
    expect(((await t.agent.get('/api/v1/tenant/addons')).body.data as { key: string; onSale: boolean }[]).find((a) => a.key === 'extra_employees')!.onSale).toBe(true);
    expect((await t.agent.post('/api/v1/tenant/addons/kitchen_display_pro/activate').set('x-csrf-token', t.csrf)).status).toBe(404);
    expect((await t.agent.post('/api/v1/tenant/addons/kitchen_display_pro/cancel').set('x-csrf-token', t.csrf)).status).toBe(200);
    expect((await db.select().from(tenantAddOns).where(eq(tenantAddOns.tenantId, t.id)))).toHaveLength(1); // the record stays
  });
});

/** Audit H-2: the advanced-reports add-on is paused until it is decided which reports it includes; whoever has it keeps it. */
describe('advanced reports add-on, paused (audit H-2)', () => {
  it.skipIf(!!process.env.TEST_PG_URL)('is not offered or sold, and the migration keeps what a business already has', async () => {
    const t = await signup('u-rep', 'business');
    expect(((await t.agent.get('/api/v1/tenant/addons')).body.data as { key: string }[]).map((a) => a.key)).not.toContain('advanced_reports');
    expect((await t.agent.post('/api/v1/tenant/addons/advanced_reports/activate').set('x-csrf-token', t.csrf)).status).toBe(404);
    (await runQuery(db.update(addOns).set({ active: true }).where(eq(addOns.key, 'advanced_reports')))); // a database from before the migration
    (await runQuery(db.insert(tenantAddOns).values({ tenantId: t.id, addOnKey: 'advanced_reports', status: 'active', startedAt: new Date().toISOString() })));
    db.$client.exec(readFileSync(PAUSE_REPORTS, 'utf8'));
    expect((await getOne(db.select({ a: addOns.active }).from(addOns).where(eq(addOns.key, 'advanced_reports'))))!.a).toBe(false);
    const sub = (await t.agent.get('/api/v1/tenant/subscription')).body.data;
    expect(sub.limits.advancedReports).toBe(true); // the holder keeps what they paid for
    expect(((await t.agent.get('/api/v1/tenant/addons')).body.data as { key: string; onSale: boolean }[]).find((a) => a.key === 'advanced_reports')!.onSale).toBe(false);
  });
});
