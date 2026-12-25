import { describe, it, expect, beforeEach } from 'vitest';
import { setup, tenantClient, onTier, employeeAgent, type TC } from './_helpers';

// Phase 5, batch 3 (plan 7.3): approval permissions, transfer review and partial receipt, supplier bills and returns, discount approval,
// returns without an invoice, several suppliers per part, the journal / trial balance / profit and loss, and stock analytics.
let ctx: ReturnType<typeof setup>;
beforeEach(() => { ctx = setup(); });
const shop = (slug = 'alpha') => tenantClient(ctx.app, slug, 'automotive');
const P = '/api/v1/tenant/p';

async function base(g: TC) {
  await onTier(ctx.db, g, 'professional'); // more than one branch: needs more than Starter's limit
  const maadi = (await g.create('branch', { name: 'Maadi' })).body.data; const nasr = (await g.create('branch', { name: 'Nasr City' })).body.data;
  const filter = (await g.create('sparePart', { sku: 'OF-1', name: 'Oil filter', price: 8000, cost: 5000, reorderLevel: 2 })).body.data;
  const cust = (await g.create('customer', { name: 'Garage Co', phone: '01001234567' })).body.data;
  const sup = (await g.create('supplier', { name: 'Parts Import' })).body.data;
  return { maadi, nasr, filter, cust, sup };
}
const mv = (g: TC, partId: string, type: string, qty: number, branchId?: string) => g.create('partMovement', { partId, type, qty, reason: 't', ...(branchId ? { branchId } : {}) });
const patchAs = (e: { agent: ReturnType<typeof import('supertest').agent>; csrf: string }, entity: string, id: string, body: object) => e.agent.patch(`${P}/${entity}/${id}`).set('x-csrf-token', e.csrf).send(body);
const createAs = (e: { agent: ReturnType<typeof import('supertest').agent>; csrf: string }, entity: string, body: object) => e.agent.post(`${P}/${entity}`).set('x-csrf-token', e.csrf).send(body);
const balance = async (g: TC, partId: string, branchId: string) => ((await g.list('partBranchLedger', `?partId=${partId}&branchId=${branchId}&pageSize=100`)).body.data as { data: { delta: number } }[]).reduce((a, r) => a + r.data.delta, 0);
async function receivedPo(g: TC, x: Awaited<ReturnType<typeof base>>, ordered = 10, receive = 4) {
  const po = (await g.create('purchaseOrder', { supplierId: x.sup.id, lines: [{ partId: x.filter.id, qty: ordered, unitCost: 5000 }] })).body.data;
  for (const s of ['pending_approval', 'approved']) expect((await g.patch('purchaseOrder', po.id, { status: s })).status).toBe(200);
  expect((await g.create('poReceipt', { purchaseOrderId: po.id, lines: [{ partId: x.filter.id, qty: receive }] })).status).toBe(201);
  return po;
}

describe('approval permissions', () => {
  it('a purchase order or a transfer can be approved only by someone with the approve permission; a plain employee cannot', async () => {
    const g = await shop(); const x = await base(g); const emp = await employeeAgent(ctx.app, g, 'alpha');
    const po = (await g.create('purchaseOrder', { supplierId: x.sup.id, lines: [{ partId: x.filter.id, qty: 1, unitCost: 5000 }] })).body.data;
    await g.patch('purchaseOrder', po.id, { status: 'pending_approval' });
    expect((await patchAs(emp, 'purchaseOrder', po.id, { status: 'approved' })).status).toBe(403);
    expect((await g.patch('purchaseOrder', po.id, { status: 'approved' })).status).toBe(200);
    await mv(g, x.filter.id, 'in', 5, x.maadi.id);
    const t = (await g.create('partTransfer', { fromBranchId: x.maadi.id, toBranchId: x.nasr.id, lines: [{ partId: x.filter.id, qty: 2 }] })).body.data;
    expect((await patchAs(emp, 'partTransfer', t.id, { status: 'approved' })).status).toBe(403);
    expect((await patchAs(emp, 'partTransfer', t.id, { status: 'reviewed' })).status).toBe(200); // a reviewer can only review
    expect((await patchAs(emp, 'partTransfer', t.id, { status: 'approved' })).status).toBe(403);
    expect((await g.patch('partTransfer', t.id, { status: 'approved' })).status).toBe(200);
  });
});

describe('transfers: review stage and partial receipt', () => {
  it('a transfer that requires review cannot be approved before it is reviewed', async () => {
    const g = await shop(); const x = await base(g); await mv(g, x.filter.id, 'in', 5, x.maadi.id);
    const t = (await g.create('partTransfer', { fromBranchId: x.maadi.id, toBranchId: x.nasr.id, requireReview: true, lines: [{ partId: x.filter.id, qty: 2 }] })).body.data;
    expect((await g.patch('partTransfer', t.id, { status: 'approved' })).body.error.code).toBe('REVIEW_REQUIRED');
    expect((await g.patch('partTransfer', t.id, { status: 'reviewed' })).status).toBe(200);
    const r = (await g.get('partTransfer', t.id)).body.data.data; expect(r.reviewedAt && r.reviewedBy).toBeTruthy();
    expect((await g.patch('partTransfer', t.id, { status: 'approved' })).body.error.code).toBe('SAME_PERSON'); // the reviewer cannot be the approver
  });
  it('goods arrive in parts: the target takes only what came, the rest stays on the road, and cancelling sends the rest back', async () => {
    const g = await shop(); const x = await base(g); await mv(g, x.filter.id, 'in', 10, x.maadi.id);
    const t = (await g.create('partTransfer', { fromBranchId: x.maadi.id, toBranchId: x.nasr.id, lines: [{ partId: x.filter.id, qty: 10 }] })).body.data;
    for (const s of ['approved', 'in_transit']) await g.patch('partTransfer', t.id, { status: s });
    const rec = (qty: number) => g.create('transferReceipt', { transferId: t.id, lines: [{ partId: x.filter.id, qty }] });
    expect((await rec(4)).status).toBe(201); expect((await g.get('partTransfer', t.id)).body.data.data.status).toBe('partially_received');
    expect(await balance(g, x.filter.id, x.nasr.id)).toBe(4); expect(await balance(g, x.filter.id, x.maadi.id)).toBe(0);
    expect((await g.get('sparePart', x.filter.id)).body.data.data.stock).toBe(10); // 4 arrived + 6 on the road: the shop still owns all 10
    expect((await rec(7)).body.error.code).toBe('RECEIVE_TOO_MANY');
    expect((await g.patch('partTransfer', t.id, { status: 'cancelled' })).status).toBe(200);
    expect(await balance(g, x.filter.id, x.maadi.id)).toBe(6); expect(await balance(g, x.filter.id, x.nasr.id)).toBe(4); // the 6 that never arrived are home again
    expect((await rec(1)).body.error.code).toBe('INVALID_TRANSITION');
  });
  it('receiving the rest completes the transfer, and "received" after a part only moves what is left', async () => {
    const g = await shop(); const x = await base(g); await mv(g, x.filter.id, 'in', 10, x.maadi.id);
    const mk = async () => { const t = (await g.create('partTransfer', { fromBranchId: x.maadi.id, toBranchId: x.nasr.id, lines: [{ partId: x.filter.id, qty: 5 }] })).body.data; for (const s of ['approved', 'in_transit']) await g.patch('partTransfer', t.id, { status: s }); return t; };
    const a = await mk(); await g.create('transferReceipt', { transferId: a.id, lines: [{ partId: x.filter.id, qty: 5 }] }); expect((await g.get('partTransfer', a.id)).body.data.data.status).toBe('received');
    const b = await mk(); await g.create('transferReceipt', { transferId: b.id, lines: [{ partId: x.filter.id, qty: 2 }] }); expect((await g.patch('partTransfer', b.id, { status: 'received' })).status).toBe(200);
    expect(await balance(g, x.filter.id, x.nasr.id)).toBe(10); expect((await g.get('sparePart', x.filter.id)).body.data.data.stock).toBe(10);
  });
});

describe('several suppliers per part', () => {
  it('lists each supplier once, allows one preferred, and remembers the last cost from receipts', async () => {
    const g = await shop(); const x = await base(g); const other = (await g.create('supplier', { name: 'Local Parts' })).body.data;
    const a = await g.create('partSupplier', { partId: x.filter.id, supplierId: x.sup.id, leadDays: 5, preferred: true }); expect(a.status).toBe(201);
    expect((await g.create('partSupplier', { partId: x.filter.id, supplierId: x.sup.id })).body.error.code).toBe('CONFLICT');
    expect((await g.create('partSupplier', { partId: x.filter.id, supplierId: other.id, preferred: true })).body.error.code).toBe('PREFERRED_EXISTS');
    expect((await g.create('partSupplier', { partId: x.filter.id, supplierId: other.id, leadDays: 2 })).status).toBe(201);
    await receivedPo(g, x, 4, 4); expect((await g.get('partSupplier', a.body.data.id)).body.data.data.lastCost).toBe(5000);
  });
});

describe('supplier bills, payments and purchase returns', () => {
  it('a bill cannot exceed what was received; payments are partial and never exceed what is due', async () => {
    const g = await shop(); const x = await base(g); const po = await receivedPo(g, x); // 4 x 5000 = 20000 received
    const bill = (amount: number, billNo = 'INV-1') => g.create('supplierBill', { supplierId: x.sup.id, purchaseOrderId: po.id, billNo, lines: [{ description: 'Filters', amount }] });
    expect((await bill(25000)).body.error.code).toBe('BILL_EXCEEDS_RECEIVED');
    const b = (await bill(20000)).body.data; expect(b.data).toMatchObject({ total: 20000, paidAmount: 0, dueAmount: 20000, status: 'unpaid' });
    expect((await bill(1, 'inv-1')).body.error.code).toBe('CONFLICT'); // the same supplier number twice
    expect((await g.kpis()).payables).toBe(20000);
    const pay = (amount: number) => g.create('supplierBillPayment', { billId: b.id, amount, method: 'transfer' });
    expect((await pay(5000)).status).toBe(201); expect((await g.get('supplierBill', b.id)).body.data.data).toMatchObject({ paidAmount: 5000, dueAmount: 15000, status: 'partial' });
    expect((await pay(16000)).body.error.code).toBe('OVERPAYMENT'); expect((await g.patch('supplierBill', b.id, { status: 'void' })).body.error.code).toBe('HAS_PAYMENTS');
    expect((await pay(15000)).status).toBe(201); expect((await g.get('supplierBill', b.id)).body.data.data.status).toBe('paid');
    expect((await pay(1)).status).toBe(409); expect((await g.kpis()).payables).toBe(0);
    const pid = (await g.list('supplierBillPayment')).body.data[0].id; expect((await g.patch('supplierBillPayment', pid, { amount: 1 })).status).not.toBe(200);
  });
  it('a purchase return takes the goods out, credits the open bill, and cannot send back more than was received', async () => {
    const g = await shop(); const x = await base(g); const po = await receivedPo(g, x);
    const b = (await g.create('supplierBill', { supplierId: x.sup.id, purchaseOrderId: po.id, billNo: 'B1', lines: [{ description: 'x', amount: 20000 }] })).body.data;
    const ret = (qty: number) => g.create('purchaseReturn', { purchaseOrderId: po.id, reason: 'defective', lines: [{ partId: x.filter.id, qty }] });
    expect((await ret(5)).body.error.code).toBe('RETURN_TOO_MANY');
    const r = (await ret(1)).body.data; expect(r.data.creditAmount).toBe(5000);
    expect((await g.get('sparePart', x.filter.id)).body.data.data.stock).toBe(3); expect((await g.get('supplierBill', b.id)).body.data.data).toMatchObject({ creditedAmount: 5000, dueAmount: 15000 });
    expect((await ret(4)).body.error.code).toBe('RETURN_TOO_MANY'); expect((await ret(3)).status).toBe(201); expect((await g.get('supplierBill', b.id)).body.data.data).toMatchObject({ dueAmount: 0, status: 'paid' });
    expect((await g.patch('purchaseReturn', r.id, { reason: 'x' })).status).not.toBe(200);
  });
});

describe('big discounts need a manager', () => {
  it('a discount above 10% needs an approval that covers it, and an approval works once; an employee cannot create approvals', async () => {
    const g = await shop(); const x = await base(g); await mv(g, x.filter.id, 'in', 10); const emp = await employeeAgent(ctx.app, g, 'alpha');
    const sale = (discount: number, extra: object = {}) => g.create('sale', { customerId: x.cust.id, lines: [{ partId: x.filter.id, qty: 1 }], discount, payments: [{ method: 'cash', amount: 8000 - discount }], ...extra });
    expect((await sale(800)).status).toBe(201); // exactly 10%
    expect((await sale(801)).body.error.code).toBe('DISCOUNT_NEEDS_APPROVAL');
    expect((await createAs(emp, 'discountApproval', { amount: 2000, reason: 'regular' })).status).toBe(403);
    const a = (await g.create('discountApproval', { amount: 1000, reason: 'regular customer' })).body.data;
    expect((await sale(1500, { discountApprovalId: a.id })).body.error.code).toBe('DISCOUNT_NEEDS_APPROVAL'); // the approval covers 1000 only
    const s = await sale(1000, { discountApprovalId: a.id }); expect(s.status).toBe(201);
    expect((await g.get('discountApproval', a.id)).body.data.data.usedBySaleId).toBe(s.body.data.id);
    expect((await sale(900, { discountApprovalId: a.id })).body.error.code).toBe('APPROVAL_USED'); // 900 is above the free 800 and the approval is spent
    expect((await sale(1000, { discountApprovalId: a.id })).body.error.code).toBe('APPROVAL_USED');
  });
});

describe('returns without an invoice', () => {
  it('only someone with the special permission can record one; the part goes back or is written off', async () => {
    const g = await shop(); const x = await base(g); const emp = await employeeAgent(ctx.app, g, 'alpha'); await mv(g, x.filter.id, 'in', 2);
    const body = (condition: string) => ({ reason: 'no receipt', condition, customerId: x.cust.id, lines: [{ partId: x.filter.id, qty: 1, unitPrice: 6000 }] });
    expect((await createAs(emp, 'blindReturn', body('restock'))).status).toBe(403);
    const r = (await g.create('blindReturn', body('restock'))).body.data; expect(r.data.refundAmount).toBe(6000); expect((await g.get('sparePart', x.filter.id)).body.data.data.stock).toBe(3);
    const d = (await g.create('blindReturn', body('damaged'))).body.data; expect(d.data).toMatchObject({ refundAmount: 6000, lossCost: 5000 }); expect((await g.get('sparePart', x.filter.id)).body.data.data.stock).toBe(3);
    expect((await g.patch('blindReturn', r.id, { reason: 'x' })).status).not.toBe(200);
  });
});

const acct = async (g: TC, qs = '') => (await g.agent.get(`/api/v1/tenant/auto/accounting${qs}`)).body.data;
describe('books', () => {
  it('sales, collections, returns, expenses and purchases are in the journal and the books always balance', async () => {
    const g = await shop(); const x = await base(g); await mv(g, x.filter.id, 'in', 10);
    const s = (await g.create('sale', { customerId: x.cust.id, lines: [{ partId: x.filter.id, qty: 2 }], taxBp: 1400, payments: [{ method: 'cash', amount: 10000 }] })).body.data; expect(s.data).toMatchObject({ total: 18240, dueAmount: 8240 });
    let a = await acct(g); expect(a.trialBalance.totalDebit).toBe(a.trialBalance.totalCredit); expect(a.profitAndLoss).toMatchObject({ revenue: 16000, expenses: 10000, netProfit: 6000 }); expect(a.vatPayable).toBe(2240); expect(a.balanceSheet.balanced).toBe(true);
    await g.create('expense', { category: 'rent', amount: 1500, method: 'cash' }); a = await acct(g); expect(a.profitAndLoss.netProfit).toBe(4500); expect((await g.kpis()).expensesMonth).toBe(1500);
    await g.create('salePayment', { saleId: s.id, amount: 8240, method: 'card' }); a = await acct(g); expect(a.profitAndLoss.netProfit).toBe(4500); expect(a.balanceSheet.balanced).toBe(true); // collecting changes no profit
    await g.create('saleReturn', { saleId: s.id, lines: [{ partId: x.filter.id, qty: 1 }], reason: 'x' }); a = await acct(g);
    expect(a.profitAndLoss).toMatchObject({ revenue: 8000, expenses: 6500, netProfit: 1500 }); expect(a.vatPayable).toBe(1120); expect(a.trialBalance.totalDebit).toBe(a.trialBalance.totalCredit); expect(a.balanceSheet.balanced).toBe(true);
    const po = await receivedPo(g, x, 4, 4); void po; a = await acct(g); expect(a.trialBalance.totalDebit).toBe(a.trialBalance.totalCredit); expect(a.balanceSheet.balanced).toBe(true);
    const row = (code: string) => a.trialBalance.rows.find((r: { code: string }) => r.code === code); expect(row('2000').credit - row('2000').debit).toBe(20000); // owed to the supplier
  });
  it('a period report only counts entries inside the dates', async () => {
    const g = await shop(); await g.create('expense', { category: 'rent', amount: 700, date: '2026-01-10' }); await g.create('expense', { category: 'rent', amount: 300, date: '2026-02-10' });
    expect((await acct(g, '?from=2026-02-01&to=2026-02-28')).profitAndLoss.expenses).toBe(300); expect((await acct(g, '?to=2026-01-31')).profitAndLoss.expenses).toBe(700);
  });
  it('the journal never changes; a manual entry must balance; a mistake is cancelled by a reversing entry, once', async () => {
    const g = await shop(); await g.create('expense', { amount: 100 }); const accts = (await g.list('ledgerAccount', '?pageSize=100')).body.data as { id: string; data: { code: string } }[]; const id = (c: string) => accts.find((a) => a.data.code === c)!.id;
    const entry = (d: number, c: number) => g.create('journalEntry', { memo: 'owner capital', lines: [{ accountId: id('1000'), debit: d }, { accountId: id('3000'), credit: c }] });
    expect((await entry(500, 400)).body.error.code).toBe('UNBALANCED'); expect((await g.create('journalEntry', { memo: 'x', lines: [{ accountId: id('1000'), debit: 5, credit: 5 }, { accountId: id('3000'), credit: 0, debit: 0 }] })).status).toBe(400);
    const e = (await entry(5000, 5000)).body.data; expect(e.data.source).toBe('manual'); expect((await g.patch('journalEntry', e.id, { memo: 'x' })).status).not.toBe(200); expect((await g.del('journalEntry', e.id)).status).not.toBe(204);
    const before = await acct(g); const rev = await g.create('journalEntry', { memo: 'cancel', reversesId: e.id }); expect(rev.status).toBe(201); expect(rev.body.data.data.source).toBe('reversal');
    const after = await acct(g); expect(after.balanceSheet.balanced).toBe(true); expect(before.balanceSheet.assets - after.balanceSheet.assets).toBe(5000);
    expect((await g.create('journalEntry', { memo: 'again', reversesId: e.id })).body.error.code).toBe('ALREADY_REVERSED'); expect((await g.create('journalEntry', { memo: 'rr', reversesId: rev.body.data.id })).body.error.code).toBe('CANNOT_REVERSE');
  });
  it('another shop never sees these accounts', async () => {
    const a = await shop('alpha'); const b = await shop('beta'); await a.create('expense', { amount: 900 });
    expect((await acct(b)).trialBalance.rows).toHaveLength(0); expect((await acct(a)).profitAndLoss.expenses).toBe(900);
  });
  it('a plain employee cannot read the books', async () => {
    const g = await shop(); const emp = await employeeAgent(ctx.app, g, 'alpha'); expect((await emp.agent.get('/api/v1/tenant/auto/accounting')).status).toBe(403);
  });
});

describe('stock analytics', () => {
  it('finds best sellers, dead stock, margin and what to reorder, and compares branches', async () => {
    const g = await shop(); const x = await base(g); const slow = (await g.create('sparePart', { sku: 'DD-1', name: 'Dusty part', price: 1000, cost: 500 })).body.data;
    await mv(g, x.filter.id, 'in', 12, x.maadi.id); await mv(g, slow.id, 'in', 5);
    await g.create('partSupplier', { partId: x.filter.id, supplierId: x.sup.id, leadDays: 10, preferred: true });
    for (let i = 0; i < 3; i++) await g.create('sale', { branchId: x.maadi.id, customerId: x.cust.id, lines: [{ partId: x.filter.id, qty: 3 }], payments: [{ method: 'cash', amount: 24000 }] });
    const a = (await g.agent.get('/api/v1/tenant/auto/analytics?days=30')).body.data;
    const f = a.parts.find((p: { sku: string }) => p.sku === 'OF-1'); expect(f).toMatchObject({ sold: 9, stock: 3, revenue: 72000, margin: 27000, marginBp: 3750, movement: 'fast' }); expect(f.suggestedReorderQty).toBeGreaterThan(0);
    expect(a.parts.find((p: { sku: string }) => p.sku === 'DD-1')).toMatchObject({ sold: 0, movement: 'dead', suggestedReorderQty: 0 }); expect(a.dead).toBe(1);
    expect(a.branches.find((b: { branchId: string }) => b.branchId === x.maadi.id)).toMatchObject({ sales: 3, revenue: 72000 });
  });
});

describe('workshop in the books, one inbox, one invoice list', () => {
  it('workshop parts, invoice and payments are in the journal next to shop sales, and the invoice list shows both', async () => {
    const g = await shop(); const x = await base(g); await mv(g, x.filter.id, 'in', 10);
    const cust = (await g.create('customer', { name: 'Hassan', phone: '01001234568' })).body.data; const veh = (await g.create('vehicle', { customerId: cust.id, plate: 'abc 1234', make: 'Toyota', model: 'Corolla' })).body.data;
    const svc = (await g.create('service', { name: 'Oil change', price: 30000, durationMin: 45 })).body.data; const tech = (await g.create('technician', { name: 'Tarek' })).body.data;
    const wo = (await g.create('workOrder', { vehicleId: veh.id, technicianId: tech.id, complaint: 'x', odometerIn: 1, services: [{ serviceId: svc.id, qty: 1 }], parts: [{ partId: x.filter.id, qty: 2 }], discount: 1000, taxBp: 1400 })).body.data;
    for (const s of ['in_progress', 'ready']) expect((await g.patch('workOrder', wo.id, { status: s })).status).toBe(200);
    let a = await acct(g); expect(a.profitAndLoss).toMatchObject({ revenue: 45000, expenses: 10000, netProfit: 35000 }); expect(a.vatPayable).toBe(6300); expect(a.balanceSheet.balanced).toBe(true);
    const inv = (await g.list('invoice')).body.data[0]; expect((await g.create('payment', { invoiceId: inv.id, amount: 51300, method: 'card' })).status).toBe(201);
    a = await acct(g); expect(a.trialBalance.totalDebit).toBe(a.trialBalance.totalCredit); expect(a.balanceSheet.balanced).toBe(true);
    await g.create('sale', { customerId: x.cust.id, lines: [{ partId: x.filter.id, qty: 1 }], payments: [{ method: 'cash', amount: 3000 }] });
    const list = (await g.agent.get('/api/v1/tenant/auto/invoices')).body.data; expect(list.total).toBe(2); expect(list.rows.map((r: { source: string }) => r.source).sort()).toEqual(['shop', 'workshop']); expect(list.outstanding).toBe(5000);
  });
  it('the inbox lists new booking requests and upcoming appointments together, by date', async () => {
    const g = await shop(); const cust = (await g.create('customer', { name: 'Hassan', phone: '01001234568' })).body.data; const veh = (await g.create('vehicle', { customerId: cust.id, plate: 'xyz 9', make: 'Kia', model: 'Rio' })).body.data;
    const d = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);
    await g.create('bookingRequest', { kind: 'booking', name: 'Web Visitor', phone: '01011112222', plate: 'xyz 9', preferredDate: d(3), preferredTime: '10:00' });
    await g.create('appointment', { vehicleId: veh.id, date: d(1), startTime: '09:00' });
    const rows = (await g.agent.get('/api/v1/tenant/auto/inbox')).body.data.rows; expect(rows.map((r: { type: string }) => r.type)).toEqual(['appointment', 'request']); expect(rows[0].name).toBe('Hassan'); expect(String(rows[0].plate).toLowerCase()).toContain('xyz');
  });
});

describe('manual stock write-offs reach the books', () => {
  it('damaged and hand-adjusted stock are posted at cost, and the books still balance', async () => {
    const g = await shop(); const x = await base(g); await mv(g, x.filter.id, 'in', 10);
    await mv(g, x.filter.id, 'damaged', 2); await mv(g, x.filter.id, 'adjust_up', 1); let a = await acct(g); expect(a.profitAndLoss.expenses).toBe(5000); // 2 lost (10000) less 1 found (5000)
    expect(a.trialBalance.totalDebit).toBe(a.trialBalance.totalCredit); await g.create('partCount', { partId: x.filter.id, counted: 5 }); a = await acct(g); expect(a.trialBalance.totalDebit).toBe(a.trialBalance.totalCredit);
  });
});
