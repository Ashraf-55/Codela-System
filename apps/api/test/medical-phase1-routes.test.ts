import { describe, it, expect, beforeEach } from 'vitest';
import request from 'supertest';
import { setup, tenantClient, type TC } from './_helpers';

// Phase 1 (plan 7.1): the multi-record screens (/tenant/medical/*).
let env: ReturnType<typeof setup>;
beforeEach(() => { env = setup(); });
const PW = 'Emp-Pass-1234!'; const M = '/api/v1/tenant/medical';
const clinic = (slug = 'alpha') => tenantClient(env.app, slug, 'medical');
const todayStr = () => new Date().toISOString().slice(0, 10);
async function seed(c: TC) {
  const doc = (await c.create('doctor', { name: 'Dr. Hany', consultationFee: 30000 })).body.data;
  const pat = (await c.create('patient', { name: 'Ahmed Ali', phone: '01112223334', email: 'ahmed@x.test' })).body.data;
  const pat2 = (await c.create('patient', { name: 'Mona Said', phone: '01009998887' })).body.data;
  return { doc, pat, pat2 };
}
async function staffAs(c: TC, role: string) {
  const email = `${role}@${c.tenantId.slice(0, 6)}.test`;
  expect((await c.post('/api/v1/tenant/employees', { name: `${role} user`, email, password: PW, role })).status).toBe(201);
  const a = request.agent(env.app); const l = await a.post('/api/v1/auth/login').send({ email, password: PW }); const csrf = l.body.data.csrfToken as string;
  return { get: (u: string) => a.get(`${M}${u}`), post: (u: string, b: object = {}) => a.post(`${M}${u}`).set('x-csrf-token', csrf).send(b) };
}

describe('today screen and start-visit', () => {
  it('groups today by stage, shows waiting minutes, and a doctor starts the visit with one press', async () => {
    const c = await clinic(); const s = await seed(c); const d = todayStr();
    const type = (await c.create('appointmentType', { name: 'Checkup', color: '#1a9e8f', noteTemplateId: (await c.create('noteTemplate', { name: 'T1', sections: [{ title: 'Exam' }] })).body.data.id })).body.data;
    const a1 = (await c.create('appointment', { patientId: s.pat.id, doctorId: s.doc.id, date: d, startTime: '09:00', appointmentTypeId: type.id })).body.data;
    await c.create('appointment', { patientId: s.pat2.id, doctorId: s.doc.id, date: d, startTime: '10:00' });
    await c.create('appointment', { patientId: s.pat2.id, doctorId: s.doc.id, date: d, startTime: '11:00', status: 'cancelled' });
    await c.patch('appointment', a1.id, { status: 'arrived' });
    let t = (await c.agent.get(`${M}/today`)).body.data;
    expect(t.counts).toMatchObject({ booked: 1, waiting: 1, inProgress: 0, done: 0, closed: 1 });
    expect(t.columns.waiting[0]).toMatchObject({ patientName: 'Ahmed Ali', typeName: 'Checkup', typeColor: '#1a9e8f' }); expect(t.columns.waiting[0].waitingMin).toBeGreaterThanOrEqual(0);
    const sv = await c.post(`${M}/appointments/${a1.id}/start-visit`);
    expect(sv.status).toBe(200); expect(sv.body.data.appointment.data.status).toBe('in_progress'); expect(sv.body.data.template.sections).toEqual([{ title: 'Exam' }]); expect(sv.body.data.patientId).toBe(s.pat.id);
    expect((await c.post(`${M}/appointments/${a1.id}/start-visit`)).status).toBe(200); // pressing twice is harmless
    t = (await c.agent.get(`${M}/today`)).body.data; expect(t.counts.inProgress).toBe(1); expect(t.counts.waiting).toBe(0);
  });
  it('from a booked appointment it goes booked -> arrived -> in progress; finished or cancelled ones are refused', async () => {
    const c = await clinic(); const s = await seed(c); const d = todayStr();
    const a = (await c.create('appointment', { patientId: s.pat.id, doctorId: s.doc.id, date: d, startTime: '09:00' })).body.data;
    const sv = await c.post(`${M}/appointments/${a.id}/start-visit`); expect(sv.body.data.appointment.data).toMatchObject({ status: 'in_progress' }); expect(sv.body.data.appointment.data.arrivedAt).toBeTruthy();
    await c.patch('appointment', a.id, { status: 'completed' });
    expect((await c.post(`${M}/appointments/${a.id}/start-visit`)).status).toBe(409);
  });
  it('the doctor role can start a visit; the receptionist can open the today screen; an unrelated product gets 404', async () => {
    const c = await clinic(); const s = await seed(c); const doc = await staffAs(c, 'doctor'); const rc = await staffAs(c, 'receptionist');
    const a = (await c.create('appointment', { patientId: s.pat.id, doctorId: s.doc.id, date: todayStr(), startTime: '09:00' })).body.data;
    expect((await doc.post(`/appointments/${a.id}/start-visit`)).status).toBe(200); expect((await rc.get('/today')).status).toBe(200);
    const other = await tenantClient(env.app, 'shop', 'ecommerce'); expect((await other.agent.get(`${M}/today`)).status).toBe(404);
  });
});

describe('invoice straight from the appointment', () => {
  it('creates ONE invoice per appointment (idempotent), priced from type, service or doctor fee', async () => {
    const c = await clinic(); const s = await seed(c);
    const a = (await c.create('appointment', { patientId: s.pat.id, doctorId: s.doc.id, date: '2030-03-04', startTime: '10:00' })).body.data;
    const r1 = await c.post(`${M}/appointments/${a.id}/invoice`); expect(r1.status).toBe(201); expect(r1.body.data.invoice.data).toMatchObject({ total: 30000, status: 'draft', appointmentId: a.id });
    const r2 = await c.post(`${M}/appointments/${a.id}/invoice`); expect(r2.status).toBe(200); expect(r2.body.data.created).toBe(false); expect(r2.body.data.invoice.id).toBe(r1.body.data.invoice.id);
    expect((await c.list('invoice')).body.data).toHaveLength(1);
    // pay in two parts: partial then full
    const id = r1.body.data.invoice.id; await c.patch('invoice', id, { status: 'issued' });
    await c.create('payment', { invoiceId: id, amount: 10000, method: 'cash' }); expect((await c.get('invoice', id)).body.data.data.status).toBe('partially_paid');
    await c.create('payment', { invoiceId: id, amount: 20000, method: 'card' }); expect((await c.get('invoice', id)).body.data.data.status).toBe('paid');
  });
  it('refuses cancelled appointments and appointments with no price; completing later does not create a second invoice', async () => {
    const c = await clinic(); const s = await seed(c); const free = (await c.create('doctor', { name: 'Dr. Free' })).body.data;
    const noPrice = (await c.create('appointment', { patientId: s.pat.id, doctorId: free.id, date: '2030-03-04', startTime: '10:00' })).body.data;
    expect((await c.post(`${M}/appointments/${noPrice.id}/invoice`)).body.error.code).toBe('NO_PRICE');
    const a = (await c.create('appointment', { patientId: s.pat.id, doctorId: s.doc.id, date: '2030-03-05', startTime: '10:00' })).body.data;
    await c.post(`${M}/appointments/${a.id}/invoice`); await c.patch('appointment', a.id, { status: 'completed' });
    expect((await c.list('invoice')).body.data).toHaveLength(1);
    const x = (await c.create('appointment', { patientId: s.pat.id, doctorId: s.doc.id, date: '2030-03-06', startTime: '10:00', status: 'cancelled' })).body.data;
    expect((await c.post(`${M}/appointments/${x.id}/invoice`)).body.error.code).toBe('NOT_BILLABLE');
  });
});

describe('recurring and group appointments', () => {
  it('creates a series every N days, or nothing at all when one date clashes', async () => {
    const c = await clinic(); const s = await seed(c);
    const ok = await c.post(`${M}/appointments/recurring`, { patientId: s.pat.id, doctorId: s.doc.id, startDate: '2030-04-01', startTime: '10:00', everyDays: 7, count: 4 });
    expect(ok.status).toBe(201); expect(ok.body.data.map((x: { data: { date: string } }) => x.data.date)).toEqual(['2030-04-01', '2030-04-08', '2030-04-15', '2030-04-22']);
    await c.create('appointment', { patientId: s.pat2.id, doctorId: s.doc.id, date: '2030-05-15', startTime: '10:00' });
    const bad = await c.post(`${M}/appointments/recurring`, { patientId: s.pat.id, doctorId: s.doc.id, startDate: '2030-05-01', startTime: '10:00', everyDays: 7, count: 4 });
    expect(bad.status).toBe(409); expect(bad.body.error.message).toContain('2030-05-15');
    expect((await c.list('appointment', '?date=2030-05-01')).body.data).toHaveLength(0); // the first dates were rolled back too
    expect((await c.post(`${M}/appointments/recurring`, { patientId: s.pat.id, doctorId: s.doc.id, startDate: '2030-05-01', startTime: '10:00', count: 1 })).status).toBe(400);
  });
  it('a group type lets patients share one slot up to its capacity; other overlaps still clash', async () => {
    const c = await clinic(); const s = await seed(c); const g = (await c.create('appointmentType', { name: 'Physio group', groupCapacity: 2, durationMin: 30 })).body.data;
    const mk = (pid: string, time = '10:00', type: string | undefined = g.id) => c.create('appointment', { patientId: pid, doctorId: s.doc.id, date: '2030-06-03', startTime: time, ...(type ? { appointmentTypeId: type } : {}) });
    expect((await mk(s.pat.id)).status).toBe(201); expect((await mk(s.pat2.id)).status).toBe(201);
    const third = (await c.create('patient', { name: 'Third', phone: '01055556666' })).body.data;
    expect((await mk(third.id)).status).toBe(409); // group is full
    expect((await mk(third.id, '10:15')).status).toBe(409); // overlaps at a different start time
    expect((await mk(third.id, '10:00', undefined)).status).toBe(409); // a normal appointment cannot join a group slot
  });
});

describe('one inbox for inquiries and booking requests', () => {
  async function requests(c: TC, s: Awaited<ReturnType<typeof seed>>) {
    const host = 'alpha.codela.test';
    await request(env.app).post('/api/v1/public/forms/inquiry').set('Host', host).send({ name: 'Visitor', phone: '01011112222', message: 'Do you accept Bupa?' });
    await request(env.app).post('/api/v1/public/forms/appointmentRequest').set('Host', host).send({ name: 'Sara New', phone: '01233334444', doctorId: s.doc.id, preferredDate: '2030-07-01', preferredTime: '12:00', message: 'Back pain' });
    await request(env.app).post('/api/v1/public/forms/appointmentRequest').set('Host', host).send({ name: 'Ahmed Ali', phone: '01112223334', doctorId: s.doc.id, preferredDate: '2030-07-02', preferredTime: '12:00' });
  }
  it('lists both kinds newest first, filters by kind and by open/done', async () => {
    const c = await clinic(); const s = await seed(c); await requests(c, s);
    const all = (await c.agent.get(`${M}/inbox`)).body.data; expect(all).toHaveLength(3); expect(all.map((i: { kind: string }) => i.kind).sort()).toEqual(['booking', 'booking', 'inquiry']);
    expect((await c.agent.get(`${M}/inbox?kind=booking`)).body.data).toHaveLength(2); expect((await c.agent.get(`${M}/inbox?kind=inquiry`)).body.data).toHaveLength(1);
    expect(all.find((i: { kind: string }) => i.kind === 'booking').doctorName).toBe('Dr. Hany');
    expect((await c.agent.get(`${M}/inbox?scope=done`)).body.data).toHaveLength(0);
  });
  it('turns a booking request into an appointment: a new patient is created, an existing one (same phone) is reused, once only', async () => {
    const c = await clinic(); const s = await seed(c); await requests(c, s);
    const [sara, ahmed] = (await c.agent.get(`${M}/inbox?kind=booking`)).body.data.sort((a: { name: string }, b: { name: string }) => b.name.localeCompare(a.name));
    expect(sara.name).toBe('Sara New');
    const r1 = await c.post(`${M}/inbox/booking/${sara.id}/convert`); expect(r1.status).toBe(201); expect(r1.body.data.newPatient).toBe(true);
    expect(r1.body.data.appointment.data).toMatchObject({ date: '2030-07-01', startTime: '12:00', doctorId: s.doc.id });
    const r2 = await c.post(`${M}/inbox/booking/${ahmed.id}/convert`, { startTime: '13:00' }); expect(r2.body.data.newPatient).toBe(false); expect(r2.body.data.patientId).toBe(s.pat.id);
    expect((await c.post(`${M}/inbox/booking/${sara.id}/convert`)).body.error.code).toBe('ALREADY_HANDLED');
    expect((await c.list('appointmentRequest')).body.data.every((x: { data: { status: string } }) => x.data.status === 'converted')).toBe(true);
    expect((await c.agent.get(`${M}/inbox?scope=done&kind=booking`)).body.data).toHaveLength(2);
    expect((await c.list('patient')).body.data).toHaveLength(3);
  });
  it('a clash while converting rolls everything back (the request stays new, no patient is created)', async () => {
    const c = await clinic(); const s = await seed(c); await requests(c, s);
    await c.create('appointment', { patientId: s.pat2.id, doctorId: s.doc.id, date: '2030-07-01', startTime: '12:00' });
    const sara = (await c.agent.get(`${M}/inbox?kind=booking`)).body.data.find((i: { name: string }) => i.name === 'Sara New');
    expect((await c.post(`${M}/inbox/booking/${sara.id}/convert`)).body.error.code).toBe('SLOT_TAKEN');
    expect((await c.list('patient')).body.data).toHaveLength(2); expect((await c.agent.get(`${M}/inbox?kind=booking`)).body.data.length).toBe(2);
  });
});

describe('patient file', () => {
  it('returns every tab of one patient and only the sections the user may read', async () => {
    const c = await clinic(); const s = await seed(c); const co = (await c.create('insuranceCompany', { name: 'Bupa', coverageBp: 8000 })).body.data;
    await c.patch('patient', s.pat.id, { insuranceCompanyId: co.id, policyNo: 'P-9' });
    await c.create('medicalHistory', { patientId: s.pat.id, type: 'allergy', description: 'Penicillin' });
    const cs = (await c.create('treatmentCase', { patientId: s.pat.id, title: 'Back' })).body.data;
    const a = (await c.create('appointment', { patientId: s.pat.id, doctorId: s.doc.id, date: '2031-01-01', startTime: '10:00', caseId: cs.id })).body.data;
    await c.create('medicalRecord', { patientId: s.pat.id, doctorId: s.doc.id, visitDate: '2030-01-01', complaint: 'Pain', caseId: cs.id });
    const inv = (await c.post(`${M}/appointments/${a.id}/invoice`)).body.data.invoice; await c.patch('invoice', inv.id, { status: 'issued' }); await c.create('payment', { invoiceId: inv.id, amount: 10000, method: 'cash' });
    await c.create('prescription', { patientId: s.pat.id, doctorId: s.doc.id, items: [{ drug: 'Panadol' }] });
    const f = (await c.agent.get(`${M}/patients/${s.pat.id}/file`)).body.data;
    expect(f.patient.data.name).toBe('Ahmed Ali'); expect(f.overview).toMatchObject({ openCases: 1, insuranceCompany: 'Bupa', policyNo: 'P-9', outstanding: 20000 }); expect(f.overview.nextAppointment.id).toBe(a.id);
    expect(f.history).toHaveLength(1); expect(f.notes).toHaveLength(1); expect(f.cases).toHaveLength(1); expect(f.invoices).toHaveLength(1); expect(f.payments).toHaveLength(1); expect(f.orders.prescriptions).toHaveLength(1);
    expect(f.patient.data.name).not.toBe(undefined); expect(JSON.stringify(f)).not.toContain('tenantId');
    const rc = await staffAs(c, 'receptionist'); const rf = (await rc.get(`/patients/${s.pat.id}/file`)).body.data;
    expect(rf.notes).toBeUndefined(); expect(rf.history).toBeUndefined(); expect(rf.visits).toHaveLength(1); expect(rf.invoices).toHaveLength(1);
    const doc = await staffAs(c, 'doctor'); const df = (await doc.get(`/patients/${s.pat.id}/file`)).body.data;
    expect(df.invoices).toBeUndefined(); expect(df.payments).toBeUndefined(); expect(df.notes).toHaveLength(1); expect(df.overview.outstanding).toBeNull();
  });
  it('another clinic cannot open it', async () => {
    const a = await clinic('alpha'); const b = await clinic('beta'); const s = await seed(a);
    expect((await b.agent.get(`${M}/patients/${s.pat.id}/file`)).status).toBe(404);
  });
});

describe('dental routes', () => {
  it('the chart shows the latest state per tooth with the history; enabling dental is idempotent and creates inactive zero-price services', async () => {
    const c = await clinic(); const s = await seed(c);
    await c.create('toothRecord', { patientId: s.pat.id, tooth: '16', condition: 'caries' }); await c.create('toothRecord', { patientId: s.pat.id, tooth: '16', condition: 'filling' }); await c.create('toothRecord', { patientId: s.pat.id, tooth: '21', condition: 'crown' });
    const ch = (await c.agent.get(`${M}/dental/chart/${s.pat.id}`)).body.data; expect(ch.teeth['16'].condition).toBe('filling'); expect(ch.teeth['21'].condition).toBe('crown'); expect(ch.history).toHaveLength(3); expect(Object.keys(ch.teeth)).toHaveLength(2);
    const e1 = await c.post(`${M}/dental/enable`); expect(e1.status).toBe(201); expect(e1.body.data).toMatchObject({ services: 6, templates: 1 });
    const e2 = await c.post(`${M}/dental/enable`); expect(e2.body.data).toMatchObject({ services: 0, templates: 0 });
    const svcs = (await c.list('service')).body.data; expect(svcs).toHaveLength(6); expect(svcs.every((x: { data: { active: boolean; price: number } }) => x.data.active === false && x.data.price === 0)).toBe(true);
    expect((await c.agent.get(`${M}/dental/chart/${s.pat2.id}`)).body.data.teeth).toEqual({});
    expect((await c.post(`${M}/note-templates/defaults`)).body.data.created).toBe(4); expect((await c.post(`${M}/note-templates/defaults`)).body.data.created).toBe(0);
  });
  it('schedules the plan sessions as appointments in one go, skips sessions already booked, and rolls back on a clash', async () => {
    const c = await clinic(); const s = await seed(c);
    const plan = (await c.create('dentalPlan', { patientId: s.pat.id, doctorId: s.doc.id, title: 'Ortho' })).body.data;
    for (const n of [1, 2, 3]) await c.create('dentalProcedure', { planId: plan.id, name: `Step ${n}`, price: 1000, sessionNo: n });
    expect((await c.post(`${M}/dental/plans/${plan.id}/schedule-sessions`, { startDate: '2030-08-01', startTime: '10:00' })).body.error.code).toBe('PLAN_NOT_APPROVED');
    await c.patch('dentalPlan', plan.id, { status: 'approved' });
    await c.create('appointment', { patientId: s.pat2.id, doctorId: s.doc.id, date: '2030-08-15', startTime: '10:00' });
    expect((await c.post(`${M}/dental/plans/${plan.id}/schedule-sessions`, { startDate: '2030-08-01', startTime: '10:00', everyDays: 7 })).status).toBe(409); // third session lands on a taken slot
    expect((await c.list('dentalSession')).body.data).toHaveLength(0);
    const ok = await c.post(`${M}/dental/plans/${plan.id}/schedule-sessions`, { startDate: '2030-09-01', startTime: '10:00', everyDays: 14 });
    expect(ok.status).toBe(201); expect(ok.body.data.map((x: { date: string }) => x.date)).toEqual(['2030-09-01', '2030-09-15', '2030-09-29']);
    expect((await c.post(`${M}/dental/plans/${plan.id}/schedule-sessions`, { startDate: '2030-10-01', startTime: '10:00' })).body.data).toEqual([]); // nothing left to book
    expect((await c.list('dentalSession')).body.data).toHaveLength(3);
  });
});

describe('reports overview', () => {
  it('counts visits, doctor activity, no-show rate, new patients, income, unpaid invoices and patients without follow-up', async () => {
    const c = await clinic(); const s = await seed(c); const d = (n: number) => `2030-11-${String(n).padStart(2, '0')}`;
    const mk = (date: string, time: string, status: string, pid = s.pat.id) => c.create('appointment', { patientId: pid, doctorId: s.doc.id, date, startTime: time, status });
    await mk(d(1), '09:00', 'completed'); await mk(d(2), '09:00', 'completed', s.pat2.id); await mk(d(3), '09:00', 'no_show'); await mk(d(4), '09:00', 'cancelled'); await mk('2030-12-01', '09:00', 'completed');
    const inv = (await c.create('invoice', { patientId: s.pat.id, lines: [{ desc: 'V', qty: 1, unitPrice: 50000 }] })).body.data; await c.patch('invoice', inv.id, { status: 'issued' });
    await c.create('payment', { invoiceId: inv.id, amount: 20000, method: 'cash' });
    const o = (await c.agent.get(`${M}/reports/overview?from=2030-11-01&to=2030-11-30`)).body.data;
    expect(o).toMatchObject({ appointments: 4, visits: 2, noShow: 1, cancelled: 1, noShowRatePct: 25, unpaid: { count: 1, amount: 30000 } });
    expect(o.doctors).toEqual([{ doctorId: s.doc.id, name: 'Dr. Hany', appointments: 4, visits: 2, noShow: 1, cancelled: 1 }]); expect(o.newPatients).toBe(0); expect(o.patientsWithoutFollowUp.length).toBeGreaterThanOrEqual(0);
    const now = (await c.agent.get(`${M}/reports/overview`)).body.data; expect(now.newPatients).toBe(2); expect(now.revenue).toBe(20000);
    expect((await c.agent.get(`${M}/reports/overview?from=2030-12-01&to=2030-11-01`)).status).toBe(400);
    expect((await c.agent.get(`${M}/reports/overview?from=2020-01-01&to=2030-11-01`)).status).toBe(400);
  });
  it('patients whose last visit is old and who have nothing booked are listed; the doctor never sees income or unpaid invoices', async () => {
    const c = await clinic(); const s = await seed(c);
    await c.create('appointment', { patientId: s.pat.id, doctorId: s.doc.id, date: '2020-01-10', startTime: '09:00', status: 'completed' });
    await c.create('appointment', { patientId: s.pat2.id, doctorId: s.doc.id, date: '2020-01-10', startTime: '10:00', status: 'completed' });
    await c.create('appointment', { patientId: s.pat2.id, doctorId: s.doc.id, date: '2099-01-10', startTime: '10:00' }); // already has a future appointment
    const o = (await c.agent.get(`${M}/reports/overview`)).body.data; expect(o.patientsWithoutFollowUp.map((x: { name: string }) => x.name)).toEqual(['Ahmed Ali']);
    const doc = await staffAs(c, 'doctor'); const dv = (await doc.get('/reports/overview')).body.data;
    expect(dv.revenue).toBeUndefined(); expect(dv.unpaid).toBeUndefined(); expect(dv.visits).toBeDefined();
    const ph = await staffAs(c, 'pharmacist'); expect((await ph.get('/reports/overview')).status).toBe(403);
  });
});
