import { describe, it, expect, beforeEach } from 'vitest';
import request from 'supertest';
import { setup, tenantClient, employeeAgent, type TC } from './_helpers';

/**
 * Audit M-4: a payment recorded by mistake in Business is corrected with a reversal entry, never by editing or deleting it.
 * Only `payments.approve` may reverse (owner, accountant, finance manager; not a plain employee), a reason is mandatory, the
 * reversal is audited, the original payment stays exactly as it was, a payment is reversed once at most, and every balance
 * (the invoice, the receivable, the till, the simple ledger, the outstanding KPI) returns to what it was before the payment.
 */
let ctx: ReturnType<typeof setup>;
beforeEach(() => { ctx = setup(); });
const biz = async (slug = 'alpha') => await tenantClient(ctx.app, slug, 'business');

async function issuedInvoice(b: TC) {
  const cust = (await b.create('customer', { name: 'Acme Co', phone: '01001234567' })).body.data;
  const inv = (await b.create('invoice', { customerId: cust.id, lines: [{ description: 'Design work', qty: 1, unitPrice: 50_000 }] })).body.data;
  expect((await b.patch('invoice', inv.id, { status: 'issued' })).status).toBe(200);
  return inv.id as string;
}
/** Every balance the payment moves, read through the API. */
async function balances(b: TC, invId: string) {
  const inv = (await b.get('invoice', invId)).body.data.data;
  const acc = (await b.agent.get('/api/v1/tenant/business/accounting')).body.data;
  const accounts = (await b.list('ledgerAccount', '?pageSize=100')).body.data as { data: { code: string; debitTotal?: number; creditTotal?: number } }[];
  const bal = (code: string) => { const a = accounts.find((x) => x.data.code === code); return a ? Number(a.data.debitTotal ?? 0) - Number(a.data.creditTotal ?? 0) : 0; };
  const ledger = (await b.list('ledgerEntry', '?pageSize=100')).body.data as { data: { type: string; amount: number } }[];
  const dash = (await b.agent.get('/api/v1/tenant/dashboard')).body.data;
  return { status: inv.status, paidAmount: inv.paidAmount, receivable: bal('1100'), cash: acc.cash.map((c: { code: string; balance: number }) => [c.code, c.balance]), income: ledger.filter((l) => l.data.type === 'income').reduce((a, l) => a + Number(l.data.amount), 0), outstanding: dash.kpis.outstanding };
}

describe('business payment reversal (M-4)', () => {
  it('reverses a payment: balances return to before, the original is untouched, the reversal is audited and happens once', async () => {
    const b = await biz(); const invId = await issuedInvoice(b);
    const before = await balances(b, invId); expect(before).toMatchObject({ status: 'issued', paidAmount: 0 });
    const pay = (await b.create('payment', { invoiceId: invId, amount: 50_000, method: 'cash' })).body.data;
    const paid = await balances(b, invId); expect(paid).toMatchObject({ status: 'paid', paidAmount: 50_000 }); expect(paid.receivable).toBe(before.receivable - 50_000);
    const original = (await b.get('payment', pay.id)).body.data;

    const rev = await b.create('paymentReversal', { paymentId: pay.id, reason: 'Recorded on the wrong invoice' });
    expect(rev.status, JSON.stringify(rev.body)).toBe(201);
    expect(rev.body.data.code).toMatch(/^REV-/); expect(rev.body.data.data).toMatchObject({ paymentId: pay.id, invoiceId: invId, amount: 50_000, reason: 'Recorded on the wrong invoice' });

    expect(await balances(b, invId)).toEqual(before); // invoice, receivable, tills, simple ledger and the outstanding KPI are all back
    const after = (await b.get('payment', pay.id)).body.data; expect(after.data).toEqual(original.data); expect(after.updatedAt).toBe(original.updatedAt); // the original stays as it was
    expect((await b.patch('payment', pay.id, { amount: 1 })).status).toBe(405); expect((await b.del('payment', pay.id)).status).toBe(405);
    expect((await b.patch('paymentReversal', rev.body.data.id, { reason: 'changed' })).status).toBe(405); expect((await b.del('paymentReversal', rev.body.data.id)).status).toBe(405);

    const again = await b.create('paymentReversal', { paymentId: pay.id, reason: 'twice' }); expect(again.status).toBe(409); expect(again.body.error.code).toBe('ALREADY_REVERSED');
    const journal = (await b.list('journalEntry', '?pageSize=100')).body.data as { data: { source: string; refId: string } }[];
    expect(journal.some((j) => j.data.source === 'paymentReversal' && j.data.refId === rev.body.data.id)).toBe(true); // a reversing entry, not a deleted one
    const logs = (await b.agent.get('/api/v1/tenant/audit-logs')).body.data as { action: string; entity: string; entityId: string }[];
    expect(logs.some((l) => l.action === 'record.created' && l.entity === 'paymentReversal' && l.entityId === rev.body.data.id)).toBe(true);
    // after the reversal the invoice can be paid again correctly
    expect((await b.create('payment', { invoiceId: invId, amount: 20_000, method: 'transfer' })).status).toBe(201);
    expect((await balances(b, invId))).toMatchObject({ status: 'partially_paid', paidAmount: 20_000 });
  });

  it('a partial payment reversed on a partly paid invoice leaves the other payment in place', async () => {
    const b = await biz(); const invId = await issuedInvoice(b);
    await b.create('payment', { invoiceId: invId, amount: 10_000, method: 'cash' }); const mid = await balances(b, invId);
    const p2 = (await b.create('payment', { invoiceId: invId, amount: 15_000, method: 'card' })).body.data;
    expect((await b.create('paymentReversal', { paymentId: p2.id, reason: 'Card charge failed' })).status).toBe(201);
    expect(await balances(b, invId)).toEqual(mid); expect(mid).toMatchObject({ status: 'partially_paid', paidAmount: 10_000 });
  });

  it('a reason is mandatory and the payment must exist', async () => {
    const b = await biz(); const invId = await issuedInvoice(b);
    const pay = (await b.create('payment', { invoiceId: invId, amount: 5_000, method: 'cash' })).body.data;
    for (const body of [{ paymentId: pay.id }, { paymentId: pay.id, reason: '' }, { paymentId: pay.id, reason: '   ' }]) { const r = await b.create('paymentReversal', body); expect(r.status, JSON.stringify(body)).toBe(400); }
    expect((await b.create('paymentReversal', { paymentId: invId, reason: 'not a payment' })).status).toBe(400);
    expect((await balances(b, invId)).paidAmount).toBe(5_000); // nothing changed
  });

  it('only payments.approve may reverse: a plain employee cannot (403), an accountant can', async () => {
    const b = await biz(); const invId = await issuedInvoice(b);
    const pay = (await b.create('payment', { invoiceId: invId, amount: 5_000, method: 'cash' })).body.data;
    const e = await employeeAgent(ctx.app, b, 'alpha'); // employees record payments (payments.create) but do not approve
    const denied = await e.agent.post('/api/v1/tenant/p/paymentReversal').set('x-csrf-token', e.csrf).send({ paymentId: pay.id, reason: 'mistake' }); expect(denied.status).toBe(403);
    const meta = ((await e.agent.get('/api/v1/tenant/p-meta')).body.data.entities as { key: string; canCreate: boolean }[]).find((x) => x.key === 'paymentReversal');
    expect(meta?.canCreate ?? false).toBe(false); // the app does not offer the button
    expect((await b.post('/api/v1/tenant/employees', { name: 'Acc', email: 'acc@alpha.test', password: 'Emp-Pass-1234!', role: 'accountant' })).status).toBe(201);
    const acc = request.agent(ctx.app); const l = await acc.post('/api/v1/auth/login').send({ email: 'acc@alpha.test', password: 'Emp-Pass-1234!' }); expect(l.status).toBe(200);
    const ok = await acc.post('/api/v1/tenant/p/paymentReversal').set('x-csrf-token', l.body.data.csrfToken).send({ paymentId: pay.id, reason: 'mistake' }); expect(ok.status, JSON.stringify(ok.body)).toBe(201);
    expect((await balances(b, invId)).paidAmount).toBe(0);
  });

  it('other products are not given the reversal entity', async () => {
    const o = await tenantClient(ctx.app, 'beta', 'automotive');
    expect((await o.list('paymentReversal')).status).toBe(404);
  });
});
