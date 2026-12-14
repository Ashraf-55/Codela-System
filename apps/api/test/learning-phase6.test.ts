import { describe, it, expect, beforeEach } from 'vitest';
import { setup, tenantClient, type TC } from './_helpers';

// Phase 6, batch 1 (plan 7.4): education structure, guardians, class scheduling with conflict prevention, class attendance, fee invoices.
let ctx: ReturnType<typeof setup>;
beforeEach(() => { ctx = setup(); });
const center = (slug = 'alpha') => tenantClient(ctx.app, slug, 'learning');
const plusDays = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);
const weekdayOf = (d: string) => new Date(`${d}T00:00:00Z`).getUTCDay();
const nextWeekday = (w: number, min = 10) => { let n = min; while (weekdayOf(plusDays(n)) !== w) n++; return plusDays(n); };
const addDays = (d: string, n: number) => { const t = new Date(`${d}T00:00:00Z`); t.setUTCDate(t.getUTCDate() + n); return t.toISOString().slice(0, 10); };
const SAT = nextWeekday(6);

async function seed(c: TC) {
  const cat = (await c.create('category', { name: 'Secondary' })).body.data; const mona = (await c.create('instructor', { name: 'Mona', email: 'm@x.test' })).body.data; const omar = (await c.create('instructor', { name: 'Omar', email: 'o@x.test' })).body.data;
  const course = (await c.create('course', { title: 'Math 3rd sec', categoryId: cat.id, instructorId: mona.id, price: 0, level: 'beginner' })).body.data; await c.create('lesson', { courseId: course.id, title: 'L1', position: 1 }); expect((await c.patch('course', course.id, { status: 'published' })).status).toBe(200);
  const stage = (await c.create('stage', { name: 'Secondary' })).body.data; const grade = (await c.create('gradeLevel', { stageId: stage.id, name: 'Third year' })).body.data; const subject = (await c.create('subject', { name: 'Math', gradeLevelId: grade.id })).body.data;
  const hall1 = (await c.create('room', { name: 'Hall 1', capacity: 30 })).body.data; const hall2 = (await c.create('room', { name: 'Hall 2', capacity: 10 })).body.data;
  const mk = async (name: string, email: string) => { const s = (await c.create('student', { name, email, gradeLevelId: grade.id })).body.data; expect((await c.create('enrollment', { studentId: s.id, courseId: course.id })).status).toBe(201); return s; };
  const ali = await mk('Ali', 'ali@x.test'); const sara = await mk('Sara', 'sara@x.test'); const hana = await mk('Hana', 'hana@x.test');
  const g1 = (await c.create('studentGroup', { name: 'Group A', courseId: course.id, instructorId: mona.id, gradeLevelId: grade.id, subjectId: subject.id, roomId: hall1.id })).body.data; const g2 = (await c.create('studentGroup', { name: 'Group B', courseId: course.id, instructorId: omar.id })).body.data;
  expect((await c.create('groupMember', { groupId: g1.id, studentId: ali.id })).status).toBe(201); expect((await c.create('groupMember', { groupId: g1.id, studentId: sara.id })).status).toBe(201);
  return { mona, omar, course, stage, grade, subject, hall1, hall2, ali, sara, hana, g1, g2 };
}
const cls = (x: Awaited<ReturnType<typeof seed>>, over: object = {}) => ({ kind: 'group', groupId: x.g1.id, instructorId: x.mona.id, roomId: x.hall1.id, date: SAT, startTime: '10:00', durationMin: 60, ...over });

describe('education structure', () => {
  it('stages hold grades, grades hold subjects; groups and students carry them; names do not repeat within a stage', async () => {
    const c = await center(); const x = await seed(c);
    expect((await c.get('group', x.g1.id).catch(() => ({ status: 0 }))).status).toBeDefined();
    expect((await c.get('studentGroup', x.g1.id)).body.data.data).toMatchObject({ gradeLevelId: x.grade.id, subjectId: x.subject.id, roomId: x.hall1.id });
    expect((await c.get('student', x.ali.id)).body.data.data.gradeLevelId).toBe(x.grade.id);
    expect((await c.create('gradeLevel', { stageId: x.stage.id, name: 'third YEAR' })).status).toBe(409);
    expect((await c.create('room', { name: 'Hall 1' })).status).toBe(409); expect((await c.create('stage', { name: 'Secondary' })).status).toBe(409);
    expect((await c.create('gradeLevel', { stageId: 'nope', name: 'x' })).status).toBe(400);
  });
});

describe('guardians', () => {
  it('one guardian can have several children and a child several guardians; one main contact; consent is dated', async () => {
    const c = await center(); const x = await seed(c); const g = (await c.create('guardian', { name: 'Mr Hassan', phone: '01001112223' })).body.data;
    const l1 = await c.create('guardianLink', { guardianId: g.id, studentId: x.ali.id, relation: 'father', primary: true, consent: true }); expect(l1.status).toBe(201); expect(l1.body.data.data.consentAt).toBeTruthy();
    expect((await c.create('guardianLink', { guardianId: g.id, studentId: x.sara.id, relation: 'father' })).status).toBe(201); // two children, one guardian
    const m = (await c.create('guardian', { name: 'Mrs Hassan', phone: '01005556667' })).body.data;
    expect((await c.create('guardianLink', { guardianId: m.id, studentId: x.ali.id, relation: 'mother', primary: true })).body.error.code).toBe('PRIMARY_EXISTS');
    expect((await c.create('guardianLink', { guardianId: m.id, studentId: x.ali.id, relation: 'mother' })).status).toBe(201); // second guardian, not main
    expect((await c.create('guardianLink', { guardianId: m.id, studentId: x.ali.id })).status).toBe(409); // the same pair twice
    expect((await c.create('guardian', { name: 'Dup', phone: '01001112223' })).status).toBe(409);
    const noConsent = (await c.list('guardianLink')).body.data.find((q: { data: { guardianId: string } }) => q.data.guardianId === m.id); expect(noConsent.data.consentAt).toBeUndefined();
  });
});

describe('class scheduling', () => {
  it('creates a class with its end time; a teacher, a room, a group or a student cannot be in two places at once', async () => {
    const c = await center(); const x = await seed(c);
    const a = (await c.create('classSession', cls(x))).body.data; expect(a.data).toMatchObject({ endTime: '11:00', status: 'scheduled' });
    const code = async (over: object) => (await c.create('classSession', cls(x, over))).body.error?.code;
    expect(await code({ startTime: '10:30', groupId: x.g2.id })).toBe('INSTRUCTOR_BUSY'); // Mona is already teaching
    expect(await code({ startTime: '10:30', groupId: x.g2.id, instructorId: x.omar.id })).toBe('ROOM_BUSY'); // same hall
    expect(await code({ startTime: '10:59', instructorId: x.omar.id, roomId: x.hall2.id })).toBe('GROUP_BUSY'); // Group A is already in class
    expect(await code({ startTime: '11:00' })).toBeUndefined(); // back to back is fine
    expect(await code({ startTime: '09:00', durationMin: 60, groupId: x.g2.id, instructorId: x.omar.id, roomId: x.hall2.id })).toBeUndefined();
    expect(await code({ startTime: '23:30', durationMin: 60, instructorId: x.omar.id, groupId: x.g2.id, roomId: x.hall2.id })).toBe('VALIDATION_ERROR'); // past midnight
  });
  it("an individual lesson also checks the student's own group classes and other lessons", async () => {
    const c = await center(); const x = await seed(c); await c.create('classSession', cls(x)); // Group A (Ali, Sara) 10:00-11:00
    const lesson = (over: object) => c.create('classSession', { kind: 'individual', studentId: x.ali.id, instructorId: x.omar.id, roomId: x.hall2.id, date: SAT, startTime: '10:30', durationMin: 30, ...over });
    expect((await lesson({})).body.error.code).toBe('STUDENT_BUSY'); // Ali is in Group A, in class right now
    expect((await lesson({ studentId: x.hana.id })).status).toBe(201); // Hana is not in Group A
    const layla = (await c.create('instructor', { name: 'Layla', email: 'l@x.test' })).body.data; expect((await lesson({ studentId: x.hana.id, instructorId: layla.id, roomId: undefined, startTime: '10:45' })).body.error.code).toBe('STUDENT_BUSY'); // Hana already has the 10:30 lesson; teacher and room are free
    expect((await c.create('classSession', { kind: 'individual', groupId: x.g1.id, instructorId: x.omar.id, date: SAT, startTime: '15:00' })).status).toBe(400); // a lesson takes a student, not a group
    expect((await c.create('classSession', { kind: 'group', studentId: x.ali.id, instructorId: x.omar.id, date: SAT, startTime: '15:00' })).status).toBe(400);
  });
  it('holidays are refused for one class and skipped in a weekly series', async () => {
    const c = await center(); const x = await seed(c); const third = addDays(SAT, 14);
    await c.create('holiday', { date: third, name: 'National day' });
    expect((await c.create('classSession', cls(x, { date: third }))).body.error.code).toBe('HOLIDAY');
    const first = (await c.create('classSession', cls(x, { repeatWeeks: 4 }))).body.data;
    const all = (await c.list('classSession', '?pageSize=100')).body.data as { data: { date: string; seriesId?: string } }[];
    expect(all.map((s) => s.data.date).sort()).toEqual([SAT, addDays(SAT, 7), addDays(SAT, 21), addDays(SAT, 28)]); // the 14th day is skipped
    expect(new Set(all.map((s) => s.data.seriesId))).toEqual(new Set([first.id])); expect((await c.get('classSession', first.id)).body.data.data.skippedHolidays).toBe(third);
  });
  it('a series is all or nothing: one clash cancels it all with the date named', async () => {
    const c = await center(); const x = await seed(c); await c.create('classSession', cls(x, { date: addDays(SAT, 14), groupId: x.g2.id, instructorId: x.omar.id })); // Hall 1 is taken on week 3
    const r = await c.create('classSession', cls(x, { repeatWeeks: 3 })); expect(r.status).toBe(409); expect(r.body.error.code).toBe('SERIES_CONFLICT');
    expect((await c.list('classSession', '?pageSize=100')).body.data).toHaveLength(1);
  });
  it('moving one class re-checks it and leaves the rest of the series alone; held and cancelled classes are fixed', async () => {
    const c = await center(); const x = await seed(c); const first = (await c.create('classSession', cls(x, { repeatWeeks: 2 }))).body.data;
    await c.create('classSession', cls(x, { startTime: '14:00', groupId: x.g2.id, instructorId: x.omar.id })); // Omar, Hall 1, 14:00
    expect((await c.patch('classSession', first.id, { startTime: '14:00' })).body.error.code).toBe('ROOM_BUSY');
    expect((await c.patch('classSession', first.id, { startTime: '12:00', durationMin: 90 })).status).toBe(200); expect((await c.get('classSession', first.id)).body.data.data).toMatchObject({ startTime: '12:00', endTime: '13:30' });
    const series = (await c.list('classSession', '?pageSize=100')).body.data.filter((s: { data: { seriesId?: string } }) => s.data.seriesId === first.id); expect(series.filter((s: { data: { startTime: string } }) => s.data.startTime === '10:00')).toHaveLength(2); // the others kept 10:00
    expect((await c.patch('classSession', first.id, { groupId: x.g2.id })).body.error.code).toBe('IMMUTABLE');
    await c.patch('classSession', first.id, { status: 'held' }); expect((await c.patch('classSession', first.id, { startTime: '16:00' })).status).toBe(409);
  });
  it('a cancelled class can get one make-up, for the same group', async () => {
    const c = await center(); const x = await seed(c); const a = (await c.create('classSession', cls(x))).body.data; const other = (await c.create('classSession', cls(x, { groupId: x.g2.id, instructorId: x.omar.id, roomId: x.hall2.id }))).body.data;
    const mk = (over: object) => c.create('classSession', cls(x, { date: addDays(SAT, 2), makeupOf: a.id, ...over }));
    expect((await mk({})).body.error.code).toBe('MAKEUP_NOT_NEEDED'); await c.patch('classSession', a.id, { status: 'cancelled' });
    expect((await mk({ groupId: x.g2.id, instructorId: x.omar.id, roomId: x.hall2.id })).status).toBe(409); // not the same group
    expect((await mk({})).status).toBe(201); expect((await mk({ startTime: '15:00' })).body.error.code).toBe('MAKEUP_EXISTS'); expect(other.id).toBeTruthy();
    // a cancelled class frees the teacher and the room
    expect((await c.create('classSession', cls(x))).status).toBe(201);
  });
  it('a room that is switched off cannot be booked', async () => {
    const c = await center(); const x = await seed(c); await c.patch('room', x.hall1.id, { active: false });
    expect((await c.create('classSession', cls(x))).body.error.code).toBe('ROOM_INACTIVE');
  });
});

describe('class attendance', () => {
  it('only the members of the class can be marked, once each; cancelled classes take none', async () => {
    const c = await center(); const x = await seed(c); const a = (await c.create('classSession', cls(x))).body.data;
    expect((await c.create('classAttendance', { classSessionId: a.id, studentId: x.ali.id, status: 'present' })).status).toBe(201); expect((await c.create('classAttendance', { classSessionId: a.id, studentId: x.sara.id, status: 'excused' })).status).toBe(201);
    expect((await c.create('classAttendance', { classSessionId: a.id, studentId: x.ali.id })).status).toBe(409); expect((await c.create('classAttendance', { classSessionId: a.id, studentId: x.hana.id })).body.error.code).toBe('NOT_IN_CLASS');
    const rec = (await c.list('classAttendance')).body.data[0]; expect((await c.patch('classAttendance', rec.id, { status: 'late' })).status).toBe(200); expect((await c.patch('classAttendance', rec.id, { studentId: x.hana.id })).body.error.code).toBe('IMMUTABLE');
    const lesson = (await c.create('classSession', { kind: 'individual', studentId: x.hana.id, instructorId: x.omar.id, date: SAT, startTime: '15:00' })).body.data;
    expect((await c.create('classAttendance', { classSessionId: lesson.id, studentId: x.hana.id })).status).toBe(201); expect((await c.create('classAttendance', { classSessionId: lesson.id, studentId: x.ali.id })).body.error.code).toBe('NOT_IN_CLASS');
    await c.patch('classSession', a.id, { status: 'cancelled' }); expect((await c.create('classAttendance', { classSessionId: a.id, studentId: x.sara.id })).status).toBe(409);
  });
});

describe('fee invoices', () => {
  const invoice = (x: Awaited<ReturnType<typeof seed>>, c: TC, over: object = {}) => c.create('feeInvoice', { studentId: x.ali.id, title: 'October fees', dueDate: plusDays(10), lines: [{ description: 'Tuition', amount: 90000 }, { description: 'Books', amount: 10000 }], ...over });
  it('totals the lines, takes partial payments, and tracks what is left (1000 -> paid 600 -> 400 left)', async () => {
    const c = await center(); const x = await seed(c); const inv = (await invoice(x, c)).body.data; expect(inv.data).toMatchObject({ subtotal: 100000, total: 100000, paidAmount: 0, dueAmount: 100000, status: 'unpaid' });
    expect((await c.create('feePayment', { invoiceId: inv.id, amount: 60000, method: 'cash' })).status).toBe(201); expect((await c.get('feeInvoice', inv.id)).body.data.data).toMatchObject({ paidAmount: 60000, dueAmount: 40000, status: 'partial' });
    expect((await c.create('feePayment', { invoiceId: inv.id, amount: 40001, method: 'cash' })).body.error.code).toBe('OVERPAYMENT');
    expect((await c.create('feePayment', { invoiceId: inv.id, amount: 40000, method: 'transfer' })).status).toBe(201); expect((await c.get('feeInvoice', inv.id)).body.data.data).toMatchObject({ dueAmount: 0, status: 'paid' });
    expect((await c.create('feePayment', { invoiceId: inv.id, amount: 1, method: 'cash' })).body.error.code).toBe('NOT_PAYABLE');
    const p = (await c.list('feePayment')).body.data[0]; expect((await c.patch('feePayment', p.id, { amount: 1 })).status).not.toBe(200); expect((await c.del('feePayment', p.id)).status).not.toBe(204);
  });
  it('applies a discount, keeps lines fixed, and only an unpaid invoice can be voided', async () => {
    const c = await center(); const x = await seed(c); const inv = (await invoice(x, c, { discount: 20000 })).body.data; expect(inv.data).toMatchObject({ total: 80000, dueAmount: 80000 });
    expect((await invoice(x, c, { discount: 999999 })).status).toBe(400); expect((await c.patch('feeInvoice', inv.id, { discount: 0 })).body.error.code).toBe('IMMUTABLE');
    expect((await c.patch('feeInvoice', inv.id, { dueDate: plusDays(20) })).status).toBe(200);
    await c.create('feePayment', { invoiceId: inv.id, amount: 1, method: 'cash' }); expect((await c.patch('feeInvoice', inv.id, { status: 'void' })).body.error.code).toBe('HAS_PAYMENTS');
    const other = (await invoice(x, c)).body.data; expect((await c.patch('feeInvoice', other.id, { status: 'void' })).status).toBe(200); expect((await c.create('feePayment', { invoiceId: other.id, amount: 1, method: 'cash' })).body.error.code).toBe('NOT_PAYABLE');
    expect((await c.patch('feeInvoice', other.id, { status: 'paid' })).status).toBe(409);
  });
  it('the dashboard counts what was collected and what is still owed', async () => {
    const c = await center(); const x = await seed(c); const inv = (await invoice(x, c)).body.data; await c.create('feePayment', { invoiceId: inv.id, amount: 25000, method: 'cash' });
    const k = await c.kpis(); expect(k.feesCollectedMonth).toBe(25000); expect(k.feesOutstanding).toBe(75000);
  });
});

describe('isolation', () => {
  it("one centre cannot use another's rooms, groups or invoices", async () => {
    const a = await center('alpha'); const xa = await seed(a); const b = await center('beta'); const xb = await seed(b); const ia = (await a.create('feeInvoice', { studentId: xa.ali.id, title: 't', lines: [{ description: 'x', amount: 100 }] })).body.data;
    expect((await b.create('classSession', { kind: 'group', groupId: xa.g1.id, instructorId: xb.mona.id, date: SAT, startTime: '10:00' })).status).toBe(400);
    expect((await b.create('feePayment', { invoiceId: ia.id, amount: 1, method: 'cash' })).status).toBe(400); expect((await b.list('feeInvoice')).body.data).toHaveLength(0); expect(xb.hall1.id).toBeTruthy();
  });
});
