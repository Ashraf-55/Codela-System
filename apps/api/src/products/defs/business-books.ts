import type { EntityDef, HookCtx, RecordRow } from '../framework';
import { cashCode, openAccount, post } from './automotive-books';

/* Phase 7, step 4 (plan 7.7): the double-entry books for Business. They reuse the chart, journal and reports built for Auto.
   Tills and bank accounts, supplier payments, and `bizPost()`, which every money movement (invoice, payment, expense, goods received) goes through.
   The old simple ledger keeps being written, so nothing that reads it changes. */

/** Books are "started" once the chart exists. A shop that already has history must open its books first (opening balances), otherwise postings are held back so the journal never starts half-way. */
function started(ctx: HookCtx) { return !!ctx.find('ledgerAccount', { code: '1000' })[0]; }
function hasHistory(ctx: HookCtx, exceptId?: string) { return ctx.find('ledgerEntry', {}).length > 0 || ['issued', 'partially_paid'].some((st) => ctx.find('invoice', { status: st }).some((i) => i.id !== exceptId)); } // the record being posted right now is not history
export function bizPost(ctx: HookCtx, e: Parameters<typeof post>[1]) { if (!started(ctx) && hasHistory(ctx, e.refId)) return; post(ctx, e); }

/** The ledger account of a till/bank the user picked, otherwise the general cash or bank account for the payment method. */
export function moneyCode(ctx: HookCtx, method: unknown, cashAccountId?: unknown): string {
  if (cashAccountId) { const a = ctx.get(String(cashAccountId)); if (a?.entityType === 'cashAccount' && a.data.ledgerCode) return String(a.data.ledgerCode); }
  return cashCode(method);
}
export function checkCashAccount(ctx: HookCtx, id: unknown) { if (!id) return; const a = ctx.get(String(id)); if (!a || a.entityType !== 'cashAccount') ctx.fail(400, 'REFERENCE_NOT_FOUND', 'Unknown till or bank account'); if (a!.data.active === false) ctx.fail(409, 'ACCOUNT_INACTIVE', 'This till or bank account is not in use'); }

/** A till, bank account or e-wallet of its own. It gets its own account in the books; the opening balance is posted against capital. */
export const cashAccount: EntityDef = { key: 'cashAccount', module: 'cashAccounts', labelEn: 'Till / bank account', labelAr: 'خزينة / حساب بنكي', titleField: 'name', subtitleField: 'kind', searchFields: ['name'], filterable: ['kind', 'active'], noDelete: true,
  fields: { name: { type: 'string', required: true, unique: true }, kind: { type: 'enum', values: ['cash', 'bank', 'wallet'], default: 'cash' }, openingBalance: { type: 'money', min: 0, default: 0 }, active: { type: 'bool', default: true }, ledgerCode: { type: 'string', readonly: true } },
  beforeSave: (ctx, { action, data, existing }) => {
    if (action === 'create') { const used = new Set(ctx.find('ledgerAccount', {}).map((a) => String(a.data.code))); let n = 1001; while (used.has(String(n))) n++; if (n > 1099) ctx.fail(409, 'LIMIT', 'Too many tills and bank accounts'); return { ...data, ledgerCode: String(n) }; }
    const e = existing!.data; if (data.kind !== e.kind || Number(data.openingBalance ?? 0) !== Number(e.openingBalance ?? 0)) ctx.fail(409, 'IMMUTABLE', 'The type and opening balance cannot change after creation');
    return { ...e, name: data.name ?? e.name, active: data.active ?? e.active };
  },
  afterSave: (ctx, { action, record, previous }) => {
    if (action === 'create') {
      if (!started(ctx) && hasHistory(ctx)) return; // the opening balance is posted when the books are opened
      openAccount(ctx, String(record.data.ledgerCode), String(record.data.name), String(record.data.name)); const ob = Number(record.data.openingBalance ?? 0);
      if (ob > 0) post(ctx, { memo: `opening balance ${record.data.name}`, source: 'openingBalance', refId: record.id, lines: [{ code: String(record.data.ledgerCode), debit: ob }, { code: '3000', credit: ob }] });
    } else if (previous && previous.data.name !== record.data.name) { const a = ctx.find('ledgerAccount', { code: String(record.data.ledgerCode) })[0]; if (a) ctx.patch(a.id, { name: record.data.name, nameEn: record.data.name }); }
  } };

/** What the shop owes a supplier = goods received on its purchase orders minus what was paid. */
export function payableOf(ctx: HookCtx, supplierId: unknown, exceptId?: string) {
  const got = ctx.find('purchaseOrder', { supplierId }).filter((p) => p.data.status === 'received').reduce((a, p) => a + Number(p.data.total), 0);
  return got - ctx.find('supplierPayment', { supplierId }).filter((p) => p.id !== exceptId).reduce((a, p) => a + Number(p.data.amount), 0);
}
export const supplierPayment: EntityDef = { key: 'supplierPayment', module: 'supplierPayments', labelEn: 'Supplier payment', labelAr: 'سداد مورد', titleField: '$code', subtitleField: 'method', autoCode: 'SP-', noUpdate: true, noDelete: true, filterable: ['supplierId', 'method'], defaultSort: { field: 'createdAt', dir: 'desc' },
  fields: { supplierId: { type: 'ref', entity: 'supplier', required: true }, amount: { type: 'money', min: 1, required: true }, method: { type: 'enum', values: ['cash', 'card', 'transfer', 'cheque', 'wallet'], required: true }, cashAccountId: { type: 'ref', entity: 'cashAccount' }, note: { type: 'string', max: 200 }, paidAt: { type: 'datetime' } },
  beforeSave: (ctx, { data }) => {
    checkCashAccount(ctx, data.cashAccountId); const due = payableOf(ctx, data.supplierId); if (due <= 0) ctx.fail(409, 'NOT_PAYABLE', 'Nothing is owed to this supplier'); if (Number(data.amount) > due) ctx.fail(409, 'OVERPAYMENT', `Only ${due} is owed to this supplier`);
    return { ...data, paidAt: data.paidAt ?? ctx.now.toISOString() };
  },
  afterSave: (ctx, { record }) => bizPost(ctx, { memo: `supplier payment ${record.code}`, source: 'supplierPayment', refId: record.id, lines: [{ code: '2000', debit: Number(record.data.amount) }, { code: moneyCode(ctx, record.data.method, record.data.cashAccountId), credit: Number(record.data.amount) }] }) };

/** Opening balances for a shop that already has history in the simple ledger: cash = income - expenses so far, receivables = unpaid issued invoices, inventory = stock at cost; the difference is capital. Returns what was posted. */
export function openBooks(ctx: HookCtx) {
  if (ctx.find('journalEntry', {}).length) ctx.fail(409, 'BOOKS_STARTED', 'The books are already open');
  const ledger = ctx.find('ledgerEntry', {}); const cash = ledger.reduce((a, l) => a + (l.data.type === 'income' ? 1 : -1) * Number(l.data.amount), 0);
  const open = ctx.find('invoice', {}).filter((i) => ['issued', 'partially_paid'].includes(String(i.data.status))); const receivables = open.reduce((a, i) => a + Number(i.data.total) - Number(i.data.paidAmount ?? 0), 0);
  const stock = ctx.find('product', {}).reduce((a, p: RecordRow) => a + Math.max(0, Number(p.data.stock ?? 0)) * Number(p.data.cost ?? 0), 0);
  const equity = cash + receivables + stock; // assets = capital
  const lines = [{ code: '1000', debit: Math.max(cash, 0), credit: Math.max(-cash, 0) }, { code: '1100', debit: receivables }, { code: '1200', debit: stock }, { code: '3000', credit: Math.max(equity, 0), debit: Math.max(-equity, 0) }];
  post(ctx, { memo: 'Opening balances (from the simple ledger)', source: 'opening', refId: 'opening', lines });
  for (const c of ctx.find('cashAccount', {})) { openAccount(ctx, String(c.data.ledgerCode), String(c.data.name), String(c.data.name)); const ob = Number(c.data.openingBalance ?? 0); if (ob > 0 && !ctx.find('journalEntry', { refId: c.id })[0]) post(ctx, { memo: `opening balance ${c.data.name}`, source: 'openingBalance', refId: c.id, lines: [{ code: String(c.data.ledgerCode), debit: ob }, { code: '3000', credit: ob }] }); }
  return { cash, receivables, stock, equity };
}

export const BUSINESS_BOOK_ENTITIES: EntityDef[] = [cashAccount, supplierPayment];
