import { describe, it, expect, beforeEach } from 'vitest';
import request from 'supertest';
import { randomUUID } from 'node:crypto';
import { createDb, records, seedPlatform } from '@codela/db';
import { createApp } from '../src/app';
import { runQuery } from '@codela/db';

/** Audit H-2: a plan's branch limit (Starter 1, Professional 3, Business 20, +2 per "extra branches" add-on) holds for NEW branches; branches a business already has are kept. */
let db: ReturnType<typeof createDb>; let app: ReturnType<typeof createApp>;
beforeEach(() => { db = createDb(':memory:'); seedPlatform(db); app = createApp({ db, secureCookies: false, authRateLimitMax: 1000, sandboxBilling: true }); });

async function clinic(slug: string) {
  const agent = request.agent(app);
  const r = await agent.post('/api/v1/auth/register-business').send({ businessName: `Clinic ${slug}`, slug, productSlug: 'medical', name: 'Owner', email: `o@${slug}.test`, password: 'Str0ng-Pass!1' });
  expect(r.status).toBe(201);
  const csrf = r.body.data.csrfToken as string; const tenantId = r.body.data.tenant.id as string;
  const branch = (n: number) => agent.post('/api/v1/tenant/p/branch').set('x-csrf-token', csrf).send({ name: `فرع ${n}`, address: `شارع ${n}`, phone: `022555000${n}` });
  return { agent, csrf, tenantId, branch };
}

describe('branch limit (audit H-2)', () => {
  it('Starter allows one branch; the second is refused with a clear message, and usage shows the real count', async () => {
    const c = await clinic('branch-one');
    expect((await c.branch(1)).status).toBe(201);
    const over = await c.branch(2);
    expect(over.status).toBe(403); expect(over.body.error.code).toBe('PLAN_LIMIT_EXCEEDED');
    expect(over.body.error.message).toContain('branches'); expect(over.body.error.messageAr).toContain('الفروع');
    const s = (await c.agent.get('/api/v1/tenant/subscription')).body.data;
    expect(s.limits.maxBranches).toBe(1); expect(s.usage.maxBranches).toBe(1);
  });
  it('the "extra branches" add-on raises the limit by two', async () => {
    const c = await clinic('branch-two');
    expect((await c.branch(1)).status).toBe(201);
    expect((await c.agent.post('/api/v1/tenant/addons/extra_branches/activate').set('x-csrf-token', c.csrf)).status).toBe(200);
    expect((await c.branch(2)).status).toBe(201); expect((await c.branch(3)).status).toBe(201);
    expect((await c.branch(4)).status).toBe(403);
  });
  it('a business already above its limit keeps every branch and can still edit them; only a new one is refused', async () => {
    const c = await clinic('branch-three'); const now = new Date().toISOString();
    for (const n of [1, 2, 3]) (await runQuery(db.insert(records).values({ id: randomUUID(), tenantId: c.tenantId, entityType: 'branch', data: { name: `قديم ${n}`, address: 'x', phone: '0225550000' }, createdAt: now, updatedAt: now }))); // data from before the limit was enforced
    expect((await c.branch(9)).status).toBe(403);
    const list = (await c.agent.get('/api/v1/tenant/p/branch')).body; expect(list.meta.total).toBe(3);
    expect((await c.agent.patch(`/api/v1/tenant/p/branch/${list.data[0].id}`).set('x-csrf-token', c.csrf).send({ phone: '0225559999' })).status).toBe(200);
  });
});
