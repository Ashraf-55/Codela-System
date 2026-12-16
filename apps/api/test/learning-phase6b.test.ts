import { describe, it, expect } from 'vitest';
import request from 'supertest';
import { createDb, seedPlatform } from '@codela/db';
import { createApp } from '../src/app';
import { tenantClient, type TC } from './_helpers';

// Phase 6, batch 2 (plan 7.4): teacher pay and its approval cycle, fee structures / discounts / refunds / arrears / receipts, question bank and
// exam builder, grade-change log, early warning, and the guardian and teacher portals.
const PW = 'Str0ng-Pass!1';
function build() { const db = createDb(':memory:'); seedPlatform(db); return createApp({ db, secureCookies: false, authRateLimitMax: 1000, publicFormRateLimitMax: 1000, rootDomain: 'codela.test', portalEmailVerification: false }); }
const host = (slug: string) => `${slug}.codela.test`;
async function portal(app: ReturnType<typeof build>, slug: string, email: string, name: string) {
  const agent = request.agent(app); const r = await agent.post('/api/v1/public/portal/register').set('Host', host(slug)).send({ name, email, password: PW }); expect(r.status).toBe(201);
  const csrf = r.body.data.csrfToken as string; const u = (p: string) => `/api/v1/public/portal/learning${p}`;
  return { get: (p: string) => agent.get(u(p)).set('Host', host(slug)), post: (p: string, b: object = {}) => agent.post(u(p)).set('Host', host(slug)).set('x-csrf-token', csrf).send(b) };
}
const plusDays = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);
const wk = (d: string) => new Date(`${d}T00:00:00Z`).getUTCDay();
const nextSat = (min = 10) => { let n = min; while (wk(plusDays(n)) !== 6) n++; return plusDays(n); };

async function seed(c: TC) {
  const cat = (await c.create('category', { name: 'Secondary' })).body.data; const mona = (await c.create('instructor', { name: 'Mona', email: 'mona@x.test' })).body.data; const omar = (await c.create('instructor', { name: 'Omar', email: 'omar@x.test' })).body.data;
  const course = (await c.create('course', { title: 'Math', categoryId: cat.id, instructorId: mona.id, price: 0, level: 'beginner' })).body.data; await c.create('lesson', { courseId: course.id, title: 'L1', position: 1 }); await c.patch('course', course.id, { status: 'published' });
  const stage = (await c.create('stage', { name: 'Secondary' })).body.data; const grade = (await c.create('gradeLevel', { stageId: stage.id, name: 'Third year' })).body.data; const subject = (await c.create('subject', { name: 'Math', gradeLevelId: grade.id })).body.data;
  const hall = (await c.create('room', { name: 'Hall 1', capacity: 30 })).body.data;
  const mk = async (name: string, email: string) => { const s = (await c.create('student', { name, email, gradeLevelId: grade.id })).body.data; await c.create('enrollment', { studentId: s.id, courseId: course.id }); return s; };
  const ali = await mk('Ali', 'ali@x.test'); const sara = await mk('Sara', 'sara@x.test');
  const g1 = (await c.create('studentGroup', { name: 'Group A', courseId: course.id, instructorId: mona.id, gradeLevelId: grade.id, subjectId: subject.id, roomId: hall.id })).body.data;
  for (const s of [ali, sara]) await c.create('groupMember', { groupId: g1.id, studentId: s.id });
  return { mona, omar, course, grade, subject, hall, ali, sara, g1 };
}
type X = Awaited<ReturnType<typeof seed>>;
const klass = (x: X, date: string, over: object = {}) => ({ kind: 'group', groupId: x.g1.id, instructorId: x.mona.id, roomId: x.hall.id, date, startTime: '10:00', durationMin: 60, ...over });
async function heldClass(c: TC, x: X, date: string, present: string[], absent: string[] = []) {
  const k = (await c.create('classSession', klass(x, date))).body.data; for (const id of present) await c.create('classAttendance', { classSessionId: k.id, studentId: id, status: 'present' });
  for (const id of absent) await c.create('classAttendance', { classSessionId: k.id, studentId: id, status: 'absent' }); expect((await c.patch('classSession', k.id, { status: 'held' })).status).toBe(200); return k;
}

describe('teacher pay', () => {
  it('works out pay from held classes and who came, pays each class once, and follows the cycle calculated -> reviewed -> approved -> paid', async () => {
    const c = await tenantClient(build(), 'alpha', 'learning'); const x = await seed(c); const S = nextSat(); const S2 = plusDays(Number(new Date(`${S}T00:00:00Z`)) / 86_400_000 - Date.now() / 86_400_000 + 7);
    void S2; const d1 = S, d2 = new Date(Date.parse(`${S}T00:00:00Z`) + 7 * 86_400_000).toISOString().slice(0, 10);
    const payout = (over: object = {}) => c.create('teacherPayout', { instructorId: x.mona.id, fromDate: d1, toDate: d2, ...over });
    expect((await payout()).body.error.code).toBe('NO_PAY_RULE'); expect((await c.create('teacherPayRule', { instructorId: x.mona.id })).status).toBe(400);
    await c.create('teacherPayRule', { instructorId: x.mona.id, perClass: 10000, perAttendee: 1000, salary: 5000 });
    await heldClass(c, x, d1, [x.ali.id, x.sara.id]); await heldClass(c, x, d2, [x.ali.id], [x.sara.id]);
    const p = (await payout()).body.data; expect(p.data).toMatchObject({ classCount: 2, attendeeCount: 3, classAmount: 20000, attendeeAmount: 3000, salaryAmount: 5000, total: 28000, status: 'calculated' });
    expect((await c.patch('teacherPayout', p.id, { bonus: 2000, deduction: 500 })).body.data.data.total).toBe(29500); expect((await c.patch('teacherPayout', p.id, { deduction: 99999 })).status).toBe(400);
    expect((await c.patch('teacherPayout', p.id, { status: 'approved' })).body.error.code).toBe('INVALID_TRANSITION');
    expect((await c.patch('teacherPayout', p.id, { status: 'reviewed' })).status).toBe(200); expect((await c.patch('teacherPayout', p.id, { bonus: 0 })).body.error.code).toBe('IMMUTABLE');
    expect((await c.get('teacherPayout', p.id)).body.data.data.reviewedAt).toBeTruthy(); expect((await c.patch('teacherPayout', p.id, { status: 'approved' })).status).toBe(200);
    expect((await c.kpis()).payoutsToPay).toBe(29500); expect((await c.patch('teacherPayout', p.id, { status: 'paid' })).status).toBe(400); // how it was paid is needed
    expect((await c.patch('teacherPayout', p.id, { status: 'paid', payMethod: 'cash' })).status).toBe(200); expect((await c.patch('teacherPayout', p.id, { status: 'cancelled' })).status).not.toBe(200); // paid is final
    const again = (await payout()).body.data; expect(again.data).toMatchObject({ classCount: 0, total: 5000 }); // the two classes are already paid
    expect((await c.patch('teacherPayout', again.id, { status: 'cancelled' })).status).toBe(200);
  });
  it('a percentage of the fees collected from the teacher\'s students (less refunds) is added, and the same dates cannot share fees twice', async () => {
    const c = await tenantClient(build(), 'alpha', 'learning'); const x = await seed(c); const from = plusDays(-1), to = plusDays(1);
    await c.create('teacherPayRule', { instructorId: x.mona.id, percentBp: 2000 });
    const inv = (await c.create('feeInvoice', { title: 'Fees', studentId: x.ali.id, lines: [{ description: 'Fees', amount: 50000 }] })).body.data; const pay = (await c.create('feePayment', { invoiceId: inv.id, amount: 50000, method: 'cash' })).body.data;
    await c.create('feeRefund', { paymentId: pay.id, amount: 10000, reason: 'x' });
    const p = (await c.create('teacherPayout', { instructorId: x.mona.id, fromDate: from, toDate: to })).body.data; expect(p.data).toMatchObject({ feeShareAmount: 8000, total: 8000 }); // 20% of 40000
    expect((await c.create('teacherPayout', { instructorId: x.mona.id, fromDate: plusDays(0), toDate: plusDays(2) })).body.error.code).toBe('PERIOD_OVERLAP');
    expect((await c.create('teacherPayout', { instructorId: x.omar.id, fromDate: from, toDate: to })).body.error.code).toBe('NO_PAY_RULE');
  });
  it('cancelling a payout frees its classes; a period with nothing held and no salary is refused', async () => {
    const c = await tenantClient(build(), 'alpha', 'learning'); const x = await seed(c); const d = nextSat(); await c.create('teacherPayRule', { instructorId: x.mona.id, perClass: 10000 });
    const mk = () => c.create('teacherPayout', { instructorId: x.mona.id, fromDate: d, toDate: d }); expect((await mk()).body.error.code).toBe('NOTHING_TO_PAY');
    await heldClass(c, x, d, [x.ali.id]); const a = (await mk()).body.data; expect(a.data.total).toBe(10000); expect((await mk()).body.error.code).toBe('NOTHING_TO_PAY');
    await c.patch('teacherPayout', a.id, { status: 'cancelled' }); expect((await mk()).body.data.data.total).toBe(10000);
  });
});

describe('fees: structures, discounts, refunds, arrears, receipts', () => {
  it('an invoice can come from a fee structure and a discount rule; refunds re-open it and never exceed the payment', async () => {
    const c = await tenantClient(build(), 'alpha', 'learning'); const x = await seed(c);
    const fs = (await c.create('feeStructure', { name: 'Third year monthly', gradeLevelId: x.grade.id, lines: [{ description: 'Tuition', amount: 90000 }, { description: 'Books', amount: 10000 }] })).body.data;
    expect((await c.create('feeInvoice', { title: 'Fees', studentId: x.ali.id })).status).toBe(400); expect((await c.create('feeDiscountRule', { name: 'Bad', kind: 'percent' })).status).toBe(400);
    const sib = (await c.create('feeDiscountRule', { name: 'Siblings 10%', kind: 'percent', percentBp: 1000 })).body.data;
    const inv = (await c.create('feeInvoice', { title: 'Fees', studentId: x.ali.id, structureId: fs.id, discountRuleId: sib.id, discount: 500 })).body.data; expect(inv.data).toMatchObject({ subtotal: 100000, discount: 10500, total: 89500, dueAmount: 89500 });
    const pay = (await c.create('feePayment', { invoiceId: inv.id, amount: 50000, method: 'cash' })).body.data;
    const refund = (amount: number) => c.create('feeRefund', { paymentId: pay.id, amount, reason: 'left the group' });
    expect((await refund(50001)).body.error.code).toBe('REFUND_TOO_MUCH'); expect((await refund(20000)).status).toBe(201);
    expect((await c.get('feeInvoice', inv.id)).body.data.data).toMatchObject({ paidAmount: 30000, dueAmount: 59500, status: 'partial' });
    expect((await refund(30001)).body.error.code).toBe('REFUND_TOO_MUCH'); expect((await refund(30000)).status).toBe(201); expect((await c.get('feeInvoice', inv.id)).body.data.data).toMatchObject({ paidAmount: 0, status: 'unpaid' });
    expect((await c.kpis()).feeRefundsMonth).toBe(50000); const rid = (await c.list('feeRefund')).body.data[0].id; expect((await c.patch('feeRefund', rid, { amount: 1 })).status).not.toBe(200);
  });
  it('arrears list only overdue unpaid invoices with the guardian to call; the receipt page is printable and safe', async () => {
    const c = await tenantClient(build(), 'alpha', 'learning'); const x = await seed(c);
    const g = (await c.create('guardian', { name: 'Hassan <b>', phone: '01001234567' })).body.data; await c.create('guardianLink', { guardianId: g.id, studentId: x.ali.id, primary: true });
    const old = (await c.create('feeInvoice', { title: 'Fees', studentId: x.ali.id, dueDate: plusDays(-10), lines: [{ description: 'Fees', amount: 5000 }] })).body.data; await c.create('feeInvoice', { title: 'Fees', studentId: x.sara.id, dueDate: plusDays(10), lines: [{ description: 'Fees', amount: 5000 }] });
    const a = (await c.agent.get('/api/v1/tenant/learn/arrears')).body.data; expect(a.count).toBe(1); expect(a.rows[0]).toMatchObject({ student: 'Ali', daysLate: 10, dueAmount: 5000 }); expect(a.rows[0].contacts[0].phone).toBeTruthy();
    const pay = (await c.create('feePayment', { invoiceId: old.id, amount: 2000, method: 'cash' })).body.data;
    const h = await c.agent.get(`/api/v1/tenant/learn/receipt/${pay.id}`); expect(h.status).toBe(200); expect(h.headers['content-type']).toContain('html'); expect(h.text).toContain(pay.code); expect(h.text).toContain('dir="rtl"');
    expect((await c.agent.get(`/api/v1/tenant/learn/receipt/${pay.id}?lang=en`)).text).toContain('Payment receipt'); expect((await c.agent.get(`/api/v1/tenant/learn/receipt/${x.ali.id}`)).status).toBe(404);
    await c.create('centerExpense', { category: 'rent', amount: 7000 }); expect((await c.kpis()).centerExpensesMonth).toBe(7000);
  });
});

describe('question bank and exam builder, grade log', () => {
  it('builds an exam from the bank by difficulty; the exam keeps copies; a short bank is refused', async () => {
    const c = await tenantClient(build(), 'alpha', 'learning'); const x = await seed(c);
    const q = (difficulty: string, text: string) => c.create('bankQuestion', { subjectId: x.subject.id, difficulty, text, options: [{ text: 'a' }, { text: 'b' }], correctIndex: 1 });
    for (const [d, t] of [['easy', 'E1'], ['easy', 'E2'], ['easy', 'E3'], ['hard', 'H1'], ['hard', 'H2']]) expect((await q(d, t)).status).toBe(201);
    expect((await c.create('bankQuestion', { text: 'x', options: [{ text: 'a' }], correctIndex: 0 })).status).toBe(400);
    const gen = (over: object) => c.create('generatedExam', { courseId: x.course.id, title: 'Quiz 1', subjectId: x.subject.id, ...over });
    expect((await gen({ easy: 4 })).body.error.code).toBe('NOT_ENOUGH_QUESTIONS'); expect((await gen({})).status).toBe(400);
    const g = (await gen({ easy: 2, hard: 1, passScore: 70 })).body.data; expect(g.data.questionCount).toBe(3); const ex = (await c.get('exam', g.data.examId)).body.data.data; expect(ex).toMatchObject({ title: 'Quiz 1', passScore: 70 });
    const qs = (await c.list('question', `?examId=${g.data.examId}`)).body.data; expect(qs).toHaveLength(3); expect(qs.filter((r: { data: { text: string } }) => r.data.text.startsWith('H'))).toHaveLength(1);
    const used = (await c.list('bankQuestion', '?pageSize=50')).body.data.filter((r: { data: { usedCount: number } }) => r.data.usedCount === 1); expect(used).toHaveLength(3);
  });
  it('every change of a score is logged and the log cannot be edited', async () => {
    const c = await tenantClient(build(), 'alpha', 'learning'); const x = await seed(c); const enr = (await c.list('enrollment')).body.data.find((e: { data: { studentId: string } }) => e.data.studentId === x.ali.id);
    const a = (await c.create('assignment', { courseId: x.course.id, title: 'HW1', maxScore: 100 })).body.data; const s = await c.create('submission', { assignmentId: a.id, enrollmentId: enr.id, answerText: 'done' }); expect(s.status).toBe(201);
    expect((await c.patch('submission', s.body.data.id, { score: 70 })).status).toBe(200); expect((await c.patch('submission', s.body.data.id, { score: 85 })).status).toBe(200);
    const log = (await c.list('gradeLog', `?submissionId=${s.body.data.id}`)).body.data; expect(log).toHaveLength(2); expect(log.map((l: { data: { newScore: number } }) => l.data.newScore).sort()).toEqual([70, 85]); expect(log.find((l: { data: { newScore: number } }) => l.data.newScore === 85).data.oldScore).toBe(70);
    expect((await c.patch('gradeLog', log[0].id, { newScore: 1 })).status).not.toBe(200);
  });
});

describe('early warning', () => {
  it('flags a student with repeated absences and overdue fees, and nobody else', async () => {
    const c = await tenantClient(build(), 'alpha', 'learning'); const x = await seed(c); const d = nextSat();
    for (let i = 0; i < 3; i++) { const k = (await c.create('classSession', klass(x, new Date(Date.parse(`${d}T00:00:00Z`) + i * 7 * 86_400_000).toISOString().slice(0, 10)))).body.data; await c.create('classAttendance', { classSessionId: k.id, studentId: x.ali.id, status: 'absent' }); await c.create('classAttendance', { classSessionId: k.id, studentId: x.sara.id, status: 'present' }); }
    await c.create('feeInvoice', { title: 'Fees', studentId: x.ali.id, dueDate: plusDays(-5), lines: [{ description: 'Fees', amount: 1000 }] });
    const w = (await c.agent.get('/api/v1/tenant/learn/early-warning?days=90')).body.data; expect(w.rows).toHaveLength(1);
    expect(w.rows[0]).toMatchObject({ student: 'Ali', absences: 3, overdue: 1000, level: 'high' }); expect(w.rows[0].reasons).toEqual(expect.arrayContaining(['absences', 'overdue_fees']));
  });
});

describe('guardian portal', () => {
  it('a guardian sees only linked children, and details only after consent', async () => {
    const app = build(); const c = await tenantClient(app, 'alpha', 'learning'); const x = await seed(c);
    const g = (await c.create('guardian', { name: 'Hassan', phone: '01001234567', email: 'hassan@x.test' })).body.data; await c.create('guardianLink', { guardianId: g.id, studentId: x.ali.id, relation: 'father', primary: true });
    await c.create('feeInvoice', { title: 'Fees', studentId: x.ali.id, dueDate: plusDays(5), lines: [{ description: 'Fees', amount: 8000 }] });
    const k = await portal(app, 'alpha', 'hassan@x.test', 'Hassan'); const kids = (await k.get('/guardian/children')).body.data; expect(kids.children).toHaveLength(1); expect(kids.children[0]).toMatchObject({ name: 'Ali', consent: false });
    expect((await k.get(`/guardian/children/${x.ali.id}`)).body.error.code).toBe('CONSENT_REQUIRED'); expect((await k.get(`/guardian/children/${x.sara.id}`)).status).toBe(404);
    expect((await k.post(`/guardian/children/${x.ali.id}/consent`, { consent: true })).body.data.consentAt).toBeTruthy();
    const d = (await k.get(`/guardian/children/${x.ali.id}`)).body.data; expect(d.student.name).toBe('Ali'); expect(d.fees.due).toBe(8000); expect(JSON.stringify(d)).not.toContain('Sara');
    expect((await k.post(`/guardian/children/${x.sara.id}/consent`, { consent: true })).status).toBe(404);
    const other = await portal(app, 'alpha', 'nobody@x.test', 'Nobody'); expect((await other.get('/guardian/children')).status).toBe(404);
  });
});

describe('teacher portal', () => {
  it('a teacher gets only their own classes, groups and pay, and can take attendance for their own classes only', async () => {
    const app = build(); const c = await tenantClient(app, 'alpha', 'learning'); const x = await seed(c); const d = nextSat(); await c.create('teacherPayRule', { instructorId: x.mona.id, perClass: 10000 });
    const mine = (await c.create('classSession', klass(x, d))).body.data; const theirs = (await c.create('classSession', klass(x, d, { instructorId: x.omar.id, groupId: undefined, kind: 'individual', studentId: x.sara.id, startTime: '14:00' }))).body.data;
    const t = await portal(app, 'alpha', 'mona@x.test', 'Mona'); const sch = (await t.get(`/teacher/schedule?from=${d}&to=${d}`)).body.data; expect(sch).toHaveLength(1); expect(sch[0]).toMatchObject({ id: mine.id, group: 'Group A' });
    expect((await t.get('/teacher/groups')).body.data[0].students.map((s: { name: string }) => s.name).sort()).toEqual(['Ali', 'Sara']);
    expect((await t.post(`/teacher/classes/${theirs.id}/attendance`, { studentId: x.sara.id, status: 'present' })).status).toBe(404);
    expect((await t.post(`/teacher/classes/${mine.id}/attendance`, { studentId: x.ali.id, status: 'present' })).status).toBe(201); expect((await t.post(`/teacher/classes/${mine.id}/attendance`, { studentId: x.ali.id, status: 'absent' })).status).toBe(200); // a second mark corrects the first
    expect((await t.get(`/teacher/schedule?from=${d}&to=${d}`)).body.data[0].attendance).toEqual({ [x.ali.id]: 'absent' });
    expect((await t.post(`/teacher/classes/${mine.id}/held`)).body.error.code).toBe('NOT_YET'); expect((await t.get('/teacher/payouts')).body.data).toEqual([]);
    const student = await portal(app, 'alpha', 'ali@x.test', 'Ali'); expect((await student.get('/teacher/schedule')).status).toBe(404);
  });
});

describe('automatic notices and child-data protection', () => {
  it('reminds, reports absences and overdue fees only to consenting guardians, once, with the child first name only; old ones are scrubbed', async () => {
    const { queueLearningNotices, scrubOldLearningNotices } = await import('../src/learning-notices');
    const { notificationOutbox } = await import('@codela/db');
    const db = createDb(':memory:'); seedPlatform(db); const app = createApp({ db, secureCookies: false, authRateLimitMax: 1000, publicFormRateLimitMax: 1000, rootDomain: 'codela.test', portalEmailVerification: false });
    const c = await tenantClient(app, 'alpha', 'learning'); const x = await seed(c);
    const mkG = async (name: string, email: string, student: string, consent: boolean) => { const g = (await c.create('guardian', { name, phone: consent ? '01001234567' : '01101234567', email })).body.data; expect((await c.create('guardianLink', { guardianId: g.id, studentId: student, primary: true, consent })).status).toBe(201); };
    await mkG('Hassan', 'h@x.test', x.ali.id, true); await mkG('Nadia', 'n@x.test', x.sara.id, false);
    const tomorrow = plusDays(1); const k = (await c.create('classSession', klass(x, tomorrow))).body.data; void k;
    const past = (await c.create('classSession', klass(x, new Date().toISOString().slice(0, 10), { startTime: '16:00' }))).body.data; await c.create('classAttendance', { classSessionId: past.id, studentId: x.ali.id, status: 'absent' });
    await c.create('feeInvoice', { title: 'Fees', studentId: x.ali.id, dueDate: plusDays(-3), lines: [{ description: 'Fees', amount: 9900 }] });
    const n = queueLearningNotices(db); expect(n).toBe(3);
    const rows = db.select().from(notificationOutbox).all(); expect(rows.map((r) => r.toAddr)).toEqual(['h@x.test', 'h@x.test', 'h@x.test']); // Sara's guardian has not consented
    expect(rows.map((r) => r.template).sort()).toEqual(['absence_notice', 'class_reminder', 'fee_overdue']); const text = JSON.stringify(rows.map((r) => r.payload)); expect(text).toContain('Ali'); expect(text).not.toContain('Sara'); expect(text).not.toContain('9900'); expect(text).not.toContain('Mona');
    expect(queueLearningNotices(db)).toBe(0); // never twice
    expect(scrubOldLearningNotices(db, new Date(Date.now() + 100 * 86_400_000))).toBe(3); expect(JSON.stringify(db.select().from(notificationOutbox).all().map((r) => r.payload))).not.toContain('Ali');
  });
});

describe('repeats, series changes, branches, invoice link', () => {
  it('repeats daily or monthly; one change can be applied to the rest of the series, all or nothing', async () => {
    const c = await tenantClient(build(), 'alpha', 'learning'); const x = await seed(c); const d = nextSat();
    const daily = await c.create('classSession', klass(x, d, { repeatWeeks: 3, repeatEvery: 'daily' })); expect(daily.status).toBe(201);
    const ds = (await c.list('classSession', `?seriesId=${daily.body.data.id}&pageSize=50`)).body.data.map((r: { data: { date: string } }) => r.data.date).sort(); expect(ds).toHaveLength(4);
    expect(new Date(`${ds[3]}T00:00:00Z`).getTime() - new Date(`${ds[0]}T00:00:00Z`).getTime()).toBe(3 * 86_400_000);
    const m = await c.create('classSession', klass(x, '2027-01-31', { startTime: '15:00', repeatWeeks: 2, repeatEvery: 'monthly' })); expect(m.status).toBe(201);
    expect((await c.list('classSession', `?seriesId=${m.body.data.id}&pageSize=50`)).body.data.map((r: { data: { date: string } }) => r.data.date).sort()).toEqual(['2027-01-31', '2027-02-28', '2027-03-31']);
    const first = ds[0]; const head = (await c.list('classSession', `?seriesId=${daily.body.data.id}&pageSize=50`)).body.data.find((r: { data: { date: string } }) => r.data.date === first);
    expect((await c.patch('classSession', head.id, { startTime: '12:00', applyToSeries: true })).status).toBe(200);
    expect((await c.list('classSession', `?seriesId=${daily.body.data.id}&pageSize=50`)).body.data.every((r: { data: { startTime: string } }) => r.data.startTime === '12:00')).toBe(true);
    await c.create('classSession', klass(x, ds[2], { instructorId: x.omar.id, startTime: '13:00', kind: 'group', groupId: x.g1.id })).then(() => 0); // clashes with the group on that day if moved to 13:00
    const r = await c.patch('classSession', head.id, { startTime: '13:00', applyToSeries: true }); expect(r.body.error.code).toBe('SERIES_CONFLICT');
    expect((await c.get('classSession', head.id)).body.data.data.startTime).toBe('12:00');
  });
  it('a class takes the branch of its room; an invoice can be tied to an enrollment of the same student', async () => {
    const c = await tenantClient(build(), 'alpha', 'learning'); const x = await seed(c); const b = (await c.create('branch', { name: 'Nasr City' })).body.data;
    const room = (await c.create('room', { name: 'Hall 2', capacity: 20, branchId: b.id })).body.data; const k = (await c.create('classSession', klass(x, nextSat(), { roomId: room.id }))).body.data;
    expect((await c.get('classSession', k.id)).body.data.data.branchId).toBe(b.id);
    const enr = (await c.list('enrollment')).body.data.find((e: { data: { studentId: string } }) => e.data.studentId === x.ali.id);
    expect((await c.create('feeInvoice', { title: 'F', studentId: x.sara.id, enrollmentId: enr.id, lines: [{ description: 'x', amount: 100 }] })).status).toBe(400);
    expect((await c.create('feeInvoice', { title: 'F', studentId: x.ali.id, enrollmentId: enr.id, lines: [{ description: 'x', amount: 100 }] })).status).toBe(201);
  });
});
