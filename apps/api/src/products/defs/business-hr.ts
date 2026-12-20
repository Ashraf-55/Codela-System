import type { EntityDef, HookCtx } from '../framework';
import { checkCashAccount } from './business-books';
import { mapSeq } from '../../async-seq';

/* Phase 7, step 6 (plan 7.7 "الموارد البشرية"): departments, leave requests, payroll and performance reviews, on top of the existing
   employee and attendance records. Paying a payroll goes through the existing expense entity, so the books and the old ledger are written
   by the same hooks as any other expense (nothing posts twice, nothing new to reconcile). */

const today = (ctx: HookCtx) => ctx.now.toISOString().slice(0, 10);
const DAY = 86_400_000;
/** Calendar days from a to b, both included (YYYY-MM-DD). */
export const daysBetween = (a: string, b: string) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / DAY) + 1;
/** Days of [from, to] that fall inside [lo, hi]. */
const overlapDays = (from: string, to: string, lo: string, hi: string) => { const a = from > lo ? from : lo, b = to < hi ? to : hi; return a > b ? 0 : daysBetween(a, b); };
const monthBounds = (m: string) => { const [y, mo] = m.split('-').map(Number); const last = new Date(Date.UTC(y, mo, 0)).getUTCDate(); return [`${m}-01`, `${m}-${String(last).padStart(2, '0')}`] as const; };
const step = (ctx: HookCtx, noun: string, map: Record<string, string[]>, from: string, to: string) => { if (from !== to && !(map[from] ?? []).includes(to)) ctx.fail(409, 'INVALID_TRANSITION', `Cannot change ${noun} from ${from} to ${to}`); };

export const department: EntityDef = { key: 'department', module: 'hr', labelEn: 'Department', labelAr: 'قسم', titleField: 'name', searchFields: ['name'], filterable: ['active'],
  fields: { name: { type: 'string', required: true, unique: true, max: 100 }, managerId: { type: 'ref', entity: 'employee' }, description: { type: 'text' }, active: { type: 'bool', default: true } } };

/** Leave days of one employee, by status and type, that touch [lo, hi]. */
async function leavesIn(ctx: HookCtx, employeeId: string, lo: string, hi: string, statuses: string[], type?: string, exceptId?: string) {
  return (await ctx.find('leaveRequest', { employeeId })).filter((l) => l.id !== exceptId && statuses.includes(String(l.data.status)) && (!type || l.data.type === type) && overlapDays(String(l.data.fromDate), String(l.data.toDate), lo, hi) > 0);
}
/** Roles that see their own rows plus those of the departments they manage (HR, finance and the owner see everyone). */
export const DEPARTMENT_MANAGERS = ['project_manager'];
const LV_NEXT: Record<string, string[]> = { pending: ['approved', 'rejected', 'cancelled'], approved: ['cancelled'] };
/** A leave request. The employee files their own; HR (or the manager) approves or rejects it. Annual leave cannot go past the yearly allowance. */
export const leaveRequest: EntityDef = { key: 'leaveRequest', module: 'leaves', labelEn: 'Leave request', labelAr: 'طلب إجازة', titleField: '$code', subtitleField: 'status', autoCode: 'LV-', noDelete: true,
  filterable: ['status', 'employeeId', 'type', 'fromDate'], defaultSort: { field: 'fromDate', dir: 'desc' }, approvals: { field: 'status', values: ['approved', 'rejected'] },
  immutableWhen: { field: 'status', values: ['rejected', 'cancelled'] }, ownRows: { roles: ['employee'], field: 'employeeId', from: 'employee', team: DEPARTMENT_MANAGERS },
  fields: { employeeId: { type: 'ref', entity: 'employee', required: true }, type: { type: 'enum', values: ['annual', 'sick', 'unpaid', 'other'], default: 'annual' }, fromDate: { type: 'date', required: true }, toDate: { type: 'date', required: true },
    days: { type: 'int', readonly: true }, reason: { type: 'text', max: 1000 }, status: { type: 'enum', values: ['pending', 'approved', 'rejected', 'cancelled'], default: 'pending' }, decidedAt: { type: 'datetime', readonly: true } },
  beforeSave: async (ctx, { action, data, existing }) => {
    const from = String(data.fromDate), to = String(data.toDate); if (from > to) ctx.fail(400, 'VALIDATION_ERROR', 'The end date cannot be before the start date', 'toDate');
    const days = daysBetween(from, to); if (days > 90) ctx.fail(400, 'VALIDATION_ERROR', 'A leave request can cover at most 90 days', 'toDate');
    const prev = existing ? String(existing.data.status) : 'pending', next = String(data.status ?? 'pending');
    if (action === 'create' && next !== 'pending') ctx.fail(409, 'INVALID_TRANSITION', 'A new leave request starts as pending');
    step(ctx, 'leave request', LV_NEXT, prev, next);
    if (existing && prev !== 'pending' && (from !== existing.data.fromDate || to !== existing.data.toDate || data.type !== existing.data.type || data.employeeId !== existing.data.employeeId)) ctx.fail(409, 'LOCKED', 'A decided leave request cannot be changed');
    if (prev === 'approved' && next === 'cancelled' && from <= today(ctx)) ctx.fail(409, 'LEAVE_STARTED', 'A leave that has already started cannot be cancelled');
    if (['pending', 'approved'].includes(next)) {
      if ((await leavesIn(ctx, String(data.employeeId), from, to, ['pending', 'approved'], undefined, existing?.id)).length) ctx.fail(409, 'LEAVE_OVERLAP', 'This employee already has a leave in these days');
      if (data.type === 'annual') { // the allowance is per calendar year of the start date
        const y = from.slice(0, 4); const used = (await leavesIn(ctx, String(data.employeeId), `${y}-01-01`, `${y}-12-31`, ['approved'], 'annual', existing?.id)).reduce((n, l) => n + Number(l.data.days ?? 0), 0);
        const allow = Number((await ctx.get(String(data.employeeId)))?.data.annualLeaveDays ?? 21);
        if (used + days > allow) ctx.fail(409, 'LEAVE_BALANCE', `Not enough annual leave: ${allow - used} day(s) left`);
      }
    }
    return { ...data, status: next, days, ...(next !== prev ? { decidedAt: ['approved', 'rejected'].includes(next) ? ctx.now.toISOString() : existing?.data.decidedAt } : {}) };
  } };

type PayLine = { employeeId: string; base: number; allowances: number; deductions: number; absentDays: number; unpaidDays: number; net: number };
/** The payroll of one month for every active salaried staff member: salary, minus a day's pay (salary / 30) for each absent or unpaid-leave day. */
async function buildLines(ctx: HookCtx, month: string): Promise<PayLine[]> {
  const [lo, hi] = monthBounds(month);
  return await mapSeq((await ctx.find('employee', { status: 'active' })).filter((e) => e.data.kind !== 'freelancer' && Number(e.data.salary ?? 0) > 0), async (e) => {
    const base = Number(e.data.salary); const absentDays = (await ctx.find('attendance', { employeeId: e.id, status: 'absent' })).filter((a) => String(a.data.date) >= lo && String(a.data.date) <= hi).length;
    const unpaidDays = (await leavesIn(ctx, e.id, lo, hi, ['approved'], 'unpaid')).reduce((n, l) => n + overlapDays(String(l.data.fromDate), String(l.data.toDate), lo, hi), 0);
    const deductions = Math.round((base / 30) * (absentDays + unpaidDays));
    return { employeeId: e.id, base, allowances: 0, deductions, absentDays, unpaidDays, net: Math.max(0, base - deductions) };
  });
}
const PR_NEXT: Record<string, string[]> = { draft: ['approved', 'cancelled'], approved: ['paid', 'draft'] };
/** A month's payroll. Created as a draft with a line per employee (allowances and deductions can be adjusted while it is a draft), approved, then paid from a till or bank account. */
export const payrollRun: EntityDef = { key: 'payrollRun', module: 'payroll', labelEn: 'Payroll', labelAr: 'مسير رواتب', titleField: '$code', subtitleField: 'month', autoCode: 'PR-', sensitive: true,
  filterable: ['status', 'month'], defaultSort: { field: 'month', dir: 'desc' }, approvals: { field: 'status', values: ['approved', 'paid'] }, immutableWhen: { field: 'status', values: ['paid', 'cancelled'] },
  fields: { month: { type: 'string', required: true, max: 7 }, status: { type: 'enum', values: ['draft', 'approved', 'paid', 'cancelled'], default: 'draft' },
    lines: { type: 'lines', max: 500, fields: { employeeId: { type: 'ref', entity: 'employee', required: true }, base: { type: 'money', min: 0 }, allowances: { type: 'money', min: 0 }, deductions: { type: 'money', min: 0 }, // no default: a line sent without them keeps the stored ones
      absentDays: { type: 'int', min: 0 }, unpaidDays: { type: 'int', min: 0 }, net: { type: 'money', min: 0 } } },
    method: { type: 'enum', values: ['cash', 'bank'], default: 'bank' }, cashAccountId: { type: 'ref', entity: 'cashAccount' }, notes: { type: 'text' },
    employeeCount: { type: 'int', readonly: true }, totalBase: { type: 'money', readonly: true }, totalNet: { type: 'money', readonly: true }, expenseId: { type: 'ref', entity: 'expense', readonly: true }, paidAt: { type: 'datetime', readonly: true } },
  beforeSave: async (ctx, { action, data, existing }) => {
    const month = String(data.month); if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) ctx.fail(400, 'VALIDATION_ERROR', 'The month must look like 2026-12', 'month');
    if ((await ctx.find('payrollRun', { month })).some((r) => r.id !== existing?.id && r.data.status !== 'cancelled')) ctx.fail(409, 'DUPLICATE', 'There is already a payroll for this month');
    const prev = existing ? String(existing.data.status) : 'draft', next = String(data.status ?? 'draft');
    if (action === 'create' && next !== 'draft') ctx.fail(409, 'INVALID_TRANSITION', 'A new payroll starts as a draft');
    step(ctx, 'payroll', PR_NEXT, prev, next); await checkCashAccount(ctx, data.cashAccountId);
    // a new draft is filled from the employees; later only the adjustments of a draft change, the rest is recomputed here, never trusted from the client
    const fresh = action === 'create' || (existing && existing.data.month !== month);
    if (existing && prev !== 'draft' && JSON.stringify(data.lines) !== JSON.stringify(existing.data.lines)) ctx.fail(409, 'LOCKED', 'Only a draft payroll can be changed');
    // salary and day counts always come from the stored lines; the client may only drop a line or change its allowances and deductions
    const stored = new Map(((existing?.data.lines as PayLine[] | undefined) ?? []).map((l) => [l.employeeId, l] as const));
    const src: PayLine[] = fresh ? await buildLines(ctx, month) : ((data.lines as PayLine[] | undefined) ?? []).flatMap((l) => { const s = stored.get(l.employeeId); return s ? [{ ...s, allowances: l.allowances ?? s.allowances, deductions: l.deductions ?? s.deductions }] : []; });
    const lines = src.map((l) => { const base = Number(l.base ?? 0), al = Number(l.allowances ?? 0), de = Number(l.deductions ?? 0); return { ...l, base, allowances: al, deductions: de, net: Math.max(0, base + al - de) }; });
    if (new Set(lines.map((l) => l.employeeId)).size !== lines.length) ctx.fail(400, 'VALIDATION_ERROR', 'An employee appears twice in the payroll', 'lines');
    if (next === 'approved' && !lines.length) ctx.fail(409, 'EMPTY_PAYROLL', 'There is nobody to pay in this payroll');
    return { ...data, month, status: next, lines, employeeCount: lines.length, totalBase: lines.reduce((n, l) => n + l.base, 0), totalNet: lines.reduce((n, l) => n + l.net, 0) };
  },
  afterSave: async (ctx, { record, previous }) => {
    if (record.data.status !== 'paid' || previous?.data.status === 'paid') return;
    // the salaries become one expense: its own hooks post it to the books (expenses / till or bank) and to the old ledger
    const e = await ctx.createFull('expense', { category: 'salaries', amount: Number(record.data.totalNet), date: today(ctx), method: record.data.method === 'cash' ? 'cash' : 'bank', cashAccountId: record.data.cashAccountId, vendor: `payroll ${record.data.month}`, note: `${record.code}` });
    await ctx.patch(record.id, { expenseId: e.id, paidAt: ctx.now.toISOString() });
  },
  beforeDelete: (ctx, rec) => { if (rec.data.status !== 'draft') ctx.fail(409, 'LOCKED', 'Only a draft payroll can be deleted'); } };

const SCORES = ['quality', 'delivery', 'teamwork', 'initiative'] as const;
/** Tasks of an employee: done, and still open past their due date (a snapshot written into the review). */
export async function taskRecord(ctx: HookCtx, employeeId: string, day: string) {
  const all = await ctx.find('task', { assigneeId: employeeId }); return { done: all.filter((t) => t.data.status === 'done').length, overdue: all.filter((t) => t.data.status !== 'done' && t.data.dueDate && String(t.data.dueDate) < day).length };
}
/** A performance review: four 1-5 scores, an overall score, and the employee's task record at the time of the review. Final reviews are kept as they are. */
export const performanceReview: EntityDef = { key: 'performanceReview', module: 'reviews', labelEn: 'Performance review', labelAr: 'تقييم أداء', titleField: '$code', subtitleField: 'period', autoCode: 'RV-', sensitive: true,
  filterable: ['employeeId', 'period', 'status'], immutableWhen: { field: 'status', values: ['final'] }, ownRows: { roles: ['employee'], field: 'employeeId', from: 'employee', team: DEPARTMENT_MANAGERS },
  fields: { employeeId: { type: 'ref', entity: 'employee', required: true }, period: { type: 'string', required: true, max: 20 }, reviewerId: { type: 'ref', entity: 'employee' },
    quality: { type: 'int', min: 1, max: 5, required: true }, delivery: { type: 'int', min: 1, max: 5, required: true }, teamwork: { type: 'int', min: 1, max: 5, required: true }, initiative: { type: 'int', min: 1, max: 5, required: true },
    overall: { type: 'int', readonly: true }, tasksDone: { type: 'int', readonly: true }, tasksOverdue: { type: 'int', readonly: true }, strengths: { type: 'text', max: 2000 }, improvements: { type: 'text', max: 2000 },
    status: { type: 'enum', values: ['draft', 'final'], default: 'draft' } },
  beforeSave: async (ctx, { data, existing }) => {
    if (data.reviewerId && data.reviewerId === data.employeeId) ctx.fail(400, 'VALIDATION_ERROR', 'An employee cannot review themselves', 'reviewerId');
    if ((await ctx.find('performanceReview', { employeeId: data.employeeId, period: data.period })).some((r) => r.id !== existing?.id)) ctx.fail(409, 'DUPLICATE', 'This employee already has a review for this period');
    const overall = Math.round((SCORES.reduce((n, k) => n + Number(data[k]), 0) / SCORES.length) * 100); // 1.00-5.00 stored as 100-500
    const tr = await taskRecord(ctx, String(data.employeeId), today(ctx));
    return { ...data, overall, tasksDone: tr.done, tasksOverdue: tr.overdue };
  } };

export const BUSINESS_HR_ENTITIES: EntityDef[] = [department, leaveRequest, payrollRun, performanceReview];
