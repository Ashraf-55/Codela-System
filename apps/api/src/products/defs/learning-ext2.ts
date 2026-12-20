import type { EntityDef, HookCtx, RecordRow } from '../framework';
import { branchEntity, field } from '../shared/entities';

/* Phase 6 (plan 7.4), batch 2: teacher pay (rules + an approval cycle), fee structures / discount rules / refunds / centre expenses,
   a question bank with an exam builder, a log of grade changes, and branches. Additions only; online courses are untouched. */

export const branch = branchEntity({ name: field.name({ unique: true }), address: field.address(), phone: field.phone(), active: field.active() }, { filterable: ['active'] });

/* ------------------------------------------------------------------ teacher pay */
/** How a teacher is paid: per class held, per student who came, a fixed salary per payout, or any mix of the three. */
export const teacherPayRule: EntityDef = { key: 'teacherPayRule', module: 'teacherPay', labelEn: 'Teacher pay rule', labelAr: 'قاعدة أجر مدرس', titleField: 'instructorId', subtitleField: 'perClass', filterable: ['active'],
  fields: { instructorId: { type: 'ref', entity: 'instructor', required: true, unique: true }, perClass: { type: 'money', min: 0, default: 0 }, perAttendee: { type: 'money', min: 0, default: 0 }, salary: { type: 'money', min: 0, default: 0 }, percentBp: { type: 'int', min: 0, max: 10000, default: 0 }, active: { type: 'bool', default: true } },
  beforeSave: (ctx, { data }) => { if (!Number(data.perClass) && !Number(data.perAttendee) && !Number(data.salary) && !Number(data.percentBp)) ctx.fail(400, 'VALIDATION_ERROR', 'Set at least one of per class, per student, salary or percentage', ['perClass', 'perAttendee', 'salary', 'percentBp']); } };

type PLine = { classSessionId: string; date: string; attendees: number };
const PAY_NEXT: Record<string, string[]> = { calculated: ['reviewed', 'cancelled'], reviewed: ['approved', 'calculated', 'cancelled'], approved: ['paid', 'cancelled'] };
const covered = async (ctx: HookCtx, instructorId: unknown, selfId?: string) => { const s = new Set<string>(); for (const p of await ctx.find('teacherPayout', { instructorId })) if (p.id !== selfId && p.data.status !== 'cancelled') for (const l of p.data.lines as PLine[]) s.add(l.classSessionId); return s; };
async function work(ctx: HookCtx, d: Record<string, unknown>, selfId?: string) {
  const rule = (await ctx.find('teacherPayRule', { instructorId: d.instructorId }))[0]; if (!rule || rule.data.active === false) ctx.fail(409, 'NO_PAY_RULE', 'This teacher has no active pay rule');
  const skip = await covered(ctx, d.instructorId, selfId); const from = String(d.fromDate), to = String(d.toDate); const lines: PLine[] = [];
  for (const c of await ctx.find('classSession', { instructorId: d.instructorId })) {
    if (c.data.status !== 'held' || String(c.data.date) < from || String(c.data.date) > to || skip.has(c.id)) continue;
    lines.push({ classSessionId: c.id, date: String(c.data.date), attendees: (await ctx.find('classAttendance', { classSessionId: c.id })).filter((a) => ['present', 'late'].includes(String(a.data.status))).length });
  }
  lines.sort((a, b) => a.date.localeCompare(b.date)); const attendees = lines.reduce((a, l) => a + l.attendees, 0);
  // a share of the fees collected (net of refunds) in the period from students in groups this teacher teaches; periods of one teacher must not overlap, or a payment would be shared twice
  let feeBase = 0; const bp = Number(rule!.data.percentBp ?? 0);
  if (bp > 0) {
    for (const o of await ctx.find('teacherPayout', { instructorId: d.instructorId })) if (o.id !== selfId && o.data.status !== 'cancelled' && String(o.data.fromDate) <= to && String(o.data.toDate) >= from && Number(o.data.feeShareAmount ?? 0) > 0) ctx.fail(409, 'PERIOD_OVERLAP', 'Another payout of this teacher already shares fees in these dates');
    const kids = new Set<string>(); for (const g of await ctx.find('studentGroup', { instructorId: d.instructorId })) for (const m of await ctx.find('groupMember', { groupId: g.id })) kids.add(String(m.data.studentId));
    const inRange = (iso: unknown) => String(iso ?? '').slice(0, 10) >= from && String(iso ?? '').slice(0, 10) <= to;
    for (const k of kids) for (const inv of await ctx.find('feeInvoice', { studentId: k })) for (const pay of await ctx.find('feePayment', { invoiceId: inv.id })) {
      if (inRange(pay.data.paidAt ?? pay.createdAt)) feeBase += Number(pay.data.amount);
      for (const rf of await ctx.find('feeRefund', { paymentId: pay.id })) if (inRange(rf.data.refundedAt)) feeBase -= Number(rf.data.amount);
    }
  }
  const feeShareAmount = Math.max(0, Math.round((feeBase * bp) / 10000));
  const classAmount = lines.length * Number(rule!.data.perClass ?? 0), attendeeAmount = attendees * Number(rule!.data.perAttendee ?? 0), salaryAmount = Number(rule!.data.salary ?? 0);
  const bonus = Number(d.bonus ?? 0), deduction = Number(d.deduction ?? 0), gross = classAmount + attendeeAmount + salaryAmount + feeShareAmount + bonus;
  if (deduction > gross) ctx.fail(400, 'VALIDATION_ERROR', 'The deduction cannot exceed the amount earned', 'deduction');
  if (!lines.length && !salaryAmount && !feeShareAmount) ctx.fail(409, 'NOTHING_TO_PAY', 'No held classes in this period and no salary');
  return { lines, classCount: lines.length, attendeeCount: attendees, classAmount, attendeeAmount, salaryAmount, feeShareAmount, total: gross - deduction };
}
/** Teacher pay for a period, worked out from the classes that were actually held (and who came). A class is paid once. The cycle is calculated -> reviewed (accountant) -> approved (management) -> paid; approving and paying need the approve permission. */
export const teacherPayout: EntityDef = { key: 'teacherPayout', module: 'teacherPayouts', labelEn: 'Teacher payout', labelAr: 'مستحقات مدرس', titleField: '$code', subtitleField: 'status', autoCode: 'TP-', noDelete: true, filterable: ['instructorId', 'status'], immutableWhen: { field: 'status', values: ['paid', 'cancelled'] },
  approvals: { field: 'status', values: ['approved', 'paid'] },
  fields: { instructorId: { type: 'ref', entity: 'instructor', required: true }, fromDate: { type: 'date', required: true }, toDate: { type: 'date', required: true }, bonus: { type: 'money', min: 0, default: 0 }, deduction: { type: 'money', min: 0, default: 0 }, note: { type: 'string', max: 300 },
    payMethod: { type: 'enum', values: ['cash', 'transfer'] }, status: { type: 'enum', values: ['calculated', 'reviewed', 'approved', 'paid', 'cancelled'], default: 'calculated' },
    lines: { type: 'lines', readonly: true, fields: {} }, classCount: { type: 'int', readonly: true }, attendeeCount: { type: 'int', readonly: true }, classAmount: { type: 'money', readonly: true }, attendeeAmount: { type: 'money', readonly: true }, salaryAmount: { type: 'money', readonly: true }, feeShareAmount: { type: 'money', readonly: true }, total: { type: 'money', readonly: true },
    reviewedAt: { type: 'datetime', readonly: true }, reviewedBy: { type: 'string', readonly: true }, approvedAt: { type: 'datetime', readonly: true }, approvedBy: { type: 'string', readonly: true }, paidAt: { type: 'datetime', readonly: true } },
  beforeSave: async (ctx, { action, data, existing }) => {
    if (String(data.fromDate) > String(data.toDate)) ctx.fail(400, 'VALIDATION_ERROR', 'fromDate cannot be after toDate', 'toDate');
    if (action === 'create') return { ...data, ...await work(ctx, data), status: 'calculated' };
    const e = existing!.data, out: Record<string, unknown> = { ...e };
    if (data.instructorId !== e.instructorId || data.fromDate !== e.fromDate || data.toDate !== e.toDate) ctx.fail(409, 'IMMUTABLE', 'The teacher and the period of a payout cannot change; cancel it and make a new one');
    const to = String(data.status ?? e.status);
    if (e.status === 'calculated') { // only a payout nobody reviewed yet can still be adjusted; the classes are re-read so nothing is missed or counted twice
      out.bonus = data.bonus ?? e.bonus; out.deduction = data.deduction ?? e.deduction; out.note = data.note ?? e.note; Object.assign(out, await work(ctx, { ...e, bonus: out.bonus, deduction: out.deduction }, existing!.id));
    } else if (Number(data.bonus ?? 0) !== Number(e.bonus ?? 0) || Number(data.deduction ?? 0) !== Number(e.deduction ?? 0)) ctx.fail(409, 'IMMUTABLE', 'A reviewed payout cannot be adjusted; send it back first');
    if (to !== e.status) {
      if (!(PAY_NEXT[String(e.status)] ?? []).includes(to)) ctx.fail(409, 'INVALID_TRANSITION', `Cannot change payout from ${e.status} to ${to}`);
      if (to === 'paid' && !(data.payMethod ?? e.payMethod)) ctx.fail(400, 'VALIDATION_ERROR', 'Choose how the teacher was paid', 'payMethod');
      out.status = to; out.payMethod = data.payMethod ?? e.payMethod;
      if (to === 'reviewed') { out.reviewedAt = ctx.now.toISOString(); out.reviewedBy = ctx.userId; }
      if (to === 'approved') { out.approvedAt = ctx.now.toISOString(); out.approvedBy = ctx.userId; }
      if (to === 'paid') out.paidAt = ctx.now.toISOString();
    }
    return out;
  } };

/* ------------------------------------------------------------------ fees: structures, discounts, refunds, expenses */
export const feeStructure: EntityDef = { key: 'feeStructure', module: 'feeSetup', labelEn: 'Fee structure', labelAr: 'هيكل رسوم', titleField: 'name', subtitleField: 'gradeLevelId', searchFields: ['name'], filterable: ['gradeLevelId', 'active'],
  fields: { name: { type: 'string', required: true, unique: true }, gradeLevelId: { type: 'ref', entity: 'gradeLevel' }, active: { type: 'bool', default: true },
    lines: { type: 'lines', required: true, max: 50, fields: { description: { type: 'string', required: true }, amount: { type: 'money', min: 1, required: true } } } } };
export const feeDiscountRule: EntityDef = { key: 'feeDiscountRule', module: 'feeSetup', labelEn: 'Fee discount', labelAr: 'خصم رسوم', titleField: 'name', subtitleField: 'kind', searchFields: ['name'], filterable: ['active', 'kind'],
  fields: { name: { type: 'string', required: true, unique: true }, kind: { type: 'enum', values: ['percent', 'fixed'], required: true }, percentBp: { type: 'int', min: 1, max: 10000 }, amount: { type: 'money', min: 1 }, active: { type: 'bool', default: true } },
  beforeSave: (ctx, { data }) => { if (data.kind === 'percent' ? !data.percentBp : !data.amount) ctx.fail(400, 'VALIDATION_ERROR', data.kind === 'percent' ? 'A percentage discount needs a percentage' : 'A fixed discount needs an amount', data.kind === 'percent' ? 'percentBp' : 'amount'); } };
/** What a discount rule takes off a subtotal. */
export const ruleDiscount = (rule: RecordRow, subtotal: number) => Math.min(subtotal, rule.data.kind === 'percent' ? Math.round((subtotal * Number(rule.data.percentBp)) / 10000) : Number(rule.data.amount));

/** Money given back for a payment (all or part). The invoice is re-opened by that amount. A payment can never be refunded for more than it was. */
export const feeRefund: EntityDef = { key: 'feeRefund', module: 'feeRefunds', labelEn: 'Fee refund', labelAr: 'استرداد رسوم', titleField: '$code', subtitleField: 'amount', autoCode: 'FR-', noUpdate: true, noDelete: true, filterable: ['paymentId', 'invoiceId'],
  fields: { paymentId: { type: 'ref', entity: 'feePayment', required: true }, amount: { type: 'money', min: 1, required: true }, method: { type: 'enum', values: ['cash', 'card', 'transfer', 'wallet'], default: 'cash' }, reason: { type: 'string', required: true, max: 200 }, invoiceId: { type: 'ref', entity: 'feeInvoice', readonly: true }, refundedAt: { type: 'datetime', readonly: true } },
  beforeSave: async (ctx, { data }) => {
    const p = (await ctx.get(String(data.paymentId)))!; const done = (await ctx.find('feeRefund', { paymentId: p.id })).reduce((a, r) => a + Number(r.data.amount), 0); const left = Number(p.data.amount) - done;
    if (Number(data.amount) > left) ctx.fail(409, 'REFUND_TOO_MUCH', `Only ${left} of this payment can still be refunded`);
    return { ...data, invoiceId: p.data.invoiceId, refundedAt: ctx.now.toISOString() };
  },
  afterSave: async (ctx, { record }) => { const i = (await ctx.get(String(record.data.invoiceId)))!; const paid = Number(i.data.paidAmount) - Number(record.data.amount); await ctx.patch(i.id, { paidAmount: paid, dueAmount: Number(i.data.total) - paid, status: paid === 0 ? 'unpaid' : 'partial' }); } };
export const centerExpense: EntityDef = { key: 'centerExpense', module: 'centerExpenses', labelEn: 'Centre expense', labelAr: 'مصروف السنتر', titleField: '$code', subtitleField: 'category', autoCode: 'CE-', noUpdate: true, noDelete: true, searchFields: ['note'], filterable: ['category', 'date', 'branchId'], defaultSort: { field: 'date', dir: 'desc' },
  fields: { category: { type: 'enum', values: ['rent', 'salaries', 'utilities', 'supplies', 'marketing', 'maintenance', 'other'], default: 'other' }, amount: { type: 'money', min: 1, required: true }, method: { type: 'enum', values: ['cash', 'bank'], default: 'cash' }, date: { type: 'date' }, branchId: { type: 'ref', entity: 'branch' }, note: { type: 'string', max: 300 } },
  beforeSave: (ctx, { data }) => ({ ...data, date: data.date ?? ctx.now.toISOString().slice(0, 10) }) };

/* ------------------------------------------------------------------ question bank, exam builder, grade log */
type Opt = { text: string };
export const bankQuestion: EntityDef = { key: 'bankQuestion', module: 'questionBank', labelEn: 'Bank question', labelAr: 'سؤال بنك', titleField: 'text', subtitleField: 'difficulty', searchFields: ['text', 'tags'], filterable: ['subjectId', 'gradeLevelId', 'difficulty', 'active'], sensitive: true,
  fields: { subjectId: { type: 'ref', entity: 'subject' }, gradeLevelId: { type: 'ref', entity: 'gradeLevel' }, difficulty: { type: 'enum', values: ['easy', 'medium', 'hard'], default: 'medium' }, text: { type: 'text', required: true },
    options: { type: 'lines', required: true, max: 6, fields: { text: { type: 'string', required: true } } }, correctIndex: { type: 'int', min: 0, max: 5, required: true, sensitive: true }, points: { type: 'int', min: 1, max: 100, default: 1 }, tags: { type: 'string', max: 200 }, active: { type: 'bool', default: true }, usedCount: { type: 'int', readonly: true } },
  beforeSave: (ctx, { action, data, existing }) => {
    const n = (data.options as Opt[]).length; if (n < 2) ctx.fail(400, 'VALIDATION_ERROR', 'A question needs at least two options', 'options'); if (Number(data.correctIndex) >= n) ctx.fail(400, 'VALIDATION_ERROR', 'correctIndex must point to an existing option', 'correctIndex');
    return { ...data, usedCount: action === 'create' ? 0 : existing!.data.usedCount ?? 0 };
  } };
const rng = (seed: number) => () => { seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
/** Builds a real exam for a course from the bank: how many easy, medium and hard questions, optionally for one subject or grade. The picks are random but each question is copied, so later edits to the bank never change an exam already given. */
export const generatedExam: EntityDef = { key: 'generatedExam', module: 'questionBank', labelEn: 'Generated exam', labelAr: 'اختبار مُنشأ', titleField: 'title', subtitleField: 'questionCount', searchFields: ['title'], noUpdate: true, noDelete: true, filterable: ['courseId'],
  fields: { courseId: { type: 'ref', entity: 'course', required: true }, title: { type: 'string', required: true }, subjectId: { type: 'ref', entity: 'subject' }, gradeLevelId: { type: 'ref', entity: 'gradeLevel' },
    easy: { type: 'int', min: 0, max: 200, default: 0 }, medium: { type: 'int', min: 0, max: 200, default: 0 }, hard: { type: 'int', min: 0, max: 200, default: 0 }, passScore: { type: 'int', min: 1, max: 100, default: 60 }, maxAttempts: { type: 'int', min: 1, max: 20, default: 3 }, durationMin: { type: 'int', min: 1, max: 600 },
    examId: { type: 'ref', entity: 'exam', readonly: true }, questionCount: { type: 'int', readonly: true } },
  beforeSave: async (ctx, { data }) => {
    const want: Record<string, number> = { easy: Number(data.easy ?? 0), medium: Number(data.medium ?? 0), hard: Number(data.hard ?? 0) }; if (want.easy + want.medium + want.hard < 1) ctx.fail(400, 'VALIDATION_ERROR', 'Ask for at least one question', ['easy', 'medium', 'hard']);
    const pool = (await ctx.find('bankQuestion', {})).filter((q) => q.data.active !== false && (!data.subjectId || q.data.subjectId === data.subjectId) && (!data.gradeLevelId || q.data.gradeLevelId === data.gradeLevelId));
    const pick: RecordRow[] = []; const rand = rng(ctx.now.getTime() % 2147483647);
    for (const k of ['easy', 'medium', 'hard']) {
      const have = pool.filter((q) => q.data.difficulty === k); if (have.length < want[k]) ctx.fail(409, 'NOT_ENOUGH_QUESTIONS', `Only ${have.length} ${k} questions are in the bank (${want[k]} needed)`);
      const a = [...have]; for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(rand() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } pick.push(...a.slice(0, want[k]));
    }
    return { ...data, questionCount: pick.length, _pick: pick.map((q) => q.id) };
  },
  afterSave: async (ctx, { record }) => {
    const ids = record.data._pick as string[]; const ex = await ctx.createFull('exam', { courseId: record.data.courseId, title: record.data.title, passScore: record.data.passScore ?? 60, maxAttempts: record.data.maxAttempts ?? 3, ...(record.data.durationMin ? { durationMin: record.data.durationMin } : {}) });
    for (const id of ids) { const q = (await ctx.get(id))!; await ctx.createFull('question', { examId: ex.id, text: q.data.text, options: q.data.options, correctIndex: q.data.correctIndex, points: q.data.points ?? 1 }); await ctx.patch(id, { usedCount: Number(q.data.usedCount ?? 0) + 1 }); }
    await ctx.patch(record.id, { examId: ex.id, _pick: undefined });
  } };

/** Every change of a graded score: who, when, from what to what. Written by the system, never edited. */
export const gradeLog: EntityDef = { key: 'gradeLog', module: 'submissions', labelEn: 'Grade change', labelAr: 'تعديل درجة', titleField: '$code', subtitleField: 'newScore', autoCode: 'GL2-', noCreate: true, noUpdate: true, noDelete: true, filterable: ['submissionId'],
  fields: { submissionId: { type: 'ref', entity: 'submission', readonly: true }, oldScore: { type: 'int', readonly: true }, newScore: { type: 'int', readonly: true }, changedBy: { type: 'string', readonly: true }, at: { type: 'datetime', readonly: true } } };
export async function logGrade(ctx: HookCtx, submissionId: string, oldScore: unknown, newScore: unknown) { if (oldScore === newScore) return; await ctx.create('gradeLog', { submissionId, ...(oldScore === undefined || oldScore === null ? {} : { oldScore: Number(oldScore) }), newScore: Number(newScore), changedBy: ctx.userId, at: ctx.now.toISOString() }); }

export const LEARNING_EXT2_ENTITIES: EntityDef[] = [branch, teacherPayRule, teacherPayout, feeStructure, feeDiscountRule, feeRefund, centerExpense, bankQuestion, generatedExam, gradeLog];
