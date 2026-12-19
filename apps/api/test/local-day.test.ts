import { afterEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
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

  // audit M-8: the client portals took "today" from the UTC clock too
  const portalUser = async (app: Awaited<ReturnType<typeof build>>, slug: string, email: string) => {
    const agent = request.agent(app); const H = `${slug}.codela.test`;
    const r = await agent.post('/api/v1/public/portal/register').set('Host', H).send({ name: 'Client', email, password: 'Str0ng-Pass!1' }); expect(r.status).toBe(201);
    return { get: (u: string) => agent.get(u).set('Host', H), post: (u: string, b: object = {}) => agent.post(u).set('Host', H).set('x-csrf-token', r.body.data.csrfToken as string).send(b) };
  };

  it('business portal: a quotation valid until yesterday (Cairo) can no longer be accepted', async () => {
    const app = build(); const b = await tenantClient(app, 'alpha', 'business');
    const cust = (await b.create('customer', { name: 'Client Co', email: 'client@x.test' })).body.data;
    const q = (await b.create('quotation', { customerId: cust.id, title: 'Website', validUntil: D, lines: [{ description: 'Design', qty: 1, unitPrice: 100000 }] })).body.data;
    expect((await b.patch('quotation', q.id, { status: 'sent' })).status).toBe(200);
    const me = await portalUser(app, 'alpha', 'client@x.test'); await pin(b);
    const r = await me.post(`/api/v1/public/portal/business/quotations/${q.id}`, { decision: 'accept' });
    expect(r.status).toBe(409); expect(r.body.error.code).toBe('QUOTE_EXPIRED');
  });

  it('learning portal: access that ended yesterday (Cairo) blocks learning', async () => {
    const app = build(); const o = await tenantClient(app, 'alpha', 'learning');
    const ins = (await o.create('instructor', { name: 'Dr X' })).body.data; const c = (await o.create('course', { title: 'Course A', instructorId: ins.id, price: 0 })).body.data;
    await o.create('lesson', { courseId: c.id, title: 'L1', position: 1, kind: 'text', body: 'Body', durationMin: 5 }); expect((await o.patch('course', c.id, { status: 'published' })).status).toBe(200);
    const s = (await o.create('student', { name: 'Sara', email: 'sara@x.test' })).body.data;
    const e = (await o.create('enrollment', { studentId: s.id, courseId: c.id, accessUntil: D })).body.data;
    const me = await portalUser(app, 'alpha', 'sara@x.test'); await pin(o);
    const v = (await me.get(`/api/v1/public/portal/learning/enrollments/${e.id}`)).body.data;
    expect(v.enrollment).toMatchObject({ canLearn: false, blockedBy: 'ACCESS_EXPIRED' });
  });
});

