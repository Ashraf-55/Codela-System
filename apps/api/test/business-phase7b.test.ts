import { describe, it, expect } from 'vitest';
import { setup, tenantClient, employeeAgent, type TC } from './_helpers';
import { records } from '@codela/db';
import { FIND_MAX_ROWS } from '../src/products/store';
import { runQuery } from '@codela/db';
import { withTransaction } from '@codela/db';
import { testRun } from './_db';

// Phase 7, step 2 (plan 7.7): projects, stages, team, costs, deliverables, tasks tied to a project, progress, and an employee seeing only their own tasks.
const P = '/api/v1/tenant/p';
async function seed(g: TC) {
  const cust = (await g.create('customer', { name: 'Acme Co', phone: '01001234567' })).body.data; const mgr = (await g.create('employee', { name: 'Mona', email: 'mona@x.test' })).body.data; const dev = (await g.create('employee', { name: 'Emp', email: 'emp@alpha.test' })).body.data;
  const pr = (await g.create('project', { name: 'Website', customerId: cust.id, managerId: mgr.id, budget: 500000, startDate: '2026-01-01', endDate: '2026-03-01' })).body.data; const st = (await g.create('projectStage', { projectId: pr.id, name: 'Design', position: 1 })).body.data;
  return { cust, mgr, dev, pr, st };
}
const getP = async (g: TC, id: string) => (await g.get('project', id)).body.data.data;

describe('projects', () => {
  it('a project starts at zero and its progress follows the share of finished tasks, also when a task is moved or deleted', async () => {
    const g = await tenantClient(setup().app, 'alpha', 'business'); const x = await seed(g); expect(await getP(g, x.pr.id)).toMatchObject({ progress: 0, taskCount: 0, spent: 0, status: 'planning' });
    const t = async (title: string) => (await g.create('task', { title, projectId: x.pr.id, stageId: x.st.id, assigneeId: x.dev.id })).body.data;
    const a = await t('A'), b = await t('B'), c = await t('C'), d = await t('D'); expect(await getP(g, x.pr.id)).toMatchObject({ taskCount: 4, doneCount: 0 });
    await g.patch('task', a.id, { status: 'done' }); expect((await getP(g, x.pr.id)).progress).toBe(25); await g.patch('task', b.id, { status: 'review' }); expect((await getP(g, x.pr.id)).progress).toBe(25);
    await g.patch('task', b.id, { status: 'done' }); expect((await getP(g, x.pr.id)).progress).toBe(50); await g.del('task', d.id); expect(await getP(g, x.pr.id)).toMatchObject({ taskCount: 3, progress: 67 });
    const other = (await g.create('project', { name: 'Other' })).body.data; await g.patch('task', c.id, { projectId: other.id, stageId: null }); expect(await getP(g, x.pr.id)).toMatchObject({ taskCount: 2, progress: 100 }); expect((await getP(g, other.id)).taskCount).toBe(1);
  });
  it('a task stage must belong to the task project; dates must make sense; a project with open tasks cannot be completed', async () => {
    const g = await tenantClient(setup().app, 'alpha', 'business'); const x = await seed(g); const other = (await g.create('project', { name: 'Other' })).body.data;
    expect((await g.create('task', { title: 'x', projectId: other.id, stageId: x.st.id })).status).toBe(400); expect((await g.create('task', { title: 'x', stageId: x.st.id })).status).toBe(400);
    expect((await g.create('task', { title: 'x', startDate: '2026-02-02', dueDate: '2026-02-01' })).status).toBe(400); expect((await g.create('project', { name: 'p', startDate: '2026-02-02', endDate: '2026-02-01' })).status).toBe(400);
    expect((await g.create('task', { title: 'no project' })).status).toBe(201); // old-style tasks still work
    const t = (await g.create('task', { title: 'open', projectId: x.pr.id })).body.data; expect((await g.patch('project', x.pr.id, { status: 'completed' })).body.error.code).toBe('OPEN_TASKS');
    await g.patch('task', t.id, { status: 'done' }); expect((await g.patch('project', x.pr.id, { status: 'completed' })).status).toBe(200);
    expect((await g.del('projectStage', x.st.id)).status).toBe(200); const s2 = (await g.create('projectStage', { projectId: other.id, name: 'S' })).body.data; await g.create('task', { title: 'y', projectId: other.id, stageId: s2.id }); expect((await g.del('projectStage', s2.id)).status).toBe(409);
  });
  it('costs add up on the project and cannot be edited; the team lists a person once', async () => {
    const g = await tenantClient(setup().app, 'alpha', 'business'); const x = await seed(g);
    await g.create('projectCost', { projectId: x.pr.id, category: 'freelancer', amount: 30000 }); const c2 = (await g.create('projectCost', { projectId: x.pr.id, category: 'software', amount: 12000 })).body.data;
    expect((await getP(g, x.pr.id)).spent).toBe(42000); expect((await g.patch('projectCost', c2.id, { amount: 1 })).status).not.toBe(200); expect((await g.del('projectCost', c2.id)).status).not.toBe(200);
    expect((await g.create('projectMember', { projectId: x.pr.id, employeeId: x.dev.id, role: 'developer' })).status).toBe(201); expect((await g.create('projectMember', { projectId: x.pr.id, employeeId: x.dev.id })).body.error.code).toBe('CONFLICT');
  });
  it('a deliverable goes draft -> submitted -> approved or rejected; approval is final', async () => {
    const g = await tenantClient(setup().app, 'alpha', 'business'); const x = await seed(g); const d = (await g.create('deliverable', { projectId: x.pr.id, stageId: x.st.id, title: 'Logo v1' })).body.data; expect(d.data.status).toBe('draft');
    expect((await g.patch('deliverable', d.id, { status: 'approved' })).body.error.code).toBe('INVALID_TRANSITION'); expect((await g.patch('deliverable', d.id, { status: 'submitted' })).status).toBe(200);
    const r = await g.patch('deliverable', d.id, { status: 'approved' }); expect(r.status).toBe(200); expect(r.body.data.data.decidedAt).toBeTruthy(); expect((await g.patch('deliverable', d.id, { title: 'x' })).status).not.toBe(200);
  });
});

describe('an employee sees only their own tasks', () => {
  it('lists, opens, changes and creates only tasks assigned to them; managers see all', async () => {
    const { app } = setup(); const g = await tenantClient(app, 'alpha', 'business'); const x = await seed(g); const emp = await employeeAgent(app, g, 'alpha');
    const mine = (await g.create('task', { title: 'Mine', assigneeId: x.dev.id, projectId: x.pr.id })).body.data; const theirs = (await g.create('task', { title: 'Theirs', assigneeId: x.mgr.id })).body.data; await g.create('task', { title: 'Nobody' });
    const list = (await emp.agent.get(`${P}/task`)).body.data; expect(list.map((r: { data: { title: string } }) => r.data.title)).toEqual(['Mine']); expect((await g.list('task')).body.data).toHaveLength(3);
    expect((await emp.agent.get(`${P}/task/${theirs.id}`)).status).toBe(404); expect((await emp.agent.get(`${P}/task/${mine.id}`)).status).toBe(200);
    const patch = (id: string, b: object) => emp.agent.patch(`${P}/task/${id}`).set('x-csrf-token', emp.csrf).send(b);
    expect((await patch(theirs.id, { status: 'done' })).status).toBe(404); expect((await patch(mine.id, { status: 'doing' })).status).toBe(200);
    expect((await patch(mine.id, { assigneeId: x.mgr.id })).body.data.data.assigneeId).toBe(x.dev.id); // cannot hand the task to someone else
    const c = await emp.agent.post(`${P}/task`).set('x-csrf-token', emp.csrf).send({ title: 'Self-made', assigneeId: x.mgr.id }); expect(c.status).toBe(201); expect(c.body.data.data.assigneeId).toBe(x.dev.id);
  });
  it('an employee with no employee record sees no tasks at all', async () => {
    const { app } = setup(); const g = await tenantClient(app, 'alpha', 'business'); const emp = await employeeAgent(app, g, 'alpha'); await g.create('task', { title: 'x' });
    expect((await emp.agent.get(`${P}/task`)).body.data).toEqual([]);
  });
});

describe('service invoices tied to a project (step 3)', () => {
  async function biz(g: TC) {
    const x = await seed(g); const wh = (await g.create('warehouse', { name: 'Main' })).body.data; const prod = (await g.create('product', { sku: 'P1', name: 'Router', price: 20000 })).body.data;
    await g.create('stockMovement', { productId: prod.id, warehouseId: wh.id, type: 'in', qty: 10, reason: 't' }); return { ...x, wh, prod };
  }
  it('an invoice can bill services with no warehouse; products still need one and leave stock only for product lines', async () => {
    const g = await tenantClient(setup().app, 'alpha', 'business'); const x = await biz(g);
    const svc = { description: 'Website design', unitPrice: 300000, qty: 1 };
    expect((await g.create('invoice', { customerId: x.cust.id, lines: [{ description: 'x', qty: 1 }] })).status).toBe(400); // no price
    expect((await g.create('invoice', { customerId: x.cust.id, lines: [{ productId: x.prod.id, qty: 1 }] })).status).toBe(400); // product without warehouse
    const inv = (await g.create('invoice', { customerId: x.cust.id, projectId: x.pr.id, warehouseId: x.wh.id, taxBp: 1400, lines: [svc, { productId: x.prod.id, qty: 2 }] })).body.data;
    expect(inv.data).toMatchObject({ subtotal: 340000, tax: 47600, total: 387600 }); expect(inv.data.items.map((i: { kind: string }) => i.kind)).toEqual(['service', 'product']);
    await g.patch('invoice', inv.id, { status: 'issued' }); const mv = (await g.list('stockMovement', '?pageSize=50')).body.data.filter((m: { data: { reason: string } }) => String(m.data.reason).startsWith('invoice')); expect(mv).toHaveLength(1); expect(mv[0].data).toMatchObject({ productId: x.prod.id, qty: 2 });
    const svcOnly = (await g.create('invoice', { customerId: x.cust.id, lines: [svc] })).body.data; await g.patch('invoice', svcOnly.id, { status: 'issued' }); expect((await g.list('stockMovement', '?pageSize=50')).body.data.filter((m: { data: { reason: string } }) => String(m.data.reason).startsWith('invoice'))).toHaveLength(1); // still just the one
  });
  it('the project shows what was billed, collected and the profit; drafts and cancelled invoices do not count', async () => {
    const g = await tenantClient(setup().app, 'alpha', 'business'); const x = await biz(g); await g.create('projectCost', { projectId: x.pr.id, amount: 100000 });
    const mk = (amount: number) => g.create('invoice', { customerId: x.cust.id, projectId: x.pr.id, lines: [{ description: 'Milestone', unitPrice: amount, qty: 1 }] });
    const a = (await mk(200000)).body.data, b = (await mk(100000)).body.data; expect(await getP(g, x.pr.id)).toMatchObject({ invoiced: 0, collected: 0 }); // drafts
    await g.patch('invoice', a.id, { status: 'issued' }); await g.patch('invoice', b.id, { status: 'issued' }); expect(await getP(g, x.pr.id)).toMatchObject({ invoiced: 300000, collected: 0 });
    expect((await g.create('payment', { invoiceId: a.id, amount: 80000, method: 'wallet' })).status).toBe(201); expect(await getP(g, x.pr.id)).toMatchObject({ invoiced: 300000, collected: 80000 });
    expect((await g.patch('invoice', b.id, { status: 'cancelled' })).status).toBe(200); expect(await getP(g, x.pr.id)).toMatchObject({ invoiced: 200000, collected: 80000 });
  });
  it('the invoice must belong to the project customer; a cancelled project cannot be billed', async () => {
    const g = await tenantClient(setup().app, 'alpha', 'business'); const x = await biz(g); const other = (await g.create('customer', { name: 'Other', phone: '01009998888' })).body.data; const lines = [{ description: 'x', unitPrice: 1000, qty: 1 }];
    expect((await g.create('invoice', { customerId: other.id, projectId: x.pr.id, lines })).status).toBe(400); await g.patch('project', x.pr.id, { status: 'cancelled' }); expect((await g.create('invoice', { customerId: x.cust.id, projectId: x.pr.id, lines })).body.error.code).toBe('PROJECT_CLOSED');
  });
  it('prints the invoice and the payment receipt in Arabic or English, escaping text', async () => {
    const g = await tenantClient(setup().app, 'alpha', 'business'); const x = await biz(g); await g.patch('customer', x.cust.id, { name: 'Acme <script>' });
    const inv = (await g.create('invoice', { customerId: x.cust.id, projectId: x.pr.id, lines: [{ description: 'Design & build', unitPrice: 5000, qty: 2 }] })).body.data; await g.patch('invoice', inv.id, { status: 'issued' }); const pay = (await g.create('payment', { invoiceId: inv.id, amount: 4000, method: 'cash' })).body.data;
    const h = await g.agent.get(`/api/v1/tenant/business/invoice/${inv.id}`); expect(h.status).toBe(200); expect(h.text).toContain('dir="rtl"'); expect(h.text).toContain(inv.code); expect(h.text).toContain('Design &amp; build'); expect(h.text).not.toContain('<script>'); expect(h.text).toContain(pay.code);
    const r = await g.agent.get(`/api/v1/tenant/business/receipt/${pay.id}?lang=en`); expect(r.text).toContain('Payment receipt'); expect(r.text).toContain('60.00'); // 100.00 - 40.00 left
    expect((await g.agent.get(`/api/v1/tenant/business/receipt/${inv.id}`)).status).toBe(404);
  });
});

describe('double-entry books for Business (step 4)', () => {
  const acct = async (g: TC, qs = '') => (await g.agent.get(`/api/v1/tenant/business/accounting${qs}`)).body.data;
  const row = (a: { trialBalance: { rows: { code: string; debit: number; credit: number }[] } }, code: string) => a.trialBalance.rows.find((r) => r.code === code) ?? { debit: 0, credit: 0 };
  async function base(g: TC) {
    const cust = (await g.create('customer', { name: 'Acme Co', phone: '01001234567' })).body.data; const sup = (await g.create('supplier', { name: 'Parts Import' })).body.data; const wh = (await g.create('warehouse', { name: 'Main' })).body.data;
    const prod = (await g.create('product', { sku: 'P1', name: 'Router', price: 20000, cost: 12000 })).body.data; return { cust, sup, wh, prod };
  }
  it('an invoice, its payments, a cancel and an expense all land in the books and the books always balance', async () => {
    const g = await tenantClient(setup().app, 'alpha', 'business'); const x = await base(g); await g.create('stockMovement', { productId: x.prod.id, warehouseId: x.wh.id, type: 'in', qty: 10, reason: 't' });
    const inv = (await g.create('invoice', { customerId: x.cust.id, warehouseId: x.wh.id, taxBp: 1400, lines: [{ description: 'Design', unitPrice: 100000, qty: 1 }, { productId: x.prod.id, qty: 2 }] })).body.data; // 100000 + 40000 = 140000, tax 19600
    await g.patch('invoice', inv.id, { status: 'issued' }); let a = await acct(g); expect(a.started).toBe(true);
    expect(a.profitAndLoss).toMatchObject({ revenue: 140000, expenses: 24000, netProfit: 116000 }); expect(a.vatPayable).toBe(19600); expect(row(a, '1100').debit).toBe(159600); expect(a.trialBalance.totalDebit).toBe(a.trialBalance.totalCredit);
    await g.create('payment', { invoiceId: inv.id, amount: 100000, method: 'cash' }); await g.create('payment', { invoiceId: inv.id, amount: 20000, method: 'transfer' }); a = await acct(g);
    expect(a.cash.find((c: { code: string }) => c.code === '1000').balance).toBe(100000); expect(a.cash.find((c: { code: string }) => c.code === '1010').balance).toBe(20000); expect(a.balanceSheet.balanced).toBe(true);
    await g.create('expense', { category: 'rent', amount: 30000, date: '2026-01-05' }); a = await acct(g); expect(a.profitAndLoss.netProfit).toBe(86000);
    const inv2 = (await g.create('invoice', { customerId: x.cust.id, lines: [{ description: 'Hosting', unitPrice: 50000, qty: 1 }] })).body.data; await g.patch('invoice', inv2.id, { status: 'issued' }); expect((await acct(g)).profitAndLoss.revenue).toBe(190000);
    await g.patch('invoice', inv2.id, { status: 'cancelled' }); a = await acct(g); expect(a.profitAndLoss.revenue).toBe(140000); expect(a.trialBalance.totalDebit).toBe(a.trialBalance.totalCredit); expect(a.balanceSheet.balanced).toBe(true);
  });
  it('goods received are owed to the supplier; payments are limited to what is owed and come out of the chosen till', async () => {
    const g = await tenantClient(setup().app, 'alpha', 'business'); const x = await base(g);
    const till = (await g.create('cashAccount', { name: 'Main till', kind: 'cash', openingBalance: 500000 })).body.data; expect(till.data.ledgerCode).toBe('1001');
    expect((await g.create('cashAccount', { name: 'Bank CIB', kind: 'bank' })).body.data.data.ledgerCode).toBe('1002'); expect((await g.create('cashAccount', { name: 'Main till' })).status).toBe(409);
    const po = (await g.create('purchaseOrder', { supplierId: x.sup.id, warehouseId: x.wh.id, lines: [{ productId: x.prod.id, qty: 10, unitCost: 12000 }] })).body.data; for (const s of ['ordered', 'received']) await g.patch('purchaseOrder', po.id, { status: s });
    let a = await acct(g); expect(row(a, '2000').credit).toBe(120000); expect(row(a, '1200').debit).toBe(120000);
    const pay = (amount: number, extra: object = {}) => g.create('supplierPayment', { supplierId: x.sup.id, amount, method: 'cash', ...extra });
    expect((await pay(120001)).body.error.code).toBe('OVERPAYMENT'); expect((await pay(70000, { cashAccountId: till.id })).status).toBe(201);
    a = await acct(g); expect(a.cash.find((c: { name: string }) => c.name === 'Main till').balance).toBe(430000); expect(a.balanceSheet.balanced).toBe(true);
    const st = (await g.agent.get(`/api/v1/tenant/business/statement/supplier/${x.sup.id}`)).body.data; expect(st.balance).toBe(50000); expect(st.rows.map((r: { type: string }) => r.type)).toEqual(['goods_received', 'payment']);
    expect((await pay(50000)).status).toBe(201); expect((await pay(1)).body.error.code).toBe('NOT_PAYABLE'); await g.patch('cashAccount', till.id, { active: false }); expect((await pay(1, { cashAccountId: till.id })).status).toBe(409);
    expect((await g.create('payment', { invoiceId: 'x', amount: 1, method: 'cash', cashAccountId: till.id })).status).toBeGreaterThanOrEqual(400);
  });
  it('a customer statement lists invoices and payments with a running balance of what they owe', async () => {
    const g = await tenantClient(setup().app, 'alpha', 'business'); const x = await base(g); const till = (await g.create('cashAccount', { name: 'T', openingBalance: 0 })).body.data;
    const inv = (await g.create('invoice', { customerId: x.cust.id, lines: [{ description: 'Work', unitPrice: 100000, qty: 1 }] })).body.data; await g.patch('invoice', inv.id, { status: 'issued' }); await g.create('payment', { invoiceId: inv.id, amount: 30000, method: 'cash', cashAccountId: till.id });
    const draft = (await g.create('invoice', { customerId: x.cust.id, lines: [{ description: 'Draft', unitPrice: 5, qty: 1 }] })).body.data; void draft;
    const st = (await g.agent.get(`/api/v1/tenant/business/statement/customer/${x.cust.id}`)).body.data; expect(st.balance).toBe(70000); expect(st.rows.map((r: { balance: number }) => r.balance)).toEqual([100000, 70000]);
    expect((await g.agent.get(`/api/v1/tenant/business/statement/customer/${x.sup.id}`)).status).toBe(404); expect((await g.agent.get(`/api/v1/tenant/business/statement/other/${x.cust.id}`)).status).toBe(404);
    expect((await acct(g)).cash.find((c: { name: string }) => c.name === 'T').balance).toBe(30000);
  });
  it('a shop with history opens its books once: cash, unpaid invoices and stock at cost become opening balances; until then nothing is posted', async () => {
    const { app, db } = setup(); const g = await tenantClient(app, 'alpha', 'business'); const x = await base(g);
    await g.create('stockMovement', { productId: x.prod.id, warehouseId: x.wh.id, type: 'in', qty: 5, reason: 't' }); const inv = (await g.create('invoice', { customerId: x.cust.id, warehouseId: x.wh.id, lines: [{ productId: x.prod.id, qty: 1 }] })).body.data;
    await g.patch('invoice', inv.id, { status: 'issued' }); await g.create('payment', { invoiceId: inv.id, amount: 5000, method: 'cash' }); await g.create('expense', { category: 'rent', amount: 1000, date: '2026-01-02' });
    expect((await g.post('/api/v1/tenant/business/books/open', {})).body.error.code).toBe('BOOKS_STARTED'); // a shop that began with the books cannot "open" them again
    // a shop upgraded from before the books: same history but no journal and no chart
    await testRun(db, "delete from records where entity_type in ('journalEntry','ledgerAccount')");
    let a = await acct(g); expect(a.started).toBe(false);
    await g.create('expense', { category: 'rent', amount: 500, date: '2026-01-03' }); expect((await acct(g)).started).toBe(false); // history exists, books not open: nothing is posted yet
    const o = (await g.post('/api/v1/tenant/business/books/open', {})).body.data; expect(o).toMatchObject({ cash: 3500, receivables: 15000, stock: 48000, equity: 66500 });
    a = await acct(g); expect(a.started).toBe(true); expect(a.trialBalance.totalDebit).toBe(a.trialBalance.totalCredit); expect(a.balanceSheet).toMatchObject({ assets: 66500, balanced: true });
    expect((await g.post('/api/v1/tenant/business/books/open', {})).body.error.code).toBe('BOOKS_STARTED');
    await g.create('payment', { invoiceId: inv.id, amount: 15000, method: 'transfer' }); a = await acct(g); expect(a.cash.find((c: { code: string }) => c.code === '1010').balance).toBe(15000); expect(row(a, '1100').debit - row(a, '1100').credit).toBe(0); expect(a.balanceSheet.balanced).toBe(true);
  });
  it('a shop with years of simple-ledger history keeps working before and after opening its books (P0-5)', async () => {
    const { app, db } = setup(); const g = await tenantClient(app, 'alpha', 'business'); await base(g);
    await testRun(db, "delete from records where entity_type in ('journalEntry','ledgerAccount','ledgerEntry')");
    // more history than a hook may load at once: income of 10 each, never posted to the books
    const n = FIND_MAX_ROWS + 50; const old = '2024-01-01T00:00:00.000Z';
    await withTransaction(db, async () => { for (let at = 0; at < n; at += 500) await runQuery(db.insert(records).values(Array.from({ length: Math.min(500, n - at) }, () => { return { tenantId: g.tenantId, entityType: 'ledgerEntry', data: { type: 'income', amount: 10, date: '2024-01-01', source: 'old' }, createdAt: old }; }))); });
    const e = await g.create('expense', { category: 'rent', amount: 500, date: '2026-01-03' }); expect(e.status, JSON.stringify(e.body)).toBe(201); expect((await acct(g)).started).toBe(false); // still held back until the books are opened
    const t0 = performance.now(); const o = await g.post('/api/v1/tenant/business/books/open', {}); const ms = performance.now() - t0;
    expect(o.status, JSON.stringify(o.body)).toBe(201); expect(o.body.data).toMatchObject({ cash: n * 10 - 500, receivables: 0 }); expect(ms).toBeLessThan(1000);
    // a long-running set of books: opening again is refused as "already open", not a server error
    await withTransaction(db, async () => { for (let at = 0; at < n; at += 500) await runQuery(db.insert(records).values(Array.from({ length: Math.min(500, n - at) }, (_, k) => { const i = at + k; return { tenantId: g.tenantId, entityType: 'journalEntry', data: { memo: 'old', source: 'x', refId: `x${i}`, lines: [] }, createdAt: old }; }))); });
    expect((await g.post('/api/v1/tenant/business/books/open', {})).body.error?.code).toBe('BOOKS_STARTED');
  });
});
