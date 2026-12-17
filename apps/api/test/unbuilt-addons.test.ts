import { describe, it, expect, beforeEach } from 'vitest';
import request from 'supertest';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { eq } from 'drizzle-orm';
import { addOns, createDb, seedPlatform, tenantAddOns } from '@codela/db';
import { createApp } from '../src/app';

/** Audit H-1: add-ons whose feature does not exist in the product must not be offered or sold (no code reads their grants). */
const UNBUILT = ['ai_assistant', 'kitchen_display_pro', 'lab_integration'];
const MIGRATION = path.resolve(__dirname, '../../../packages/db/migrations/0031_unbuilt_addons.sql');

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
  it('the migration switches them off in an existing database without touching what a business already has', async () => {
    const t = await signup('u-old', 'medical');
    for (const k of UNBUILT) db.update(addOns).set({ active: true }).where(eq(addOns.key, k)).run(); // a database from before the migration
    db.insert(tenantAddOns).values({ tenantId: t.id, addOnKey: 'ai_assistant', status: 'active', startedAt: new Date().toISOString() }).run();
    db.$client.exec(readFileSync(MIGRATION, 'utf8'));
    for (const k of UNBUILT) expect(db.select({ a: addOns.active }).from(addOns).where(eq(addOns.key, k)).get()!.a).toBe(false);
    expect(db.select({ a: addOns.active }).from(addOns).where(eq(addOns.key, 'extra_employees')).get()!.a).toBe(true);
    expect(db.select().from(tenantAddOns).where(eq(tenantAddOns.tenantId, t.id)).all()).toHaveLength(1); // nothing deleted
  });
});
