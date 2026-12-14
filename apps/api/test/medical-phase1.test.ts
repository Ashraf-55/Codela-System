import { describe, it, expect, beforeEach } from 'vitest';
import request from 'supertest';
import { setup, tenantClient, type TC } from './_helpers';

// Phase 1 (plan 7.1): appointment flow, cases, appointment types, note templates, insurance, dental, roles.
let env: ReturnType<typeof setup>;
beforeEach(() => { env = setup(); });
const PW = 'Emp-Pass-1234!';
const clinic = (slug = 'alpha') => tenantClient(env.app, slug, 'medical');
const day = (n: number) => `2030-02-${String(n).padStart(2, '0')}`;

async function seed(c: TC) {
  const doc = (await c.create('doctor', { name: 'Dr. Hany', consultationFee: 30000 })).body.data;
  const pat = (await c.create('patient', { name: 'Ahmed Ali', phone: '01112223334' })).body.data;
  const pat2 = (await c.create('patient', { name: 'Mona Said', phone: '01009998887' })).body.data;
  return { doc, pat, pat2 };
}
const appt = (s: { doc: { id: string }; pat: { id: string } }, over: object = {}) => ({ patientId: s.pat.id, doctorId: s.doc.id, date: day(4), startTime: '10:00', ...over });
async function staffAs(c: TC, role: string) {
  const email = `${role}@${c.tenantId.slice(0, 6)}.test`;
  expect((await c.post('/api/v1/tenant/employees', { name: `${role} user`, email, password: PW, role })).status).toBe(201);
  const a = request.agent(env.app); const l = await a.post('/api/v1/auth/login').send({ email, password: PW }); expect(l.status).toBe(200);
  const csrf = l.body.data.csrfToken as string; const b = '/api/v1/tenant/p';
  return { list: (e: string) => a.get(`${b}/${e}`), create: (e: string, body: object) => a.post(`${b}/${e}`).set('x-csrf-token', csrf).send(body),
    patch: (e: string, id: string, body: object) => a.patch(`${b}/${e}/${id}`).set('x-csrf-token', csrf).send(body), kpis: async () => (await a.get('/api/v1/tenant/dashboard')).body.data.kpis as Record<string, number> };
}
const st = (r: { body: { data: { data: { status: string } } } }) => r.body.data.data.status;

describe('appointment flow: booked -> confirmed -> arrived -> in progress -> completed', () => {
  it('moves only along allowed steps and stamps the arrival and start times itself', async () => {
    const c = await clinic(); const s = await seed(c);
    const a = (await c.create('appointment', appt(s))).body.data;
    expect(a.data.status).toBe('scheduled');
    expect((await c.patch('appointment', a.id, { status: 'in_progress' })).status).toBe(409); // reception must mark arrival first
    const arrived = await c.patch('appointment', a.id, { status: 'arrived' });
    expect(arrived.status).toBe(200); expect(arrived.body.data.data.arrivedAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    const started = await c.patch('appointment', a.id, { status: 'in_progress' });
    expect(started.status).toBe(200); expect(started.body.data.data.startedAt).toBeTruthy();
    expect((await c.patch('appointment', a.id, { status: 'cancelled' })).status).toBe(409); // a visit in progress cannot be cancelled
    expect((await c.patch('appointment', a.id, { status: 'no_show' })).status).toBe(409);
    expect(st(await c.patch('appointment', a.id, { status: 'completed' }))).toBe('completed');
    expect((await c.patch('appointment', a.id, { status: 'arrived' })).status).toBe(409);
  });
  it('a walk-in can be created already arrived; a client cannot write the timestamps; in_progress is never a starting status', async () => {
    const c = await clinic(); const s = await seed(c);
    const w = await c.create('appointment', appt(s, { status: 'arrived', arrivedAt: '2000-01-01T00:00:00.000Z' }));
    expect(w.status).toBe(201); expect(w.body.data.data.arrivedAt).not.toBe('2000-01-01T00:00:00.000Z'); expect(w.body.data.data.arrivedAt).toBeTruthy();
    expect((await c.create('appointment', appt(s, { startTime: '11:00', status: 'in_progress' }))).status).toBe(409);
  });
  it('an arrived or in-progress patient still holds the slot (double booking is refused)', async () => {
    const c = await clinic(); const s = await seed(c);
    const a = (await c.create('appointment', appt(s))).body.data; await c.patch('appointment', a.id, { status: 'arrived' });
    const clash = await c.create('appointment', appt({ ...s, pat: s.pat2 }, { startTime: '10:15' }));
    expect(clash.status).toBe(409); expect(clash.body.error.code).toBe('SLOT_TAKEN');
  });
  it('the waiting-room KPI counts only patients who have arrived today', async () => {
    const c = await clinic(); const s = await seed(c); const today = new Date().toISOString().slice(0, 10);
    const a = (await c.create('appointment', appt(s, { date: today, startTime: '09:00' }))).body.data;
    expect((await c.kpis()).waitingNow).toBe(0);
    await c.patch('appointment', a.id, { status: 'arrived' }); expect((await c.kpis()).waitingNow).toBe(1);
    await c.patch('appointment', a.id, { status: 'in_progress' }); expect((await c.kpis()).waitingNow).toBe(0);
  });
});

describe('treatment cases', () => {
  it('gathers appointments, notes and invoices of one patient; closing blocks new links; reopening restores them', async () => {
    const c = await clinic(); const s = await seed(c);
    const cs = (await c.create('treatmentCase', { patientId: s.pat.id, title: 'Knee pain', doctorId: s.doc.id })).body.data;
    expect(cs.code).toBe('CS-0001'); expect(cs.data.status).toBe('open'); expect(cs.data.openedOn).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect((await c.create('appointment', appt(s, { caseId: cs.id }))).status).toBe(201);
    expect((await c.create('medicalRecord', { patientId: s.pat.id, doctorId: s.doc.id, visitDate: day(4), complaint: 'Knee', caseId: cs.id })).status).toBe(201);
    expect((await c.create('invoice', { patientId: s.pat.id, caseId: cs.id, lines: [{ desc: 'Visit', qty: 1, unitPrice: 5000 }] })).status).toBe(201);
    // another patient's case cannot be used
    const other = await c.create('appointment', appt({ ...s, pat: s.pat2 }, { startTime: '11:00', caseId: cs.id }));
    expect(other.status).toBe(409); expect(other.body.error.code).toBe('CASE_PATIENT_MISMATCH');
    const closed = await c.patch('treatmentCase', cs.id, { status: 'closed', closeNote: 'Recovered' });
    expect(st(closed)).toBe('closed'); expect(closed.body.data.data.closedAt).toBeTruthy();
    const blocked = await c.create('appointment', appt(s, { startTime: '12:00', caseId: cs.id }));
    expect(blocked.status).toBe(409); expect(blocked.body.error.code).toBe('CASE_CLOSED');
    const reopened = await c.patch('treatmentCase', cs.id, { status: 'open' });
    expect(st(reopened)).toBe('open'); expect(reopened.body.data.data.closedAt).toBeUndefined(); expect(reopened.body.data.data.reopenedAt).toBeTruthy();
    expect((await c.create('appointment', appt(s, { startTime: '12:00', caseId: cs.id }))).status).toBe(201);
    expect((await c.list('appointment', `?caseId=${cs.id}`)).body.data).toHaveLength(2);
    expect((await c.patch('treatmentCase', cs.id, { patientId: s.pat2.id })).status).toBe(409); // cannot be moved to another patient
  });
});

describe('appointment types and doctor note templates', () => {
  it('a type fills the length and service; the invoice made on completion uses the type price and keeps the case', async () => {
    const c = await clinic(); const s = await seed(c);
    const svc = (await c.create('service', { name: 'Follow-up', price: 20000, durationMin: 15 })).body.data;
    const t = (await c.create('appointmentType', { name: 'Follow-up visit', color: '#1a9e8f', durationMin: 20, price: 15000, serviceId: svc.id })).body.data;
    expect((await c.create('appointmentType', { name: 'Bad color', color: 'green' })).status).toBe(400);
    const cs = (await c.create('treatmentCase', { patientId: s.pat.id, title: 'Back' })).body.data;
    const a = (await c.create('appointment', appt(s, { appointmentTypeId: t.id, caseId: cs.id }))).body.data;
    expect(a.data.durationMin).toBe(20); expect(a.data.serviceId).toBe(svc.id);
    await c.patch('appointment', a.id, { status: 'completed' });
    const inv = (await c.list('invoice')).body.data[0].data;
    expect(inv.total).toBe(15000); expect(inv.caseId).toBe(cs.id); expect(inv.appointmentId).toBe(a.id);
    expect((await c.create('appointment', appt(s, { startTime: '13:00', appointmentTypeId: 'nope' }))).status).toBe(400);
  });
  it('a note is saved as a draft, can be edited, and is locked once finalised', async () => {
    const c = await clinic(); const s = await seed(c);
    const tpl = (await c.create('noteTemplate', { name: 'Orthopedic', kind: 'orthopedic', sections: [{ title: 'Examination' }, { title: 'Plan', hint: 'Treatment plan' }] })).body.data;
    expect((await c.create('noteTemplate', { name: 'Empty', sections: [] })).status).toBe(201); // an empty list is allowed by the framework; the screen asks for at least one
    const base = { patientId: s.pat.id, doctorId: s.doc.id, visitDate: day(4), complaint: 'Knee pain', templateId: tpl.id, sections: [{ title: 'Examination', text: 'Swelling' }] };
    const rec = (await c.create('medicalRecord', base)).body.data; expect(rec.data.status).toBe('draft');
    expect(st(await c.patch('medicalRecord', rec.id, { diagnosis: 'Strain', sections: [{ title: 'Examination', text: 'Mild swelling' }] }))).toBe('draft');
    expect(st(await c.patch('medicalRecord', rec.id, { status: 'final' }))).toBe('final');
    const locked = await c.patch('medicalRecord', rec.id, { diagnosis: 'Changed' }); expect(locked.status).toBe(409); expect(locked.body.error.code).toBe('IMMUTABLE');
    expect((await c.del('medicalRecord', rec.id)).status).toBe(409);
    const other = (await c.create('appointment', appt({ ...s, pat: s.pat2 }, { startTime: '14:00' }))).body.data;
    const bad = await c.create('medicalRecord', { ...base, appointmentId: other.id }); expect(bad.status).toBe(409); expect(bad.body.error.code).toBe('APPOINTMENT_PATIENT_MISMATCH');
  });
});

describe('insurance', () => {
  async function issuedInvoice(c: TC, s: { pat: { id: string } }, price = 100000) {
    const inv = (await c.create('invoice', { patientId: s.pat.id, lines: [{ desc: 'Surgery', qty: 1, unitPrice: price }] })).body.data;
    expect((await c.patch('invoice', inv.id, { status: 'issued' })).status).toBe(200); return inv;
  }
  it('files a claim at the company coverage rate, approves it with a reason trail and records ONE insurance payment when paid', async () => {
    const c = await clinic(); const s = await seed(c);
    const co = (await c.create('insuranceCompany', { name: 'Misr Insurance', coverageBp: 8000 })).body.data;
    const inv = await issuedInvoice(c, s);
    const cl = (await c.create('insuranceClaim', { invoiceId: inv.id, companyId: co.id, policyNo: 'P-77' })).body.data;
    expect(cl.data.claimedAmount).toBe(80000); expect(cl.data.coverageBpAtClaim).toBe(8000); expect(cl.data.companyName).toBe('Misr Insurance'); expect(cl.data.patientId).toBe(s.pat.id);
    expect((await c.create('insuranceClaim', { invoiceId: inv.id, companyId: co.id })).body.error.code).toBe('CLAIM_EXISTS');
    await c.patch('insuranceCompany', co.id, { coverageBp: 5000 }); // later changes never rewrite an existing claim
    expect((await c.get('insuranceClaim', cl.id)).body.data.data.claimedAmount).toBe(80000);
    expect((await c.patch('insuranceClaim', cl.id, { status: 'paid' })).status).toBe(409); // must be approved first
    expect((await c.patch('insuranceClaim', cl.id, { status: 'approved' })).status).toBe(400); // needs an approved amount
    expect((await c.patch('insuranceClaim', cl.id, { status: 'approved', approvedAmount: 90000 })).status).toBe(400); // more than claimed
    expect(st(await c.patch('insuranceClaim', cl.id, { status: 'approved', approvedAmount: 70000, approvalNo: 'A-1' }))).toBe('approved');
    const paid = await c.patch('insuranceClaim', cl.id, { status: 'paid' });
    expect(st(paid)).toBe('paid'); expect(paid.body.data.data.paymentId).toBeTruthy();
    const pays = (await c.list('payment')).body.data; expect(pays).toHaveLength(1); expect(pays[0].data).toMatchObject({ amount: 70000, method: 'insurance', invoiceId: inv.id });
    expect((await c.get('invoice', inv.id)).body.data.data).toMatchObject({ status: 'partially_paid', paidAmount: 70000 });
    expect((await c.patch('insuranceClaim', cl.id, { reviewNote: 'edit' })).status).toBe(409); // a paid claim is final
    expect((await c.list('payment')).body.data).toHaveLength(1);
  });
  it('rejecting needs a reason; a rejected claim can be resubmitted; drafts and inactive companies cannot be claimed', async () => {
    const c = await clinic(); const s = await seed(c);
    const co = (await c.create('insuranceCompany', { name: 'Allianz', coverageBp: 10000 })).body.data;
    const draft = (await c.create('invoice', { patientId: s.pat.id, lines: [{ desc: 'X', qty: 1, unitPrice: 1000 }] })).body.data;
    expect((await c.create('insuranceClaim', { invoiceId: draft.id, companyId: co.id })).body.error.code).toBe('INVOICE_NOT_CLAIMABLE');
    const inv = await issuedInvoice(c, s, 50000);
    const cl = (await c.create('insuranceClaim', { invoiceId: inv.id, companyId: co.id })).body.data;
    expect((await c.patch('insuranceClaim', cl.id, { status: 'rejected' })).status).toBe(400);
    expect(st(await c.patch('insuranceClaim', cl.id, { status: 'rejected', reviewNote: 'Not covered' }))).toBe('rejected');
    expect(st(await c.patch('insuranceClaim', cl.id, { status: 'pending' }))).toBe('pending');
    await c.patch('insuranceCompany', co.id, { active: false });
    const inv2 = await issuedInvoice(c, s, 20000);
    expect((await c.create('insuranceClaim', { invoiceId: inv2.id, companyId: co.id })).body.error.code).toBe('NOT_AVAILABLE');
  });
  it('the site lists accepted companies by name only; the staff list keeps the coverage rate', async () => {
    const c = await clinic(); await c.create('insuranceCompany', { name: 'Bupa', coverageBp: 9000 }); await c.create('insuranceCompany', { name: 'Hidden Co', coverageBp: 1, active: false });
    const pub = await request(env.app).get('/api/v1/public/catalog/insuranceCompany').set('Host', 'alpha.codela.test');
    expect(pub.status).toBe(200); expect(pub.body.data.map((r: { name: string }) => r.name)).toEqual(['Bupa']);
    expect(JSON.stringify(pub.body)).not.toContain('coverageBp');
  });
});

describe('dental: chart, plan, procedures, sessions, lab', () => {
  it('the chart is an append-only history per tooth and rejects unknown tooth numbers', async () => {
    const c = await clinic(); const s = await seed(c);
    const t1 = await c.create('toothRecord', { patientId: s.pat.id, tooth: '16', condition: 'caries', surfaces: [{ surface: 'occlusal' }, { surface: 'mesial' }] });
    expect(t1.status).toBe(201); expect(t1.body.data.data.changedOn).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect((await c.create('toothRecord', { patientId: s.pat.id, tooth: '16', condition: 'filling' })).status).toBe(201); // the new state is a new entry
    expect((await c.create('toothRecord', { patientId: s.pat.id, tooth: '55', condition: 'healthy' })).status).toBe(201); // baby tooth
    for (const bad of ['19', '9', '00', '90']) expect((await c.create('toothRecord', { patientId: s.pat.id, tooth: bad, condition: 'healthy' })).status, bad).toBe(400);
    expect((await c.patch('toothRecord', t1.body.data.id, { condition: 'healthy' })).status).toBe(405);
    expect((await c.del('toothRecord', t1.body.data.id)).status).toBe(405);
    expect((await c.list('toothRecord', `?patientId=${s.pat.id}&tooth=16`)).body.data).toHaveLength(2);
  });
  async function plan(c: TC, s: Awaited<ReturnType<typeof seed>>) {
    const filling = (await c.create('service', { name: 'Filling', price: 40000 })).body.data;
    const clean = (await c.create('service', { name: 'Cleaning', price: 25000 })).body.data;
    const p = (await c.create('dentalPlan', { patientId: s.pat.id, doctorId: s.doc.id, title: 'Full treatment' })).body.data;
    const p1 = (await c.create('dentalProcedure', { planId: p.id, tooth: '16', serviceId: filling.id, sessionNo: 1 })).body.data;
    const p2 = (await c.create('dentalProcedure', { planId: p.id, serviceId: clean.id, sessionNo: 2, position: 200 })).body.data;
    return { filling, clean, p, p1, p2 };
  }
  it('a procedure copies the service name and price; totals follow the plan; an empty plan cannot be approved', async () => {
    const c = await clinic(); const s = await seed(c);
    const empty = (await c.create('dentalPlan', { patientId: s.pat.id, doctorId: s.doc.id, title: 'Empty' })).body.data;
    expect((await c.patch('dentalPlan', empty.id, { status: 'approved' })).body.error.code).toBe('PLAN_EMPTY');
    const { filling, p, p1 } = await plan(c, s);
    expect(p1.data).toMatchObject({ name: 'Filling', price: 40000, patientId: s.pat.id, status: 'proposed' });
    await c.patch('service', filling.id, { price: 99999 }); // later price changes never rewrite the plan
    expect((await c.get('dentalProcedure', p1.id)).body.data.data.price).toBe(40000);
    expect((await c.get('dentalPlan', p.id)).body.data.data.estimate).toBe(65000);
    expect((await c.create('dentalProcedure', { planId: p.id, tooth: '99', name: 'X', price: 1 })).status).toBe(400);
    expect((await c.create('dentalProcedure', { planId: p.id, price: 1 })).status).toBe(400); // no name, no service
    expect((await c.patch('dentalProcedure', p1.id, { status: 'in_progress' })).body.error.code).toBe('INVALID_TRANSITION'); // proposed -> in_progress is not a step
  });
  it('approval cascades to the procedures; finished work is billed ONCE onto the plan draft invoice; the plan completes itself', async () => {
    const c = await clinic(); const s = await seed(c); const { p, p1, p2 } = await plan(c, s);
    expect((await c.patch('dentalProcedure', p1.id, { status: 'approved' })).status).toBe(200);
    expect((await c.patch('dentalProcedure', p1.id, { status: 'completed' })).body.error.code).toBe('PLAN_NOT_APPROVED'); // the plan itself is not approved yet
    expect(st(await c.patch('dentalPlan', p.id, { status: 'approved' }))).toBe('approved');
    expect(st(await c.get('dentalProcedure', p2.id) as never)).toBe('approved');
    expect((await c.list('invoice')).body.data).toHaveLength(0);
    const done1 = await c.patch('dentalProcedure', p1.id, { status: 'completed' }); expect(st(done1)).toBe('completed'); expect(done1.body.data.data.invoiceId).toBeTruthy();
    let invs = (await c.list('invoice')).body.data; expect(invs).toHaveLength(1);
    expect(invs[0].data).toMatchObject({ status: 'draft', total: 40000, dentalPlanId: p.id, patientId: s.pat.id }); expect(invs[0].data.lines[0].desc).toBe('Filling (16)');
    expect(st(await c.get('dentalPlan', p.id) as never)).toBe('in_progress');
    expect((await c.get('dentalPlan', p.id)).body.data.data.doneAmount).toBe(40000);
    expect((await c.patch('dentalProcedure', p1.id, { status: 'completed' })).status).toBe(409); // completed is final: no second invoice line
    expect((await c.patch('dentalProcedure', p1.id, { price: 1 })).body.error.code).toBe('IMMUTABLE');
    await c.patch('dentalProcedure', p2.id, { status: 'completed' });
    invs = (await c.list('invoice')).body.data; expect(invs).toHaveLength(1); expect(invs[0].data).toMatchObject({ total: 65000, subtotal: 65000 }); expect(invs[0].data.lines).toHaveLength(2);
    expect(st(await c.get('dentalPlan', p.id) as never)).toBe('completed');
    expect((await c.create('dentalProcedure', { planId: p.id, name: 'Late', price: 1 })).body.error.code).toBe('PLAN_CLOSED');
  });
  it('after the invoice is issued the next finished procedure opens a new draft; cancelling a plan cancels its open procedures', async () => {
    const c = await clinic(); const s = await seed(c); const { p, p1, p2 } = await plan(c, s);
    await c.patch('dentalPlan', p.id, { status: 'approved' }); await c.patch('dentalProcedure', p1.id, { status: 'completed' });
    const first = (await c.list('invoice')).body.data[0]; await c.patch('invoice', first.id, { status: 'issued' });
    await c.patch('dentalProcedure', p2.id, { status: 'completed' });
    const invs = (await c.list('invoice')).body.data; expect(invs).toHaveLength(2); expect(invs.map((i: { data: { total: number } }) => i.data.total).sort()).toEqual([25000, 40000]);
    const c2 = await clinic('beta'); const s2 = await seed(c2); const x = await plan(c2, s2);
    expect(st(await c2.patch('dentalPlan', x.p.id, { status: 'cancelled' }))).toBe('cancelled');
    expect(st(await c2.get('dentalProcedure', x.p1.id) as never)).toBe('cancelled');
    expect((await c2.patch('dentalPlan', x.p.id, { status: 'approved' })).status).toBe(409);
  });
  it('sessions are unique per plan and number, tied to the same patient; lab orders follow draft -> sent -> received -> fitted', async () => {
    const c = await clinic(); const s = await seed(c); const { p } = await plan(c, s);
    const a = (await c.create('appointment', appt(s))).body.data; const b = (await c.create('appointment', appt({ ...s, pat: s.pat2 }, { startTime: '12:00' }))).body.data;
    expect((await c.create('dentalSession', { planId: p.id, sessionNo: 1, appointmentId: a.id, date: day(4) })).status).toBe(201);
    expect((await c.create('dentalSession', { planId: p.id, sessionNo: 1 })).status).toBe(409);
    expect((await c.create('dentalSession', { planId: p.id, sessionNo: 2, appointmentId: b.id })).body.error.code).toBe('APPOINTMENT_PATIENT_MISMATCH');
    const lab = (await c.create('dentalLabOrder', { patientId: s.pat.id, doctorId: s.doc.id, planId: p.id, tooth: '26', workType: 'crown', labName: 'Smile Lab', dueDate: day(20), cost: 30000 })).body.data;
    expect(lab.code).toBe('DL-0001'); expect(lab.data.status).toBe('draft');
    expect((await c.patch('dentalLabOrder', lab.id, { status: 'received' })).body.error.code).toBe('INVALID_TRANSITION');
    const sent = await c.patch('dentalLabOrder', lab.id, { status: 'sent' }); expect(sent.body.data.data.sentOn).toMatch(/^\d{4}-/);
    await c.patch('dentalLabOrder', lab.id, { status: 'received' }); expect(st(await c.patch('dentalLabOrder', lab.id, { status: 'fitted' }))).toBe('fitted');
    expect((await c.patch('dentalLabOrder', lab.id, { notes: 'x' })).body.error.code).toBe('IMMUTABLE');
    expect((await c.create('dentalLabOrder', { patientId: s.pat2.id, doctorId: s.doc.id, planId: p.id, workType: 'crown', labName: 'L', dueDate: day(21) })).body.error.code).toBe('PLAN_PATIENT_MISMATCH');
  });
  it('an imaging request can name the tooth and use dental modalities', async () => {
    const c = await clinic(); const s = await seed(c);
    const r = await c.create('imagingRequest', { patientId: s.pat.id, doctorId: s.doc.id, modality: 'periapical', bodyPart: 'Upper molar', tooth: '16' });
    expect(r.status).toBe(201); expect(r.body.data.data.tooth).toBe('16');
    expect((await c.create('imagingRequest', { patientId: s.pat.id, doctorId: s.doc.id, modality: 'panoramic', bodyPart: 'Jaw' })).status).toBe(201);
  });
});

describe('roles: who sees what', () => {
  it('lists the new job roles for the owner to assign', async () => {
    const c = await clinic(); const names = (await c.agent.get('/api/v1/tenant/roles')).body.data.map((r: { name: string }) => r.name);
    expect(names).toEqual(expect.arrayContaining(['doctor', 'dentist', 'receptionist', 'accountant', 'assistant', 'pharmacist', 'lab_technician', 'radiology_technician']));
  });
  it('the doctor works clinically but cannot see invoices, payments or the clinic income figures', async () => {
    const c = await clinic(); const s = await seed(c); const doc = await staffAs(c, 'doctor');
    expect((await doc.create('medicalRecord', { patientId: s.pat.id, doctorId: s.doc.id, visitDate: day(4), complaint: 'Cough' })).status).toBe(201);
    expect((await doc.list('patient')).status).toBe(200); expect((await doc.list('treatmentCase')).status).toBe(200);
    for (const e of ['invoice', 'payment', 'insuranceClaim', 'dentalPlan']) expect((await doc.list(e)).status, `doctor ${e}`).toBe(403);
    const k = await doc.kpis(); expect(k.revenueMonth).toBeUndefined(); expect(k.outstanding).toBeUndefined(); expect(k.patients).toBeDefined();
  });
  it('the dentist uses the dental modules; the receptionist cannot read or edit diagnoses', async () => {
    const c = await clinic(); const s = await seed(c); const dn = await staffAs(c, 'dentist'); const rc = await staffAs(c, 'receptionist');
    expect((await dn.create('toothRecord', { patientId: s.pat.id, tooth: '11', condition: 'crown' })).status).toBe(201);
    expect((await dn.create('dentalPlan', { patientId: s.pat.id, doctorId: s.doc.id, title: 'P' })).status).toBe(201);
    expect((await dn.list('invoice')).status).toBe(403);
    const rec = (await c.create('medicalRecord', { patientId: s.pat.id, doctorId: s.doc.id, visitDate: day(4), complaint: 'Pain', diagnosis: 'Secret' })).body.data;
    expect((await rc.list('medicalRecord')).status).toBe(403); expect((await rc.patch('medicalRecord', rec.id, { diagnosis: 'x' })).status).toBe(403);
    expect((await rc.create('appointment', appt(s))).status).toBe(201); expect((await rc.create('invoice', { patientId: s.pat.id, lines: [{ desc: 'Fee', qty: 1, unitPrice: 100 }] })).status).toBe(201);
    expect((await rc.list('toothRecord')).status).toBe(403);
  });
  it('only the accountant (or manager/owner) can decide an insurance claim', async () => {
    const c = await clinic(); const s = await seed(c); const acc = await staffAs(c, 'accountant'); const rc = await staffAs(c, 'receptionist');
    const co = (await c.create('insuranceCompany', { name: 'AXA', coverageBp: 10000 })).body.data;
    const inv = (await c.create('invoice', { patientId: s.pat.id, lines: [{ desc: 'X', qty: 1, unitPrice: 1000 }] })).body.data; await c.patch('invoice', inv.id, { status: 'issued' });
    const cl = (await c.create('insuranceClaim', { invoiceId: inv.id, companyId: co.id })).body.data;
    expect((await rc.patch('insuranceClaim', cl.id, { status: 'approved', approvedAmount: 1000 })).status).toBe(403);
    expect(st(await acc.patch('insuranceClaim', cl.id, { status: 'approved', approvedAmount: 1000 }))).toBe('approved');
  });
});

describe('tenant isolation for the new records', () => {
  it('another clinic cannot read or link to a case, plan or claim', async () => {
    const a = await clinic('alpha'); const b = await clinic('beta'); const s = await seed(a); const sb = await seed(b);
    const cs = (await a.create('treatmentCase', { patientId: s.pat.id, title: 'Private' })).body.data;
    expect((await b.get('treatmentCase', cs.id)).status).toBe(404);
    expect((await b.create('appointment', appt(sb, { caseId: cs.id }))).status).toBe(400);
    expect((await b.list('treatmentCase')).body.data).toHaveLength(0);
  });
});
