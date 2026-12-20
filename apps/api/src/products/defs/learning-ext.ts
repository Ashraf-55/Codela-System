import type { EntityDef, HookCtx, RecordRow } from '../framework';
import { ruleDiscount } from './learning-ext2';

/* Phase 6 (plan 7.4), batch 1: education structure and rooms, guardians, class scheduling with conflict prevention,
   class attendance, and fee invoices with partial payments. Additions only; online courses are untouched. */

export const stage: EntityDef = { key: 'stage', module: 'structure', labelEn: 'Stage', labelAr: 'مرحلة دراسية', titleField: 'name', searchFields: ['name'],
  fields: { name: { type: 'string', required: true, unique: true }, sortOrder: { type: 'int', min: 0, max: 999, default: 0 } } };
export const gradeLevel: EntityDef = { key: 'gradeLevel', module: 'structure', labelEn: 'Grade', labelAr: 'صف دراسي', titleField: 'name', subtitleField: 'stageId', searchFields: ['name'], filterable: ['stageId'],
  fields: { stageId: { type: 'ref', entity: 'stage', required: true }, name: { type: 'string', required: true }, sortOrder: { type: 'int', min: 0, max: 999, default: 0 } },
  beforeSave: async (ctx, { action, data, existing }) => { const sib = (await ctx.find('gradeLevel', { stageId: data.stageId })).find((g) => g.id !== existing?.id && String(g.data.name).toLowerCase() === String(data.name).toLowerCase()); if (sib && action) ctx.fail(409, 'CONFLICT', 'Grade already exists'); return data; } };
export const subject: EntityDef = { key: 'subject', module: 'structure', labelEn: 'Subject', labelAr: 'مادة', titleField: 'name', subtitleField: 'gradeLevelId', searchFields: ['name'], filterable: ['gradeLevelId'],
  fields: { name: { type: 'string', required: true }, gradeLevelId: { type: 'ref', entity: 'gradeLevel' } } };
export const room: EntityDef = { key: 'room', module: 'structure', labelEn: 'Room', labelAr: 'قاعة', titleField: 'name', searchFields: ['name'], filterable: ['active'],
  fields: { name: { type: 'string', required: true, unique: true }, capacity: { type: 'int', min: 1, max: 1000 }, branchId: { type: 'ref', entity: 'branch' }, active: { type: 'bool', default: true } } };
export const holiday: EntityDef = { key: 'holiday', module: 'structure', labelEn: 'Holiday', labelAr: 'إجازة', titleField: 'name', subtitleField: 'date', searchFields: ['name'],
  fields: { date: { type: 'date', required: true, unique: true }, name: { type: 'string', required: true } } };

export const guardian: EntityDef = { key: 'guardian', module: 'guardians', labelEn: 'Guardian', labelAr: 'ولي أمر', titleField: 'name', subtitleField: 'phone', searchFields: ['name', 'phone', 'email'],
  fields: { name: { type: 'string', required: true }, phone: { type: 'phone', required: true, unique: true }, email: { type: 'email' } } };
/** Links a guardian to a student. A guardian can have several children and a child several guardians; one is the main contact, and consent is recorded with its date. */
export const guardianLink: EntityDef = { key: 'guardianLink', module: 'guardians', labelEn: 'Guardian link', labelAr: 'ربط ولي أمر', titleField: '$code', subtitleField: 'relation', autoCode: 'GL-', filterable: ['guardianId', 'studentId'],
  fields: { guardianId: { type: 'ref', entity: 'guardian', required: true }, studentId: { type: 'ref', entity: 'student', required: true }, relation: { type: 'enum', values: ['father', 'mother', 'other'], default: 'other' },
    primary: { type: 'bool', default: false }, consent: { type: 'bool', default: false }, consentAt: { type: 'datetime', readonly: true } },
  beforeSave: async (ctx, { data, existing }) => {
    const others = (await ctx.find('guardianLink', { studentId: data.studentId })).filter((l) => l.id !== existing?.id);
    if (others.some((l) => l.data.guardianId === data.guardianId)) ctx.fail(409, 'CONFLICT', 'Guardian link already exists');
    if (data.primary === true && others.some((l) => l.data.primary === true)) ctx.fail(409, 'PRIMARY_EXISTS', 'This student already has a main guardian');
    const had = existing?.data.consent === true; return { ...data, consentAt: data.consent === true ? (had ? existing!.data.consentAt : ctx.now.toISOString()) : undefined };
  } };

/* ------------------------------------------------------------------ class scheduling */
const hm = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));
const toTime = (m: number) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
const addMonths = (d: string, n: number) => { const [y, m, day] = d.split('-').map(Number); const last = new Date(Date.UTC(y, m - 1 + n + 1, 0)).getUTCDate(); return new Date(Date.UTC(y, m - 1 + n, Math.min(day, last))).toISOString().slice(0, 10); };
const nextDate = (d: string, every: string, i: number) => (every === 'monthly' ? addMonths(d, i) : addDays(d, (every === 'daily' ? 1 : 7) * i));
const addDays = (d: string, n: number) => { const t = new Date(`${d}T00:00:00Z`); t.setUTCDate(t.getUTCDate() + n); return t.toISOString().slice(0, 10); };
const LIVE = ['scheduled', 'held'];
const overlaps = (a: RecordRow, start: number, end: number) => LIVE.includes(String(a.data.status)) && hm(String(a.data.startTime)) < end && start < hm(String(a.data.endTime));
const memberOf = async (ctx: HookCtx, studentId: string) => new Set((await ctx.find('groupMember', { studentId })).map((m) => String(m.data.groupId)));

/** Refuses a class that would put the teacher, the room, the group or the student in two places at once. `selfId` is the class being edited. */
async function checkFree(ctx: HookCtx, d: Record<string, unknown>, start: number, end: number, selfId?: string) {
  const day = (await ctx.find('classSession', { date: d.date })).filter((s) => s.id !== selfId && overlaps(s, start, end));
  if (day.some((s) => s.data.instructorId === d.instructorId)) ctx.fail(409, 'INSTRUCTOR_BUSY', 'The teacher has another class at this time');
  if (d.roomId && day.some((s) => s.data.roomId === d.roomId)) ctx.fail(409, 'ROOM_BUSY', 'The room is taken at this time');
  if (d.groupId && day.some((s) => s.data.groupId === d.groupId)) ctx.fail(409, 'GROUP_BUSY', 'The group has another class at this time');
  if (d.studentId) { // an individual lesson: the student must be free, also from the classes of the groups they belong to
    const groups = await memberOf(ctx, String(d.studentId));
    if (day.some((s) => s.data.studentId === d.studentId || (s.data.groupId && groups.has(String(s.data.groupId))))) ctx.fail(409, 'STUDENT_BUSY', 'The student has another class at this time');
  }
}
async function plan(ctx: HookCtx, data: Record<string, unknown>, selfId?: string) {
  const dur = Number(data.durationMin ?? 60), start = hm(String(data.startTime)), end = start + dur; if (end > 24 * 60) ctx.fail(400, 'VALIDATION_ERROR', 'The class cannot run past midnight', ['startTime', 'durationMin']);
  if ((await ctx.find('holiday', { date: data.date })).length) ctx.fail(409, 'HOLIDAY', 'This date is a holiday');
  if (data.roomId && (await ctx.get(String(data.roomId)))?.data.active === false) ctx.fail(409, 'ROOM_INACTIVE', 'This room is not in use');
  await checkFree(ctx, data, start, end, selfId); return { endTime: toTime(end) };
}

/** Checks (and returns) the change for every later planned class of the series: same time, length, room, teacher and note as `src`, each date re-checked for clashes. */
async function seriesChanges(ctx: HookCtx, src: Record<string, unknown>, selfId: string) {
  const out: { id: string; patch: Record<string, unknown> }[] = [];
  for (const c of await ctx.find('classSession', { seriesId: src.seriesId })) {
    if (c.id === selfId || c.data.status !== 'scheduled' || String(c.data.date) <= String(src.date)) continue;
    const next = { ...c.data, startTime: src.startTime, durationMin: src.durationMin, roomId: src.roomId, instructorId: src.instructorId, note: src.note };
    try { out.push({ id: c.id, patch: { startTime: next.startTime, durationMin: next.durationMin, roomId: next.roomId, instructorId: next.instructorId, note: next.note, ...await plan(ctx, next, c.id) } }); }
    catch (e) { if ((e as { status?: number }).status === 409) ctx.fail(409, 'SERIES_CONFLICT', `The class on ${c.data.date} clashes with another; nothing was changed`); throw e; }
  }
  return out;
}

/** One class: a group class or an individual lesson, with a teacher, a room, a date and a time. A week-by-week series is created all-or-nothing (holidays are skipped); moving one class never touches the others; a cancelled class can get a make-up. */
export const classSession: EntityDef = { key: 'classSession', module: 'timetable', labelEn: 'Class', labelAr: 'حصة', titleField: 'date', subtitleField: 'startTime', searchFields: [], filterable: ['groupId', 'studentId', 'instructorId', 'roomId', 'date', 'status', 'seriesId', 'branchId'], defaultSort: { field: 'date', dir: 'asc' },
  immutableWhen: { field: 'status', values: ['held', 'cancelled'] },
  fields: { kind: { type: 'enum', values: ['group', 'individual'], default: 'group' }, groupId: { type: 'ref', entity: 'studentGroup' }, studentId: { type: 'ref', entity: 'student' }, instructorId: { type: 'ref', entity: 'instructor', required: true }, roomId: { type: 'ref', entity: 'room' },
    date: { type: 'date', required: true }, startTime: { type: 'time', required: true }, durationMin: { type: 'int', min: 15, max: 480, default: 60 }, endTime: { type: 'time', readonly: true },
    status: { type: 'enum', values: ['scheduled', 'held', 'cancelled'], default: 'scheduled' }, makeupOf: { type: 'ref', entity: 'classSession' }, repeatWeeks: { type: 'int', min: 1, max: 366 }, repeatEvery: { type: 'enum', values: ['daily', 'weekly', 'monthly'], default: 'weekly' }, applyToSeries: { type: 'bool' }, branchId: { type: 'ref', entity: 'branch', readonly: true }, seriesId: { type: 'ref', entity: 'classSession', readonly: true }, skippedHolidays: { type: 'string', readonly: true }, note: { type: 'string', max: 300 } },
  beforeSave: async (ctx, { action, data, existing }) => {
    if (action === 'create') {
      if (data.kind === 'individual') { if (!data.studentId || data.groupId) ctx.fail(400, 'VALIDATION_ERROR', 'An individual lesson needs a student and no group', ['studentId', 'groupId']); }
      else if (!data.groupId || data.studentId) ctx.fail(400, 'VALIDATION_ERROR', 'A group class needs a group and no student', ['studentId', 'groupId']);
      if (data.makeupOf) { const o = (await ctx.get(String(data.makeupOf)))!; if (o.data.status !== 'cancelled') ctx.fail(409, 'MAKEUP_NOT_NEEDED', 'Only a cancelled class can have a make-up'); if (o.data.groupId !== data.groupId || o.data.studentId !== data.studentId) ctx.fail(409, 'VALIDATION_ERROR', 'A make-up must be for the same group or student'); if ((await ctx.find('classSession', { makeupOf: o.id })).some((s) => s.data.status !== 'cancelled')) ctx.fail(409, 'MAKEUP_EXISTS', 'This class already has a make-up'); }
      return { ...data, ...await plan(ctx, data), status: 'scheduled' };
    }
    const e = existing!.data, out: Record<string, unknown> = { ...e };
    for (const k of ['kind', 'groupId', 'studentId', 'makeupOf']) if (k in data && data[k] !== e[k]) ctx.fail(409, 'IMMUTABLE', 'The group, student and kind of a class cannot change');
    for (const k of ['date', 'startTime', 'durationMin', 'roomId', 'instructorId', 'note']) if (k in data) out[k] = data[k];
    if (data.status && data.status !== e.status) { if (!['held', 'cancelled'].includes(String(data.status))) ctx.fail(409, 'INVALID_TRANSITION', `Cannot change class from ${e.status} to ${data.status}`); out.status = data.status; }
    if (out.status === 'scheduled') Object.assign(out, await plan(ctx, out, existing!.id)); // only a class that is still planned is re-checked
    out.applyToSeries = data.applyToSeries === true;
    if (out.applyToSeries) { if (!e.seriesId) ctx.fail(409, 'NOT_IN_SERIES', 'This class is not part of a repeating series'); await seriesChanges(ctx, out, existing!.id); } // every later planned class gets the same time, room and teacher, or none does
    return out;
  },
  afterSave: async (ctx, { action, record }) => {
    if (action === 'update' && record.data.applyToSeries === true) { for (const c of await seriesChanges(ctx, record.data, record.id)) await ctx.patch(c.id, c.patch); await ctx.patch(record.id, { applyToSeries: false }); return; }
    if (action === 'create' && !record.data.branchId) { const room = record.data.roomId ? await ctx.get(String(record.data.roomId)) : undefined; const grp = record.data.groupId ? await ctx.get(String(record.data.groupId)) : undefined; const b = room?.data.branchId ?? grp?.data.branchId; if (b) await ctx.patch(record.id, { branchId: b }); }
    if (action !== 'create') return; const n = Number(record.data.repeatWeeks ?? 0); if (!n) return;
    await ctx.patch(record.id, { seriesId: record.id }); const skipped: string[] = [];
    for (let i = 1; i <= n; i++) {
      const date = nextDate(String(record.data.date), String(record.data.repeatEvery ?? 'weekly'), i); if ((await ctx.find('holiday', { date })).length) { skipped.push(date); continue; }
      try { const c = await ctx.createFull('classSession', { kind: record.data.kind, groupId: record.data.groupId, studentId: record.data.studentId, instructorId: record.data.instructorId, roomId: record.data.roomId, date, startTime: record.data.startTime, durationMin: record.data.durationMin, note: record.data.note }); await ctx.patch(c.id, { seriesId: record.id }); }
      catch (e) { if (['INSTRUCTOR_BUSY', 'ROOM_BUSY', 'GROUP_BUSY', 'STUDENT_BUSY', 'ROOM_INACTIVE'].includes(String((e as { code?: string }).code))) ctx.fail(409, 'SERIES_CONFLICT', `The class on ${date} clashes with another; nothing was scheduled`); throw e; }
    }
    if (skipped.length) await ctx.patch(record.id, { skippedHolidays: skipped.join(',') });
  } };

/** Who came to a class. Only a member of the group (or the student of an individual lesson) can be marked, once per class; a cancelled class takes no attendance. */
/** Course attendance of one enrolment: its live sessions and the centre classes of its course's groups counted together (excused counts as neither). */
export async function syncCourseAttendance(ctx: HookCtx, enrollmentId: unknown, exceptId?: string) {
  const e = enrollmentId ? await ctx.get(String(enrollmentId)) : undefined; if (!e || e.entityType !== 'enrollment') return;
  const marks = [...await ctx.find('attendance', { enrollmentId: e.id }), ...await ctx.find('classAttendance', { enrollmentId: e.id })].filter((a) => a.id !== exceptId).map((a) => String(a.data.status));
  const attended = marks.filter((x) => x === 'present' || x === 'late').length, missed = marks.filter((x) => x === 'absent').length;
  await ctx.patch(e.id, { attendedCount: attended, missedCount: missed, attendancePct: attended + missed ? Math.round((attended * 100) / (attended + missed)) : null });
}
/** A class of a group that studies a course belongs to that course: the mark is tied to the student's enrolment in it. */
const enrollmentFor = async (ctx: HookCtx, session: RecordRow, studentId: string) => {
  const g = session.data.groupId ? await ctx.get(String(session.data.groupId)) : undefined; const courseId = g?.data.courseId; if (!courseId) return undefined;
  return (await ctx.find('enrollment', { studentId, courseId: String(courseId) })).find((x) => x.data.status !== 'cancelled')?.id;
};
export const classAttendance: EntityDef = { key: 'classAttendance', module: 'timetable', labelEn: 'Class attendance', labelAr: 'حضور حصة', titleField: 'status', subtitleField: 'studentId', filterable: ['classSessionId', 'studentId', 'status', 'enrollmentId'],
  fields: { classSessionId: { type: 'ref', entity: 'classSession', required: true }, studentId: { type: 'ref', entity: 'student', required: true }, status: { type: 'enum', values: ['present', 'absent', 'late', 'excused'], default: 'present' }, note: { type: 'string', max: 200 },
    enrollmentId: { type: 'ref', entity: 'enrollment', readonly: true } },
  afterSave: async (ctx, { record }) => await syncCourseAttendance(ctx, record.data.enrollmentId),
  beforeDelete: async (ctx, record) => await syncCourseAttendance(ctx, record.data.enrollmentId, record.id),
  beforeSave: async (ctx, { action, data, existing }) => {
    const s = (await ctx.get(String(data.classSessionId)))!; if (s.data.status === 'cancelled') ctx.fail(409, 'SESSION_CANCELLED', 'The session was cancelled');
    if (action === 'update' && (data.classSessionId !== existing!.data.classSessionId || data.studentId !== existing!.data.studentId)) ctx.fail(409, 'IMMUTABLE', 'The class and student of an attendance record cannot change');
    const ok = s.data.studentId ? s.data.studentId === data.studentId : (await ctx.find('groupMember', { groupId: s.data.groupId })).some((m) => m.data.studentId === data.studentId);
    if (!ok) ctx.fail(409, 'NOT_IN_CLASS', 'This student does not belong to this class');
    if (action === 'create' && (await ctx.find('classAttendance', { classSessionId: s.id })).some((a) => a.data.studentId === data.studentId)) ctx.fail(409, 'CONFLICT', 'Class attendance already exists');
    const enrollmentId = action === 'create' ? await enrollmentFor(ctx, s, String(data.studentId)) : existing!.data.enrollmentId;
    return { ...data, ...(enrollmentId ? { enrollmentId } : {}) };
  } };

/* ------------------------------------------------------------------ fees */
type FLine = { description: string; amount: number };
/** A fee invoice with line items. The total, what has been paid and what is left are worked out by the system; payments are recorded one by one and never edited. */
export const feeInvoice: EntityDef = { key: 'feeInvoice', module: 'fees', labelEn: 'Fee invoice', labelAr: 'فاتورة رسوم', titleField: '$code', subtitleField: 'status', autoCode: 'FI-', noDelete: true, searchFields: ['title'], filterable: ['studentId', 'status', 'dueDate'], immutableWhen: { field: 'status', values: ['paid', 'void'] },
  fields: { studentId: { type: 'ref', entity: 'student', required: true }, title: { type: 'string', required: true, max: 120 }, dueDate: { type: 'date' }, discount: { type: 'money', min: 0, default: 0 }, structureId: { type: 'ref', entity: 'feeStructure' }, enrollmentId: { type: 'ref', entity: 'enrollment' }, discountRuleId: { type: 'ref', entity: 'feeDiscountRule' },
    lines: { type: 'lines', max: 50, fields: { description: { type: 'string', required: true }, amount: { type: 'money', min: 1, required: true } } },
    status: { type: 'enum', values: ['unpaid', 'partial', 'paid', 'void'] }, subtotal: { type: 'money', readonly: true }, total: { type: 'money', readonly: true }, paidAmount: { type: 'money', readonly: true }, dueAmount: { type: 'money', readonly: true }, issuedAt: { type: 'datetime', readonly: true } },
  beforeSave: async (ctx, { action, data: input, existing }) => {
    let data = input;
    if (action === 'create') {
      if (data.enrollmentId && (await ctx.get(String(data.enrollmentId)))?.data.studentId !== data.studentId) ctx.fail(400, 'VALIDATION_ERROR', 'The enrollment belongs to another student', 'enrollmentId');
      const st = data.structureId ? await ctx.get(String(data.structureId)) : undefined; const lines = ((data.lines as FLine[] | undefined)?.length ? data.lines : st?.data.lines) as FLine[] | undefined;
      if (!lines?.length) ctx.fail(400, 'VALIDATION_ERROR', 'Add invoice lines or choose a fee structure', 'lines');
      const subtotal = lines!.reduce((a, l) => a + Number(l.amount), 0), rule = data.discountRuleId ? await ctx.get(String(data.discountRuleId)) : undefined;
      if (rule && rule.data.active === false) ctx.fail(409, 'DISCOUNT_INACTIVE', 'This discount is not in use');
      const discount = Number(data.discount ?? 0) + (rule ? ruleDiscount(rule, subtotal) : 0); data = { ...data, lines }; if (discount > subtotal) ctx.fail(400, 'VALIDATION_ERROR', 'discount cannot exceed the subtotal', 'discount');
      return { ...data, discount, subtotal, total: subtotal - discount, paidAmount: 0, dueAmount: subtotal - discount, status: 'unpaid', issuedAt: ctx.now.toISOString() };
    }
    const e = existing!.data, out = { ...e } as Record<string, unknown>;
    if (JSON.stringify(data.lines ?? null) !== JSON.stringify(e.lines ?? null) || data.studentId !== e.studentId || Number(data.discount ?? 0) !== Number(e.discount ?? 0)) ctx.fail(409, 'IMMUTABLE', 'The lines, student and discount of an invoice cannot change; void it and issue a new one');
    if ('dueDate' in data) out.dueDate = data.dueDate; if ('title' in data) out.title = data.title;
    if (data.status && data.status !== e.status) { if (data.status !== 'void') ctx.fail(409, 'INVALID_TRANSITION', `Cannot change invoice from ${e.status} to ${data.status}`); if (Number(e.paidAmount) > 0) ctx.fail(409, 'HAS_PAYMENTS', 'An invoice with payments cannot be voided'); out.status = 'void'; out.dueAmount = 0; }
    return out;
  } };
export const feePayment: EntityDef = { key: 'feePayment', module: 'fees', labelEn: 'Fee payment', labelAr: 'دفعة رسوم', titleField: '$code', subtitleField: 'method', autoCode: 'FP-', noUpdate: true, noDelete: true, filterable: ['invoiceId', 'method'],
  fields: { invoiceId: { type: 'ref', entity: 'feeInvoice', required: true }, amount: { type: 'money', min: 1, required: true }, method: { type: 'enum', values: ['cash', 'card', 'transfer', 'wallet'], required: true }, paidAt: { type: 'datetime' } },
  beforeSave: async (ctx, { data }) => {
    const i = (await ctx.get(String(data.invoiceId)))!; if (i.data.status === 'void') ctx.fail(409, 'NOT_PAYABLE', 'This invoice is void'); const due = Number(i.data.dueAmount ?? 0);
    if (due <= 0) ctx.fail(409, 'NOT_PAYABLE', 'This invoice has nothing outstanding'); if (Number(data.amount) > due) ctx.fail(409, 'OVERPAYMENT', `Only ${due} is outstanding`);
    return { ...data, paidAt: data.paidAt ?? ctx.now.toISOString() };
  },
  afterSave: async (ctx, { record }) => { const i = (await ctx.get(String(record.data.invoiceId)))!; const paid = Number(i.data.paidAmount) + Number(record.data.amount), due = Number(i.data.total) - paid; await ctx.patch(i.id, { paidAmount: paid, dueAmount: due, status: due === 0 ? 'paid' : 'partial' }); } };

export const LEARNING_EXT_ENTITIES: EntityDef[] = [stage, gradeLevel, subject, room, holiday, guardian, guardianLink, classSession, classAttendance, feeInvoice, feePayment];
