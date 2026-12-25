import type { RecordRow } from './framework';
import { accountingSummary } from './shared/books';
import type { Cell, Sheet } from '../xlsx';

// Business performance report (plan 7.7, "reports and dashboard"): one period against the period of the same length just
// before it. Every figure comes from records that already exist (journal, invoices, payments, deals, projects, tasks,
// attendance); nothing here is stored. Pure: the route reads the rows (bounded), this file only adds them up.

export interface InsightRows {
  accounts: RecordRow[]; entries: RecordRow[]; invoices: RecordRow[]; payments: RecordRow[]; customers: RecordRow[]; deals: RecordRow[];
  projects: RecordRow[]; costs: RecordRow[]; services: RecordRow[];
  /** only when the caller may see people data (hr or attendance read); otherwise the staff section is left out */
  employees?: RecordRow[]; tasks?: RecordRow[]; attendance?: RecordRow[];
}
export interface Period { from: string; to: string }

const DAY = 86_400_000;
const iso = (t: number) => new Date(t).toISOString().slice(0, 10);
const day = (s: string) => Date.parse(`${s}T00:00:00Z`);
/** The period of the same number of days that ends the day before `from`. */
export function previousPeriod(p: Period): Period { const len = Math.round((day(p.to) - day(p.from)) / DAY) + 1; return { from: iso(day(p.from) - len * DAY), to: iso(day(p.from) - DAY) }; }
/** `from`/`to` from the query when both are valid dates (to >= from, at most 2 years); otherwise the current calendar month. */
export function periodOf(from: unknown, to: unknown, today: string): Period {
  const ok = (v: unknown): v is string => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(day(v));
  if (ok(from) && ok(to) && from <= to && day(to) - day(from) <= 731 * DAY) return { from, to };
  const m = today.slice(0, 7); const last = new Date(Date.UTC(Number(m.slice(0, 4)), Number(m.slice(5, 7)), 0)).getUTCDate();
  return { from: `${m}-01`, to: `${m}-${String(last).padStart(2, '0')}` };
}
const inP = (d: string | undefined, p: Period) => !!d && d.slice(0, 10) >= p.from && d.slice(0, 10) <= p.to;
const billed = (i: RecordRow) => !['draft', 'cancelled'].includes(String(i.data.status));
const n = (v: unknown) => Number(v ?? 0) || 0;
const closedOn = (d: RecordRow) => String(d.data.closedAt ?? d.updatedAt);
const paidOn = (x: RecordRow) => String(x.data.paidAt ?? x.createdAt);

function figures(r: InsightRows, p: Period) {
  const pl = accountingSummary(r.accounts, r.entries, p.from, p.to).profitAndLoss;
  const won = r.deals.filter((d) => d.data.stage === 'won' && inP(closedOn(d), p)); const lost = r.deals.filter((d) => d.data.stage === 'lost' && inP(closedOn(d), p));
  return {
    revenue: pl.revenue, expenses: pl.expenses, netProfit: pl.netProfit,
    invoiced: r.invoices.filter((i) => billed(i) && inP(i.createdAt, p)).reduce((a, i) => a + n(i.data.total), 0),
    collected: r.payments.filter((x) => inP(paidOn(x), p)).reduce((a, x) => a + n(x.data.amount), 0),
    newCustomers: r.customers.filter((c) => inP(c.createdAt, p)).length,
    dealsWon: won.length, wonValue: won.reduce((a, d) => a + n(d.data.value), 0), dealsLost: lost.length,
    winRateBp: won.length + lost.length ? Math.round((won.length * 10_000) / (won.length + lost.length)) : 0,
    projectsStarted: r.projects.filter((x) => inP(String(x.data.startDate ?? x.createdAt), p)).length,
    projectsCompleted: r.projects.filter((x) => x.data.status === 'completed' && inP(x.updatedAt, p)).length,
    projectCosts: r.costs.filter((c) => inP(String(c.data.date ?? c.createdAt), p)).reduce((a, c) => a + n(c.data.amount), 0),
  };
}

export interface Anomaly { metric: 'revenue' | 'expenses' | 'collected'; current: number; previous: number; changePct: number }
/** Sharp moves against the previous period of the same length: 30% or more. A drop is only judged once the period has ended. */
export function anomaliesOf(current: Record<Anomaly['metric'], number>, previous: Record<Anomaly['metric'], number>, ended: boolean): Anomaly[] {
  return (['revenue', 'expenses', 'collected'] as const).flatMap((metric) => {
    const cur = current[metric], prev = previous[metric]; if (prev <= 0) return [];
    const changePct = Math.round(((cur - prev) * 100) / prev);
    return (metric === 'expenses' ? changePct >= 30 : ended && changePct <= -30) ? [{ metric, current: cur, previous: prev, changePct }] : [];
  });
}

export function computeInsights(r: InsightRows, p: Period, today: string) {
  const prev = previousPeriod(p); const current = figures(r, p); const previous = figures(r, prev);
  const open = r.deals.filter((d) => !['won', 'lost'].includes(String(d.data.stage)));
  const live = r.projects.filter((x) => ['planning', 'active'].includes(String(x.data.status)));
  const now = { openDeals: open.length, pipeline: open.reduce((a, d) => a + n(d.data.value), 0), weightedPipeline: open.reduce((a, d) => a + n(d.data.weightedValue), 0),
    activeProjects: live.length, overdueProjects: live.filter((x) => x.data.endDate && String(x.data.endDate) < today).length,
    receivable: r.invoices.filter(billed).reduce((a, i) => a + Math.max(0, n(i.data.total) - n(i.data.paidAmount)), 0) };

  // services: what the projects of each service billed and cost in the period
  const projectById = new Map(r.projects.map((x) => [x.id, x] as const)); const serviceName = new Map(r.services.map((s) => [s.id, String(s.data.name)] as const));
  const svc = new Map<string, { projects: Set<string>; invoiced: number; costs: number }>();
  const svcOf = (projectId: unknown) => { const pj = projectById.get(String(projectId)); const k = pj?.data.serviceId ? String(pj.data.serviceId) : ''; if (!k) return undefined; const x = svc.get(k) ?? { projects: new Set<string>(), invoiced: 0, costs: 0 }; svc.set(k, x); x.projects.add(pj!.id); return x; };
  for (const i of r.invoices) if (billed(i) && inP(i.createdAt, p) && i.data.projectId) { const x = svcOf(i.data.projectId); if (x) x.invoiced += n(i.data.total); }
  for (const c of r.costs) if (inP(String(c.data.date ?? c.createdAt), p)) { const x = svcOf(c.data.projectId); if (x) x.costs += n(c.data.amount); }
  const services = [...svc].map(([id, x]) => ({ id, name: serviceName.get(id) ?? id, projects: x.projects.size, invoiced: x.invoiced, costs: x.costs, margin: x.invoiced - x.costs }))
    .sort((a, b) => b.margin - a.margin).slice(0, 20);

  // customers: billed in the period minus what their projects cost in the period
  const custName = new Map(r.customers.map((c) => [c.id, String(c.data.company || c.data.name)] as const)); const cu = new Map<string, { invoiced: number; costs: number; collected: number }>();
  const cOf = (id: unknown) => { const k = String(id ?? ''); if (!k) return undefined; const x = cu.get(k) ?? { invoiced: 0, costs: 0, collected: 0 }; cu.set(k, x); return x; };
  const invById = new Map(r.invoices.map((i) => [i.id, i] as const));
  for (const i of r.invoices) if (billed(i) && inP(i.createdAt, p)) cOf(i.data.customerId)!.invoiced += n(i.data.total);
  for (const x of r.payments) if (inP(paidOn(x), p)) { const i = invById.get(String(x.data.invoiceId)); const c = i && cOf(i.data.customerId); if (c) c.collected += n(x.data.amount); }
  for (const c of r.costs) if (inP(String(c.data.date ?? c.createdAt), p)) { const pj = projectById.get(String(c.data.projectId)); const x = pj && cOf(pj.data.customerId); if (x) x.costs += n(c.data.amount); }
  const customers = [...cu].map(([id, x]) => ({ id, name: custName.get(id) ?? id, ...x, margin: x.invoiced - x.costs })).filter((x) => x.invoiced || x.costs)
    .sort((a, b) => b.margin - a.margin).slice(0, 10);

  // staff: tasks done in the period (a done task's last change), open and late now, minutes attended in the period
  let staff: { id: string; name: string; done: number; open: number; overdue: number; minutes: number; onTimeBp: number }[] | undefined;
  if (r.employees && r.tasks && r.attendance) {
    const s = new Map<string, { id: string; name: string; done: number; open: number; overdue: number; minutes: number; late: number }>(r.employees.filter((e) => e.data.status !== 'inactive').map((e) => [e.id, { id: e.id, name: String(e.data.name), done: 0, open: 0, overdue: 0, minutes: 0, late: 0 }]));
    for (const t of r.tasks) {
      const x = s.get(String(t.data.assigneeId)); if (!x) continue;
      if (t.data.status === 'done') { if (inP(t.updatedAt, p)) { x.done += 1; if (t.data.dueDate && t.updatedAt.slice(0, 10) > String(t.data.dueDate)) x.late += 1; } }
      else { x.open += 1; if (t.data.dueDate && String(t.data.dueDate) < today) x.overdue += 1; }
    }
    for (const a of r.attendance) { const x = s.get(String(a.data.employeeId)); if (x && inP(String(a.data.date), p)) x.minutes += n(a.data.minutes); }
    staff = [...s.values()].map(({ late, ...x }) => ({ ...x, onTimeBp: x.done ? Math.round(((x.done - late) * 10_000) / x.done) : 0 }))
      .sort((a, b) => b.done - a.done || a.overdue - b.overdue || a.name.localeCompare(b.name));
  }

  // six calendar months ending with the month of `to`
  const trend: { month: string; revenue: number; expenses: number; invoiced: number; collected: number }[] = [];
  const y = Number(p.to.slice(0, 4)), m = Number(p.to.slice(5, 7));
  for (let k = 5; k >= 0; k--) {
    const d = new Date(Date.UTC(y, m - 1 - k, 1)); const mm = d.toISOString().slice(0, 7); const end = iso(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)); const q = { from: `${mm}-01`, to: end };
    const pl = accountingSummary(r.accounts, r.entries, q.from, q.to).profitAndLoss;
    trend.push({ month: mm, revenue: pl.revenue, expenses: pl.expenses, invoiced: r.invoices.filter((i) => billed(i) && inP(i.createdAt, q)).reduce((a, i) => a + n(i.data.total), 0), collected: r.payments.filter((x) => inP(paidOn(x), q)).reduce((a, x) => a + n(x.data.amount), 0) });
  }
  return { period: p, previousPeriod: prev, anomalies: anomaliesOf(current, previous, p.to < today), current, previous, now, services, customers, staff: staff ?? null, trend, booksStarted: r.accounts.length > 0 };
}
export type Insights = Awaited<ReturnType<typeof computeInsights>>;

/** The same report as spreadsheet sheets (money in currency units), Arabic or English. */
export function insightSheets(x: Insights, ar: boolean): Sheet[] {
  const L = (a: string, e: string) => (ar ? a : e); const M = (v: number) => v / 100; const pct = (bp: number) => `${(bp / 100).toFixed(1)}%`;
  const change = (a: number, b: number) => (b ? `${(((a - b) / Math.abs(b)) * 100).toFixed(1)}%` : '—');
  const rows: [string, string, keyof Insights['current'], boolean][] = [
    ['الإيرادات (الدفاتر)', 'Revenue (books)', 'revenue', true], ['المصروفات (الدفاتر)', 'Expenses (books)', 'expenses', true], ['صافي الربح', 'Net profit', 'netProfit', true],
    ['المفوتر', 'Invoiced', 'invoiced', true], ['المحصّل', 'Collected', 'collected', true], ['تكاليف المشاريع', 'Project costs', 'projectCosts', true],
    ['عملاء جدد', 'New customers', 'newCustomers', false], ['صفقات مكسوبة', 'Deals won', 'dealsWon', false], ['قيمة الصفقات المكسوبة', 'Value of deals won', 'wonValue', true],
    ['صفقات خاسرة', 'Deals lost', 'dealsLost', false], ['مشاريع بدأت', 'Projects started', 'projectsStarted', false], ['مشاريع اكتملت', 'Projects completed', 'projectsCompleted', false]];
  const summary: Cell[][] = [[L('المؤشر', 'Measure'), `${x.period.from} → ${x.period.to}`, `${x.previousPeriod.from} → ${x.previousPeriod.to}`, L('التغيّر', 'Change')],
    ...rows.map(([a, e, k, money]) => { const c = x.current[k], o = x.previous[k]; return [L(a, e), money ? M(c) : c, money ? M(o) : o, change(c, o)]; }),
    [L('نسبة الفوز بالصفقات', 'Win rate'), pct(x.current.winRateBp), pct(x.previous.winRateBp), ''],
    [], [L('الوضع الآن', 'Right now'), '', '', ''],
    [L('صفقات مفتوحة', 'Open deals'), x.now.openDeals], [L('قيمة الصفقات المفتوحة', 'Open pipeline'), M(x.now.pipeline)], [L('القيمة المرجّحة', 'Weighted pipeline'), M(x.now.weightedPipeline)],
    [L('مشاريع جارية', 'Live projects'), x.now.activeProjects], [L('مشاريع متأخرة', 'Late projects'), x.now.overdueProjects], [L('مستحق على العملاء', 'Owed by customers'), M(x.now.receivable)]];
  const sheets: Sheet[] = [{ name: L('الملخص', 'Summary'), rtl: ar, rows: summary },
    { name: L('الاتجاه الشهري', 'Monthly trend'), rtl: ar, rows: [[L('الشهر', 'Month'), L('الإيرادات', 'Revenue'), L('المصروفات', 'Expenses'), L('المفوتر', 'Invoiced'), L('المحصّل', 'Collected')], ...x.trend.map((t) => [t.month, M(t.revenue), M(t.expenses), M(t.invoiced), M(t.collected)])] },
    { name: L('الخدمات', 'Services'), rtl: ar, rows: [[L('الخدمة', 'Service'), L('المشاريع', 'Projects'), L('المفوتر', 'Invoiced'), L('التكاليف', 'Costs'), L('الهامش', 'Margin')], ...x.services.map((s) => [s.name, s.projects, M(s.invoiced), M(s.costs), M(s.margin)])] },
    { name: L('أربح العملاء', 'Top customers'), rtl: ar, rows: [[L('العميل', 'Customer'), L('المفوتر', 'Invoiced'), L('المحصّل', 'Collected'), L('التكاليف', 'Costs'), L('الهامش', 'Margin')], ...x.customers.map((c) => [c.name, M(c.invoiced), M(c.collected), M(c.costs), M(c.margin)])] }];
  if (x.staff) sheets.push({ name: L('إنتاجية الفريق', 'Team output'), rtl: ar, rows: [[L('الموظف', 'Employee'), L('مهام منجزة', 'Tasks done'), L('في الموعد', 'On time'), L('مهام مفتوحة', 'Open tasks'), L('متأخرة', 'Late'), L('ساعات الحضور', 'Hours attended')], ...x.staff.map((s) => [s.name, s.done, pct(s.onTimeBp), s.open, s.overdue, Math.round(s.minutes / 6) / 10])] });
  return sheets;
}
