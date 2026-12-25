import { describe, expect, it } from 'vitest';
import { inflateRawSync } from 'node:zlib';
import { and, eq } from 'drizzle-orm';
import { notificationOutbox, notifications } from '@codela/db';
import request from 'supertest';
import { setup, tenantClient, employeeAgent, type TC } from './_helpers';
import { queueBusinessAlerts } from '../src/business-alerts';
import { periodOf, previousPeriod } from '../src/products/business-insights';
import { xlsx } from '../src/xlsx';
import { testRun } from './_db';

// Phase 7, step 6 (plan 7.7): HR (departments, leave, payroll, reviews, freelancers), automations, alerts, Excel export and the performance report.
const day = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);
const month = day(0).slice(0, 7);
async function staff(g: TC) {
  const dep = (await g.create('department', { name: 'Design' })).body.data;
  const a = (await g.create('employee', { name: 'Aya', email: 'emp@alpha.test', salary: 300000, departmentId: dep.id, annualLeaveDays: 5 })).body.data;
  const b = (await g.create('employee', { name: 'Bob', salary: 600000 })).body.data;
  const f = (await g.create('employee', { name: 'Free', kind: 'freelancer', salary: 999999 })).body.data;
  return { dep, a, b, f };
}
/** the files inside an .xlsx (a zip): name -> text */
function unzip(buf: Buffer): Record<string, string> {
  const out: Record<string, string> = {}; let i = 0;
  while (buf.readUInt32LE(i) === 0x04034b50) {
    const method = buf.readUInt16LE(i + 8), size = buf.readUInt32LE(i + 18), nameLen = buf.readUInt16LE(i + 26), extra = buf.readUInt16LE(i + 28);
    const name = buf.subarray(i + 30, i + 30 + nameLen).toString(); const body = buf.subarray(i + 30 + nameLen + extra, i + 30 + nameLen + extra + size);
    out[name] = (method === 8 ? inflateRawSync(body) : body).toString('utf8'); i += 30 + nameLen + extra + size;
  }
  return out;
}

describe('HR: departments, leave, payroll, reviews', () => {
  it('an employee takes the department name; freelancers are staff of another kind', async () => {
    const g = await tenantClient(setup().app, 'alpha', 'business'); const x = await staff(g);
    expect(x.a.data).toMatchObject({ department: 'Design', kind: 'staff' }); expect(x.f.data.kind).toBe('freelancer');
    expect((await g.create('department', { name: 'Design' })).status).toBe(409); // names are unique
  });
  it('leave: no overlap, annual leave within the allowance, decided requests are locked, a started leave cannot be cancelled', async () => {
    const { app } = setup(); const g = await tenantClient(app, 'alpha', 'business'); const x = await staff(g);
    expect((await g.create('leaveRequest', { employeeId: x.a.id, fromDate: day(10), toDate: day(5) })).status).toBe(400);
    const l1 = (await g.create('leaveRequest', { employeeId: x.a.id, type: 'annual', fromDate: day(10), toDate: day(12) })).body.data; expect(l1.data).toMatchObject({ days: 3, status: 'pending' });
    expect((await g.create('leaveRequest', { employeeId: x.a.id, type: 'sick', fromDate: day(12), toDate: day(13) })).body.error.code).toBe('LEAVE_OVERLAP');
    expect((await g.patch('leaveRequest', l1.id, { status: 'approved' })).body.data.data.decidedAt).toBeTruthy();
    expect((await g.patch('leaveRequest', l1.id, { toDate: day(14) })).body.error.code).toBe('LOCKED');
    const y = Number(day(40).slice(0, 4)) === Number(day(10).slice(0, 4)); // same calendar year: only 2 annual days are left
    if (y) expect((await g.create('leaveRequest', { employeeId: x.a.id, type: 'annual', fromDate: day(40), toDate: day(42) })).body.error.code).toBe('LEAVE_BALANCE');
    const l2 = (await g.create('leaveRequest', { employeeId: x.b.id, type: 'sick', fromDate: day(0), toDate: day(1) })).body.data; await g.patch('leaveRequest', l2.id, { status: 'approved' });
    expect((await g.patch('leaveRequest', l2.id, { status: 'cancelled' })).body.error.code).toBe('LEAVE_STARTED');
    expect((await g.patch('leaveRequest', l1.id, { status: 'cancelled' })).status).toBe(200); // not started yet
  });
  it('a plain employee files and sees only their own leave and cannot approve it', async () => {
    const { app } = setup(); const g = await tenantClient(app, 'alpha', 'business'); const x = await staff(g); const emp = await employeeAgent(app, g, 'alpha');
    await g.create('leaveRequest', { employeeId: x.b.id, fromDate: day(3), toDate: day(3) });
    const mine = await emp.agent.post('/api/v1/tenant/p/leaveRequest').set('x-csrf-token', emp.csrf).send({ employeeId: x.b.id, type: 'sick', fromDate: day(20), toDate: day(20) });
    expect(mine.status).toBe(201); expect(mine.body.data.data.employeeId).toBe(x.a.id); // forced to their own record
    const list = await emp.agent.get('/api/v1/tenant/p/leaveRequest'); expect(list.body.data.map((r: { data: { employeeId: string } }) => r.data.employeeId)).toEqual([x.a.id]);
    expect((await emp.agent.patch(`/api/v1/tenant/p/leaveRequest/${mine.body.data.id}`).set('x-csrf-token', emp.csrf).send({ status: 'approved' })).status).toBe(403);
  });
  it('payroll: built from salaried staff, a day off pay per absence and unpaid day, one per month, locked after approval, paying it records one expense in the books', async () => {
    const g = await tenantClient(setup().app, 'alpha', 'business'); const x = await staff(g);
    const first = `${month}-01`; await g.create('attendance', { employeeId: x.a.id, date: first, status: 'absent' });
    expect((await g.create('payrollRun', { month: '2026-13' })).status).toBe(400);
    const pr = (await g.create('payrollRun', { month })).body.data; const lines = pr.data.lines as { employeeId: string; base: number; deductions: number; net: number; absentDays: number }[];
    expect(lines.map((l) => l.employeeId).sort()).toEqual([x.a.id, x.b.id].sort()); // the freelancer is not on the payroll
    expect(lines.find((l) => l.employeeId === x.a.id)).toMatchObject({ base: 300000, absentDays: 1, deductions: 10000, net: 290000 });
    expect((await g.create('payrollRun', { month })).body.error.code).toBe('DUPLICATE');
    // only adjustments are taken from the client: a forged salary is ignored, an omitted deduction keeps the stored one
    const upd = await g.patch('payrollRun', pr.id, { lines: lines.map((l) => (l.employeeId === x.a.id ? { employeeId: l.employeeId, base: 9_999_999, allowances: 5000 } : l)) });
    expect(upd.status).toBe(200); expect(upd.body.data.data.lines.find((l: { employeeId: string }) => l.employeeId === x.a.id)).toMatchObject({ base: 300000, allowances: 5000, deductions: 10000, net: 295000 });
    expect(upd.body.data.data.totalNet).toBe(295000 + 600000);
    expect((await g.patch('payrollRun', pr.id, { status: 'paid' })).body.error.code).toBe('INVALID_TRANSITION');
    expect((await g.patch('payrollRun', pr.id, { status: 'approved' })).status).toBe(200);
    expect((await g.patch('payrollRun', pr.id, { lines: [] })).body.error.code).toBe('LOCKED');
    expect((await g.del('payrollRun', pr.id)).body.error.code).toBe('LOCKED');
    const paid = (await g.patch('payrollRun', pr.id, { status: 'paid', method: 'bank' })).body.data; expect(paid.data.expenseId).toBeTruthy(); expect(paid.data.paidAt).toBeTruthy();
    const ex = (await g.get('expense', paid.data.expenseId)).body.data; expect(ex.data).toMatchObject({ category: 'salaries', amount: 895000, method: 'bank' });
    expect((await g.list('expense', '?category=salaries')).body.data).toHaveLength(1);
    const books = (await g.agent.get('/api/v1/tenant/business/accounting')).body.data; expect(books.profitAndLoss.expenses).toBe(895000);
  });
  it('reviews: scores make the overall mark, with the task record at that time; nobody reviews themselves; one per period; final is final', async () => {
    const g = await tenantClient(setup().app, 'alpha', 'business'); const x = await staff(g);
    await g.create('task', { title: 'Done', assigneeId: x.a.id, status: 'done' }); await g.create('task', { title: 'Late', assigneeId: x.a.id, dueDate: day(-2) });
    expect((await g.create('performanceReview', { employeeId: x.a.id, reviewerId: x.a.id, period: '2026-Q4', quality: 4, delivery: 4, teamwork: 4, initiative: 4 })).status).toBe(400);
    const rv = (await g.create('performanceReview', { employeeId: x.a.id, reviewerId: x.b.id, period: '2026-Q4', quality: 5, delivery: 3, teamwork: 4, initiative: 4 })).body.data;
    expect(rv.data).toMatchObject({ overall: 400, tasksDone: 1, tasksOverdue: 1 });
    expect((await g.create('performanceReview', { employeeId: x.a.id, period: '2026-Q4', quality: 1, delivery: 1, teamwork: 1, initiative: 1 })).body.error.code).toBe('DUPLICATE');
    expect((await g.create('performanceReview', { employeeId: x.a.id, period: 'x', quality: 6, delivery: 1, teamwork: 1, initiative: 1 })).status).toBe(400);
    await g.patch('performanceReview', rv.id, { status: 'final' }); expect((await g.patch('performanceReview', rv.id, { quality: 1 })).status).toBe(409);
  });
});

describe('automations', () => {
  it('a won deal opens one project and one draft contract; the accepted quotation of that deal does not open a second', async () => {
    const g = await tenantClient(setup().app, 'alpha', 'business'); const cu = (await g.create('customer', { name: 'Acme' })).body.data;
    const deal = (await g.create('deal', { customerId: cu.id, title: 'Website', value: 900000, stage: 'proposal' })).body.data;
    const q = (await g.create('quotation', { customerId: cu.id, dealId: deal.id, title: 'Website', lines: [{ description: 'Build', qty: 1, unitPrice: 900000 }] })).body.data;
    await g.patch('quotation', q.id, { status: 'sent' }); expect((await g.patch('quotation', q.id, { status: 'accepted' })).status).toBe(200);
    const d2 = (await g.get('deal', deal.id)).body.data; expect(d2.data.stage).toBe('won'); expect(d2.data.closedAt).toBeTruthy();
    const projects = (await g.list('project')).body.data; expect(projects).toHaveLength(1); expect(projects[0].data).toMatchObject({ customerId: cu.id, dealId: deal.id, budget: 900000 });
    const contracts = (await g.list('contract')).body.data; expect(contracts).toHaveLength(1); expect(contracts[0].data).toMatchObject({ projectId: projects[0].id, status: 'draft' });
    const n = (await g.agent.get('/api/v1/tenant/notifications')).body.data as { type: string }[] | undefined; if (n) expect(n.some((x) => x.type === 'workflow')).toBe(true);
  });
  it('a deal won without a quotation also starts the work; a lost deal does not', async () => {
    const g = await tenantClient(setup().app, 'alpha', 'business'); const cu = (await g.create('customer', { name: 'Acme' })).body.data;
    const w = (await g.create('deal', { customerId: cu.id, title: 'Retainer', value: 500000 })).body.data; const l = (await g.create('deal', { customerId: cu.id, title: 'Lost one', value: 1 })).body.data;
    await g.patch('deal', w.id, { stage: 'won' }); await g.patch('deal', l.id, { stage: 'lost' });
    expect((await g.list('project')).body.data.map((p: { data: { name: string } }) => p.data.name)).toEqual(['Retainer']); expect((await g.list('contract')).body.data).toHaveLength(1);
    expect((await g.get('deal', l.id)).body.data.data.closedAt).toBeTruthy();
  });
  it("a project for a service gets the service's standard tasks, dated from the start and given to the manager", async () => {
    const g = await tenantClient(setup().app, 'alpha', 'business'); const m = (await g.create('employee', { name: 'Mona' })).body.data;
    const s = (await g.create('service', { name: 'Web', taskTemplate: [{ title: 'Kick-off', days: 1 }, { title: 'Design', days: 7 }] })).body.data;
    const pj = (await g.create('project', { name: 'Shop', serviceId: s.id, managerId: m.id, startDate: '2027-01-10' })).body.data;
    const tasks = (await g.list('task', `?projectId=${pj.id}`)).body.data as { data: { title: string; dueDate: string; assigneeId: string } }[];
    expect(tasks.map((t) => [t.data.title, t.data.dueDate, t.data.assigneeId]).sort()).toEqual([['Design', '2027-01-17', m.id], ['Kick-off', '2027-01-11', m.id]]);
  });
});

describe('alerts', () => {
  it('late tasks and projects ending soon are e-mailed and shown once, however often the job runs', async () => {
    const { app, db } = setup(); const g = await tenantClient(app, 'alpha', 'business');
    const m = (await g.create('employee', { name: 'Mona', email: 'mona@alpha.test' })).body.data; const e = (await g.create('employee', { name: 'Eve', email: 'eve@alpha.test' })).body.data;
    const pj = (await g.create('project', { name: 'Shop', managerId: m.id, status: 'active', endDate: day(2) })).body.data;
    await g.create('task', { title: 'Late one', projectId: pj.id, assigneeId: e.id, dueDate: day(-3) }); await g.create('task', { title: 'Fine', assigneeId: e.id, dueDate: day(3) }); await g.create('task', { title: 'Done late', assigneeId: e.id, dueDate: day(-3), status: 'done' });
    const n1 = await queueBusinessAlerts(db); expect(n1).toBeGreaterThan(0); expect(await queueBusinessAlerts(db)).toBe(0);
    const mail = (await db.select().from(notificationOutbox).where(eq(notificationOutbox.tenantId, g.tenantId))).map((x) => [x.toAddr, x.template]);
    expect(mail).toEqual(expect.arrayContaining([['eve@alpha.test', 'task_overdue'], ['mona@alpha.test', 'task_overdue'], ['mona@alpha.test', 'deadline_soon']]));
    expect(mail.filter(([, t]) => t === 'task_overdue')).toHaveLength(2); // the done task and the future one are not late
    expect((await db.select().from(notifications).where(and(eq(notifications.tenantId, g.tenantId), eq(notifications.type, 'task_overdue'))))).toHaveLength(1);
  });
});

describe('Excel export', () => {
  it('writes a valid workbook with translated headings, labelled values and names for references', async () => {
    const { app } = setup(); const g = await tenantClient(app, 'alpha', 'business'); const cu = (await g.create('customer', { name: 'Acme <b>' })).body.data;
    await g.create('deal', { customerId: cu.id, title: '=HYPERLINK("x")', value: 123456, stage: 'qualified' });
    const r = await g.agent.get('/api/v1/tenant/p/deal/export.xlsx?lang=ar').buffer(true).parse((res, cb) => { const c: Buffer[] = []; res.on('data', (d: Buffer) => c.push(d)); res.on('end', () => cb(null, Buffer.concat(c))); });
    expect(r.status).toBe(200); expect(r.headers['content-type']).toContain('spreadsheetml'); const files = unzip(r.body as Buffer);
    expect(Object.keys(files)).toEqual(expect.arrayContaining(['[Content_Types].xml', 'xl/workbook.xml', 'xl/worksheets/sheet1.xml']));
    const sheet = files['xl/worksheets/sheet1.xml']; expect(sheet).toContain('rightToLeft="1"'); expect(sheet).toContain('المرحلة'); expect(sheet).toContain('مؤهَّل');
    expect(sheet).toContain('Acme &lt;b&gt;'); expect(sheet).toContain('1234.56'); expect(sheet).not.toContain('<f>'); // text stays text, never a formula
    expect((await g.agent.get('/api/v1/tenant/p/deal/export.csv')).text).toContain("\"'=HYPERLINK");
  });
  it('an employee exports only their own rows, and only with the export permission', async () => {
    const { app } = setup(); const g = await tenantClient(app, 'alpha', 'business'); const x = await staff(g); const emp = await employeeAgent(app, g, 'alpha');
    await g.create('task', { title: 'Mine', assigneeId: x.a.id }); await g.create('task', { title: 'Theirs', assigneeId: x.b.id });
    const r = await emp.agent.get('/api/v1/tenant/p/task/export.csv');
    if (r.status === 200) { expect(r.text).toContain('Mine'); expect(r.text).not.toContain('Theirs'); } else expect(r.status).toBe(403);
    expect((await emp.agent.get('/api/v1/tenant/p/employee/export.xlsx')).status).toBe(403);
  });
  it('the writer escapes text and builds one sheet per table', () => {
    const files = unzip(xlsx([{ name: 'A/B', rows: [['x', 1], ['<&>', null]] }, { name: 'Two', rows: [] }]));
    expect(files['xl/workbook.xml'].match(/<sheet /g)).toHaveLength(2); expect(files['xl/workbook.xml']).not.toContain('A/B'); // "/" is not allowed in a sheet name
    expect(files['xl/worksheets/sheet1.xml']).toContain('&lt;&amp;&gt;'); expect(files['xl/worksheets/sheet2.xml']).toBeTruthy();
  });
});

describe('performance report', () => {
  it('periods: the default is this month, and the comparison is the same length just before', () => {
    expect(periodOf(undefined, undefined, '2026-02-14')).toEqual({ from: '2026-02-01', to: '2026-02-28' });
    expect(periodOf('2026-03-10', '2026-03-01', '2026-02-14')).toEqual({ from: '2026-02-01', to: '2026-02-28' }); // backwards: ignored
    expect(previousPeriod({ from: '2026-03-01', to: '2026-03-31' })).toEqual({ from: '2026-01-29', to: '2026-02-28' });
    expect(previousPeriod({ from: '2026-12-08', to: '2026-12-14' })).toEqual({ from: '2026-12-01', to: '2026-12-07' });
  });
  it('adds up money, sales, projects, services, customers and the team for the period against the one before', async () => {
    const { app } = setup(); const g = await tenantClient(app, 'alpha', 'business');
    const cu = (await g.create('customer', { name: 'Acme' })).body.data; const m = (await g.create('employee', { name: 'Mona' })).body.data;
    const s = (await g.create('service', { name: 'Web' })).body.data; const pj = (await g.create('project', { name: 'Shop', customerId: cu.id, serviceId: s.id, managerId: m.id, status: 'active', endDate: day(-1) })).body.data;
    const inv = (await g.create('invoice', { customerId: cu.id, projectId: pj.id, lines: [{ description: 'Build', unitPrice: 100000, qty: 1 }] })).body.data; await g.patch('invoice', inv.id, { status: 'issued' });
    await g.create('payment', { invoiceId: inv.id, amount: 40000, method: 'cash' }); await g.create('projectCost', { projectId: pj.id, amount: 30000 });
    await g.create('expense', { category: 'rent', amount: 20000, date: day(0) }); const dl = (await g.create('deal', { customerId: cu.id, title: 'Big', value: 500000 })).body.data; await g.patch('deal', dl.id, { stage: 'won' });
    await g.create('deal', { customerId: cu.id, title: 'Open', value: 70000, stage: 'proposal' }); await g.create('task', { title: 'T', assigneeId: m.id, status: 'done' });
    const r = await g.agent.get('/api/v1/tenant/business/insights'); expect(r.status).toBe(200); const d = r.body.data;
    expect(d.current).toMatchObject({ invoiced: 100000, collected: 40000, newCustomers: 1, dealsWon: 1, wonValue: 500000, projectCosts: 30000 });
    expect(d.current.expenses).toBeGreaterThanOrEqual(20000); expect(d.previous).toMatchObject({ invoiced: 0, dealsWon: 0 });
    expect(d.now).toMatchObject({ openDeals: 1, pipeline: 70000, overdueProjects: 1, receivable: 60000 });
    expect(d.services[0]).toMatchObject({ name: 'Web', invoiced: 100000, costs: 30000, margin: 70000 }); expect(d.customers[0]).toMatchObject({ name: 'Acme', margin: 70000, collected: 40000 });
    expect(d.staff.find((x: { name: string }) => x.name === 'Mona')).toMatchObject({ done: 1 }); expect(d.trend).toHaveLength(6);
    const xl = await g.agent.get('/api/v1/tenant/business/insights.xlsx?lang=en').buffer(true).parse((res, cb) => { const c: Buffer[] = []; res.on('data', (b: Buffer) => c.push(b)); res.on('end', () => cb(null, Buffer.concat(c))); });
    expect(xl.status).toBe(200); const files = unzip(xl.body as Buffer); expect(files['xl/workbook.xml']).toContain('Monthly trend'); expect(files['xl/worksheets/sheet1.xml']).toContain('Invoiced');
    const pg = await g.agent.get('/api/v1/tenant/business/insights/print?from=2026-01-01&to=2026-12-31'); expect(pg.status).toBe(200); expect(pg.text).toContain('dir="rtl"'); expect(pg.text).toContain('2026-01-01');
  });
  it('is only for people who can see sales and invoices', async () => {
    const { app } = setup(); const g = await tenantClient(app, 'alpha', 'business'); const emp = await employeeAgent(app, g, 'alpha');
    expect((await emp.agent.get('/api/v1/tenant/business/insights')).status).toBe(403); expect((await emp.agent.get('/api/v1/tenant/business/insights.xlsx')).status).toBe(403);
    const med = await tenantClient(app, 'beta', 'medical'); expect((await med.agent.get('/api/v1/tenant/business/insights')).status).toBe(404);
  });
});

describe('department managers, the lead-to-deal step and the achievements record', () => {
  async function login(app: Parameters<typeof request.agent>[0], g: TC, email: string, role: string) {
    expect((await g.post('/api/v1/tenant/employees', { name: role, email, password: 'Emp-Pass-1234!', role })).status).toBe(201);
    const agent = request.agent(app); const l = await agent.post('/api/v1/auth/login').send({ email, password: 'Emp-Pass-1234!' }); const csrf = l.body.data.csrfToken as string;
    return { get: (u: string) => agent.get(`/api/v1/tenant${u}`), post: (u: string, b: object) => agent.post(`/api/v1/tenant${u}`).set('x-csrf-token', csrf).send(b), patch: (u: string, b: object) => agent.patch(`/api/v1/tenant${u}`).set('x-csrf-token', csrf).send(b) };
  }
  it("a department manager sees and decides their department's leave, reviews and attendance — and not their own leave", async () => {
    const { app } = setup(); const g = await tenantClient(app, 'alpha', 'business');
    const mona = (await g.create('employee', { name: 'Mona', email: 'pm@alpha.test' })).body.data; const dep = (await g.create('department', { name: 'Dev', managerId: mona.id })).body.data;
    const a = (await g.create('employee', { name: 'In team', departmentId: dep.id })).body.data; const b = (await g.create('employee', { name: 'Other team' })).body.data;
    const la = (await g.create('leaveRequest', { employeeId: a.id, fromDate: day(30), toDate: day(31) })).body.data; const lb = (await g.create('leaveRequest', { employeeId: b.id, fromDate: day(30), toDate: day(31) })).body.data;
    const lm = (await g.create('leaveRequest', { employeeId: mona.id, fromDate: day(40), toDate: day(40) })).body.data;
    await g.create('attendance', { employeeId: a.id, date: day(-1) }); await g.create('attendance', { employeeId: b.id, date: day(-1) });
    const pm = await login(app, g, 'pm@alpha.test', 'project_manager');
    const ids = (await pm.get('/p/leaveRequest')).body.data.map((r: { id: string }) => r.id).sort(); expect(ids).toEqual([la.id, lm.id].sort());
    expect((await pm.get(`/p/leaveRequest/${lb.id}`)).status).toBe(404);
    expect((await pm.get('/p/attendance')).body.data.map((r: { data: { employeeId: string } }) => r.data.employeeId)).toEqual([a.id]);
    expect((await pm.patch(`/p/leaveRequest/${la.id}`, { status: 'approved' })).status).toBe(200);
    expect((await pm.patch(`/p/leaveRequest/${lb.id}`, { status: 'approved' })).status).toBe(404);
    expect((await pm.patch(`/p/leaveRequest/${lm.id}`, { status: 'approved' })).status).toBe(403); // nobody approves their own leave
    expect((await pm.post('/p/performanceReview', { employeeId: b.id, reviewerId: mona.id, period: 'Q1', quality: 3, delivery: 3, teamwork: 3, initiative: 3 })).status).toBe(403); // not in their department
    const ok = await pm.post('/p/performanceReview', { employeeId: a.id, reviewerId: mona.id, period: 'Q2', quality: 4, delivery: 4, teamwork: 4, initiative: 4 }); expect(ok.status).toBe(201); expect(ok.body.data.data.employeeId).toBe(a.id);
    expect((await g.list('leaveRequest')).body.data).toHaveLength(3); // HR and the owner still see everyone
  });
  it('a won lead becomes a customer and a deal in the pipeline; winning that deal opens the project', async () => {
    const g = await tenantClient(setup().app, 'alpha', 'business'); const lead = (await g.create('lead', { name: 'Sam', company: 'Sam Foods', phone: '01011112222', value: 400000 })).body.data;
    const won = (await g.patch('lead', lead.id, { stage: 'won' })).body.data; expect(won.data.convertedCustomerId).toBeTruthy(); expect(won.data.convertedDealId).toBeTruthy();
    const deal = (await g.get('deal', won.data.convertedDealId)).body.data; expect(deal.data).toMatchObject({ customerId: won.data.convertedCustomerId, title: 'Sam Foods', value: 400000, stage: 'qualified' });
    await g.patch('deal', deal.id, { stage: 'won' }); expect((await g.list('project')).body.data.map((p: { data: { dealId: string } }) => p.data.dealId)).toEqual([deal.id]);
  });
  it("the achievements record adds up an employee's work without storing a copy", async () => {
    const { app } = setup(); const g = await tenantClient(app, 'alpha', 'business'); const e = (await g.create('employee', { name: 'Eve', annualLeaveDays: 10 })).body.data;
    const pj = (await g.create('project', { name: 'Shop', managerId: e.id, status: 'completed' })).body.data;
    await g.create('task', { title: 'On time', projectId: pj.id, assigneeId: e.id, status: 'done', dueDate: day(5) }); await g.create('task', { title: 'Late', assigneeId: e.id, status: 'done', dueDate: day(-5) });
    await g.create('task', { title: 'Open late', assigneeId: e.id, dueDate: day(-1) }); const lv = (await g.create('leaveRequest', { employeeId: e.id, type: 'annual', fromDate: day(1), toDate: day(1) })).body.data; await g.patch('leaveRequest', lv.id, { status: 'approved' });
    const r = (await g.agent.get(`/api/v1/tenant/business/employee/${e.id}/record`)).body.data;
    expect(r.tasks).toMatchObject({ done: 2, onTime: 1, open: 1, overdue: 1 }); expect(r.tasks.recent.find((x: { title: string }) => x.title === 'On time')).toMatchObject({ project: 'Shop', late: false });
    expect(r.projects).toMatchObject({ managed: 1, completed: 1 }); if (day(1).slice(0, 4) === day(0).slice(0, 4)) expect(r.annualLeave).toMatchObject({ allowance: 10, used: 1, left: 9 });
    const emp = await employeeAgent(app, g, 'alpha'); expect((await emp.agent.get(`/api/v1/tenant/business/employee/${e.id}/record`)).status).toBe(403);
  });
});

describe('editing keeps the creation date (migration 0022)', () => {
  it('a record edit moves updatedAt only', async () => {
    const { app, db } = setup(); const c = await tenantClient(app, 'upd-keep', 'business');
    const id = (await c.create('customer', { name: 'Old Customer', phone: '01011112222' })).body.data.id as string;
    (await testRun(db, "update records set created_at = '2020-01-01T00:00:00.000Z', updated_at = '2020-01-01T00:00:00.000Z' where id = ?", id));
    expect((await c.patch('customer', id, { name: 'Renamed Customer' })).status).toBe(200);
    const row = (await c.get('customer', id)).body.data;
    expect(row.createdAt).toBe('2020-01-01T00:00:00.000Z');
    expect(row.updatedAt > '2025').toBe(true);
  });
});

describe('no company-wide totals over rows a user may not see', () => {
  it('an employee limited to their own tasks and leaves gets no task or leave totals, and is told which tables are theirs only', async () => {
    const { app } = setup(); const g = await tenantClient(app, 'alpha', 'business'); const x = await staff(g); const emp = await employeeAgent(app, g, 'alpha');
    await g.create('task', { title: 'Theirs', assigneeId: x.b.id }); await g.create('leaveRequest', { employeeId: x.b.id, type: 'sick', fromDate: '2026-03-01', toDate: '2026-03-02', status: 'approved' });
    const d = (await emp.agent.get('/api/v1/tenant/dashboard')).body.data as { reports: { key: string }[]; kpis: Record<string, number>; scoped: string[] };
    expect(d.reports.map((r) => r.key)).not.toContain('tasksByEmployee'); expect(d.reports.map((r) => r.key)).not.toContain('leaveDaysByType');
    expect(d.kpis).not.toHaveProperty('leavesPending'); expect(d.scoped).toEqual(expect.arrayContaining(['task', 'leaveRequest']));
    expect((await emp.agent.get('/api/v1/tenant/reports/leaveDaysByType')).status).toBe(403);
    const owner = (await g.agent.get('/api/v1/tenant/dashboard')).body.data as { reports: { key: string }[]; scoped: string[] };
    expect(owner.reports.map((r) => r.key)).toContain('leaveDaysByType'); expect(owner.scoped).toEqual([]);
  });
});

describe('forms do not ask what the server fills', () => {
  it('an employee is not asked whose leave it is, nor its approval status; the owner is', async () => {
    const { app } = setup(); const g = await tenantClient(app, 'alpha', 'business'); await staff(g); const emp = await employeeAgent(app, g, 'alpha');
    const f = (m: { entities: { key: string; fields: Record<string, { auto: boolean }> }[] }) => m.entities.find((e) => e.key === 'leaveRequest')!.fields;
    const mine = f((await emp.agent.get('/api/v1/tenant/p-meta')).body.data); expect(mine.employeeId.auto).toBe(true); expect(mine.status.auto).toBe(true); expect(mine.type.auto).toBe(false);
    const own = f((await g.agent.get('/api/v1/tenant/p-meta')).body.data); expect(own.employeeId.auto).toBe(false); expect(own.status.auto).toBe(false);
  });
});

describe('references are named, never shown as ids', () => {
  it('an employee who cannot list employees still gets their own name on their leave request', async () => {
    const { app } = setup(); const g = await tenantClient(app, 'alpha', 'business'); const x = await staff(g); const emp = await employeeAgent(app, g, 'alpha');
    const lv = await emp.agent.post('/api/v1/tenant/p/leaveRequest').set('x-csrf-token', emp.csrf).send({ type: 'annual', fromDate: '2027-02-01', toDate: '2027-02-02' }); expect(lv.status).toBe(201);
    const one = (await emp.agent.get(`/api/v1/tenant/p/leaveRequest/${lv.body.data.id}`)).body; expect(one.meta.refTitles.employee[x.a.id]).toMatch(/^Aya · EM-/);
    const list = (await emp.agent.get('/api/v1/tenant/p/leaveRequest')).body; expect(Object.keys(list.meta.refTitles.employee)).toEqual([x.a.id]);
    expect((await g.agent.get('/api/v1/tenant/p/leaveRequest')).body.meta.refTitles).toEqual({}); // the owner lists employees anyway
    const meta = (await emp.agent.get('/api/v1/tenant/p-meta')).body.data.entities.find((e: { key: string }) => e.key === 'leaveRequest'); expect(meta.canApprove).toBe(false); expect(meta.approvalValues).toEqual(expect.arrayContaining(['approved', 'rejected']));
  });
});
