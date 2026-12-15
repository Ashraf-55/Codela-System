import { describe, it, expect, beforeEach } from 'vitest';
import request from 'supertest';
import { setup, tenantClient, type TC } from './_helpers';

// Remaining clinic items: doctor leave (blocks booking, refuses to cover booked patients), recurring appointments around a leave,
// images kept on a tooth entry / a dental session by the dentist, and taking an invoice's payment from the invoice itself.
let env: ReturnType<typeof setup>;
beforeEach(() => { env = setup(); });
const PW = 'Emp-Pass-1234!'; const M = '/api/v1/tenant/medical';
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(64, 1)]);
const day = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);
async function staff(c: TC, role: string) {
  const email = `${role}@${c.tenantId.slice(0, 6)}.test`;
  expect((await c.post('/api/v1/tenant/employees', { name: `${role} user`, email, password: PW, role })).status).toBe(201);
  const agent = request.agent(env.app); const l = await agent.post('/api/v1/auth/login').send({ email, password: PW }); return { agent, csrf: l.body.data.csrfToken as string };
}

describe('doctor leave', () => {
  it('blocks bookings on leave days, empties the free slots, and cannot be saved over booked patients', async () => {
    const c = await tenantClient(env.app, 'clinic-leave', 'medical');
    const doc = (await c.create('doctor', { name: 'Dr. Leave' })).body.data; const pat = (await c.create('patient', { name: 'P One', phone: '01011112222' })).body.data;
    const d1 = day(10), d2 = day(12);
    const appt = (await c.create('appointment', { patientId: pat.id, doctorId: doc.id, date: d2, startTime: '10:00' })).body.data;
    // a leave over a booked patient is refused and names the appointment
    const bad = await c.create('doctorLeave', { doctorId: doc.id, fromDate: d1, toDate: d2 });
    expect(bad.status).toBe(409); expect(bad.body.error.code).toBe('LEAVE_CONFLICT'); expect(bad.body.error.message).toContain(appt.code);
    expect((await c.create('doctorLeave', { doctorId: doc.id, fromDate: d2, toDate: d1 })).body.error.code).toBe('VALIDATION_ERROR');
    // cancel it, then the leave is saved
    expect((await c.patch('appointment', appt.id, { status: 'cancelled' })).status).toBe(200);
    const lv = await c.create('doctorLeave', { doctorId: doc.id, fromDate: d1, toDate: d2, reason: 'conference' }); expect(lv.status).toBe(201);
    expect((await c.create('doctorLeave', { doctorId: doc.id, fromDate: d2, toDate: day(14) })).body.error.code).toBe('LEAVE_OVERLAP');
    const blocked = await c.create('appointment', { patientId: pat.id, doctorId: doc.id, date: day(11), startTime: '10:00' });
    expect(blocked.status).toBe(409); expect(blocked.body.error.code).toBe('DOCTOR_ON_LEAVE');
    // the Arabic message is translated
    const ar = await c.agent.post('/api/v1/tenant/p/appointment').set('x-csrf-token', c.csrf).set('accept-language', 'ar').send({ patientId: pat.id, doctorId: doc.id, date: day(11), startTime: '11:00' });
    expect(ar.body.error.messageAr ?? ar.body.error.message).toContain('إجازة');
    expect((await c.create('appointment', { patientId: pat.id, doctorId: doc.id, date: day(13), startTime: '10:00' })).status).toBe(201); // the day after is fine
    // another doctor is not affected
    const doc2 = (await c.create('doctor', { name: 'Dr. Other' })).body.data;
    expect((await c.create('appointment', { patientId: pat.id, doctorId: doc2.id, date: day(11), startTime: '10:00' })).status).toBe(201);
    // online: no free time on the leave day (the doctor works every day 09-17)
    for (let w = 0; w < 7; w++) await c.create('doctorSchedule', { doctorId: doc.id, weekday: w, from: '09:00', to: '17:00' });
    const pub = (d: string) => request(env.app).get(`/api/v1/public/actions/availability?doctorId=${doc.id}&date=${d}`).set('Host', 'clinic-leave.codela.test');
    const off = await pub(day(11)), on = await pub(day(15)); expect(on.status).toBe(200); expect(off.status).toBe(200);
    expect(JSON.stringify(off.body.data)).not.toContain('09:00'); expect(JSON.stringify(on.body.data)).toContain('09:00');
    // recurring bookings that would land on the leave are refused as a whole, naming the date
    const rec = await c.post(`${M}/appointments/recurring`, { patientId: pat.id, doctorId: doc.id, startDate: day(4), startTime: '12:00', everyDays: 7, count: 3 });
    expect(rec.status).toBe(409); expect(rec.body.error.message).toContain(day(11));
    expect((await c.list('appointment', `?doctorId=${doc.id}&date=${day(4)}`)).body.data.length).toBe(0); // all or nothing
    const ok = await c.post(`${M}/appointments/recurring`, { patientId: pat.id, doctorId: doc.id, startDate: day(15), startTime: '12:00', everyDays: 7, count: 3 });
    expect(ok.status).toBe(201); expect(ok.body.data.map((a: { data: { date: string } }) => a.data.date)).toEqual([day(15), day(22), day(29)]);
  });
});

describe('dental images', () => {
  it('a dentist keeps X-rays on a tooth entry and on a session; all entries of the tooth list together; the receptionist cannot add or see them', async () => {
    const c = await tenantClient(env.app, 'clinic-teeth', 'medical');
    const pat = (await c.create('patient', { name: 'Tooth Patient', phone: '01033334444' })).body.data;
    const e1 = (await c.create('toothRecord', { patientId: pat.id, tooth: '16', condition: 'caries' })).body.data;
    const e2 = (await c.create('toothRecord', { patientId: pat.id, tooth: '16', condition: 'filling' })).body.data;
    const dr = await staff(c, 'dentist'); const up = (q: string) => dr.agent.post(`/api/v1/tenant/files?purpose=medical&${q}`).set('x-csrf-token', dr.csrf).set('content-type', 'application/octet-stream').set('x-file-name', 'xray.png').send(PNG);
    const f1 = await up(`entityType=toothRecord&entityId=${e1.id}`); expect(f1.status).toBe(201); expect(f1.body.data.visibility).toBe('private');
    expect((await up(`entityType=toothRecord&entityId=${e2.id}`)).status).toBe(201);
    const both = await dr.agent.get(`/api/v1/tenant/files?entityId=${e1.id},${e2.id}`); expect(both.status).toBe(200); expect(both.body.data.length).toBe(2);
    expect((await dr.agent.get(`/api/v1/tenant/files/${f1.body.data.id}`)).status).toBe(200); // private download for the dentist
    // a session of a plan
    const dd = (await c.create('doctor', { name: 'Dr. Teeth' })).body.data; const plan = (await c.create('dentalPlan', { patientId: pat.id, doctorId: dd.id, title: 'Plan' })).body.data;
    const ses = await c.create('dentalSession', { planId: plan.id, sessionNo: 1 }); expect(ses.status).toBe(201);
    expect((await up(`entityType=dentalSession&entityId=${ses.body.data.id}`)).status).toBe(201);
    // the receptionist has no dental chart: no upload, no listing
    const rc = await staff(c, 'receptionist');
    expect((await rc.agent.post(`/api/v1/tenant/files?purpose=medical&entityType=toothRecord&entityId=${e1.id}`).set('x-csrf-token', rc.csrf).set('content-type', 'application/octet-stream').set('x-file-name', 'a.png').send(PNG)).status).toBe(403);
    expect((await rc.agent.get(`/api/v1/tenant/files?entityId=${e1.id},${e2.id}`)).body.data.length).toBe(0);
    // without a record, the old rule stands (the dentist has no general upload right)
    expect((await dr.agent.post('/api/v1/tenant/files?purpose=medical').set('x-csrf-token', dr.csrf).set('content-type', 'application/octet-stream').set('x-file-name', 'a.png').send(PNG)).status).toBe(403);
    // another clinic's id is never reachable
    const other = await tenantClient(env.app, 'clinic-other', 'medical');
    expect((await other.agent.get(`/api/v1/tenant/files?entityId=${e1.id},${e2.id}`)).body.data.length).toBe(0);
  });
});

describe('invoice payment from the invoice', () => {
  it('pays in parts until paid, refuses paying more than is left', async () => {
    const c = await tenantClient(env.app, 'clinic-pay', 'medical');
    const pat = (await c.create('patient', { name: 'Payer', phone: '01055556666' })).body.data;
    const inv = (await c.create('invoice', { patientId: pat.id, lines: [{ desc: 'Visit', qty: 1, unitPrice: 50000 }] })).body.data;
    expect((await c.create('payment', { invoiceId: inv.id, amount: 1000, method: 'cash' })).status).toBe(409); // a draft cannot be paid
    await c.patch('invoice', inv.id, { status: 'issued' });
    expect((await c.create('payment', { invoiceId: inv.id, amount: 20000, method: 'cash' })).status).toBe(201);
    expect((await c.get('invoice', inv.id)).body.data.data).toMatchObject({ status: 'partially_paid', paidAmount: 20000 });
    expect((await c.create('payment', { invoiceId: inv.id, amount: 40000, method: 'card' })).status).toBe(409);
    expect((await c.create('payment', { invoiceId: inv.id, amount: 30000, method: 'card' })).status).toBe(201);
    expect((await c.get('invoice', inv.id)).body.data.data.status).toBe('paid');
    expect((await c.list('payment', `?invoiceId=${inv.id}`)).body.data.length).toBe(2);
  });
});
