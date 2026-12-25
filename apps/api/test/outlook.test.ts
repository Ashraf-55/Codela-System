import { describe, expect, it } from 'vitest';
import { createDb, seedPlatform, plans } from '@codela/db';
import { createApp } from '../src/app';
import { nextValue, sourcesOf, unusual } from '../src/products/outlook';
import { FakeProvider } from '../src/ai/provider';
import { PRODUCTS } from '../src/products/registry';
import { tenantClient } from './_helpers';
import { runQuery } from '@codela/db';

const mk = () => { const db = createDb(':memory:'); seedPlatform(db); return { db, app: createApp({ db, aiProvider: new FakeProvider([{ text: 'x' }]), secureCookies: false, authRateLimitMax: 1000, publicFormRateLimitMax: 1000, globalRateLimitMax: 1_000_000, rootDomain: 'codela.test' }) }; };

describe('outlook', () => {
  it('forecasts a trend and flags only a real jump', () => {
    expect(nextValue([100, 200, 300])).toBe(400); expect(nextValue([300, 200, 0])).toBe(0);
    expect(unusual([100, 100, 100, 110])).toBeNull(); expect(unusual([100, 100, 300])).toBeNull();
    expect(unusual([100, 100, 100, 300])).toEqual({ average: 100, changePct: 200 });
  });
  it('every product has something to read', () => {
    for (const p of Object.values(PRODUCTS)) { const s = sourcesOf(p); expect(s.income.length + s.spend.length, p.slug).toBeGreaterThan(0); }
  });
  it('answers for an owner from their own records, with sources; needs a session', async () => {
    const { app } = mk(); const o = await tenantClient(app, 'outlook', 'business');
    const last = new Date(); last.setUTCDate(0); const date = last.toISOString().slice(0, 10);
    const add = await o.agent.post('/api/v1/tenant/p/expense').set('x-csrf-token', o.csrf).send({ title: 'rent', category: 'rent', amount: 5000, date, method: 'cash' });
    expect(add.status, JSON.stringify(add.body)).toBe(201);
    const r = await o.agent.get('/api/v1/tenant/outlook'); expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.data.months).toHaveLength(6); expect(r.body.data.months[5].spend).toBeGreaterThan(0);
    expect(r.body.data.forecast).toBeNull(); expect(r.body.data.sources).toContain('expense');
    expect((await (await import('supertest')).default(app).get('/api/v1/tenant/outlook')).status).toBe(401);
  });
  it('the plan can cap AI spend', async () => {
    const { db, app } = mk(); const o = await tenantClient(app, 'cap', 'business');
    for (const p of (await db.select().from(plans))) (await runQuery(db.update(plans).set({ limits: { ...p.limits, maxAiUsdMonthly: 0 } })));
    await o.agent.put('/api/v1/tenant/ai/settings').set('x-csrf-token', o.csrf).send({ enabled: true });
    expect((await o.agent.get('/api/v1/tenant/ai/status')).body.data.budget.limitMicros).toBe(0);
  });
});
