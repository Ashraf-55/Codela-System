import { afterEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../src/app';
import { createDb, seedPlatform } from '@codela/db';
import { tenantClient, type TC } from './_helpers';

// A business works in its own day (tenant timezone, default Africa/Cairo). At 23:00 UTC on day D it is already D+1 in Cairo,
// so D is yesterday there. Routes that took "today" from the UTC clock got this window (22:00-24:00 UTC) wrong.
// The JS clock is pinned to D 23:00 UTC (D = today's UTC date), less than 24 h from the real clock that SQLite stamps sessions with,
// and the business's idle timeout is set to 24 h first, so the pinned clock never makes the session look idle.
const D = new Date().toISOString().slice(0, 10); const NEXT = new Date(Date.parse(`${D}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
const pin = async (c: TC) => { expect((await c.agent.patch('/api/v1/tenant/settings').set('x-csrf-token', c.csrf).send({ idleMinutes: 1440 })).status).toBe(200); vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date(`${D}T23:00:00Z`)); };
const build = () => { const db = createDb(':memory:'); seedPlatform(db); return createApp({ db, secureCookies: false, authRateLimitMax: 1000, publicFormRateLimitMax: 1000, rootDomain: 'codela.test', portalEmailVerification: false }); };

describe("routes use the business's local day, not the UTC date", () => {
  afterEach(() => vi.useRealTimers());

  it('learning arrears: an invoice due yesterday (Cairo) is 1 day late', async () => {
    const c = await tenantClient(build(), 'alpha', 'learning'); await pin(c);
    const stage = (await c.create('stage', { name: 'Secondary' })).body.data; const grade = (await c.create('gradeLevel', { stageId: stage.id, name: 'Third year' })).body.data;
    const ali = (await c.create('student', { name: 'Ali', email: 'ali@x.test', gradeLevelId: grade.id })).body.data;
    expect((await c.create('feeInvoice', { title: 'Fees', studentId: ali.id, dueDate: D, lines: [{ description: 'Fees', amount: 5000 }] })).status).toBe(201);
    const a = (await c.agent.get('/api/v1/tenant/learn/arrears')).body.data;
    expect(a.count).toBe(1); expect(a.rows[0]).toMatchObject({ student: 'Ali', daysLate: 1 });
  });

  it('auto inbox: an appointment dated yesterday (Cairo) is no longer "ahead"; today\'s is', async () => {
    const g = await tenantClient(build(), 'alpha', 'automotive'); await pin(g);
    const cust = (await g.create('customer', { name: 'Hassan', phone: '01001234568' })).body.data; const veh = (await g.create('vehicle', { customerId: cust.id, plate: 'xyz 9', make: 'Kia', model: 'Rio' })).body.data;
    await g.create('appointment', { vehicleId: veh.id, date: D, startTime: '09:00' }); await g.create('appointment', { vehicleId: veh.id, date: NEXT, startTime: '09:00' });
    const rows = (await g.agent.get('/api/v1/tenant/auto/inbox')).body.data.rows as { type: string; date: string }[];
    expect(rows.filter((r) => r.type === 'appointment').map((r) => r.date)).toEqual([NEXT]);
  });
});
