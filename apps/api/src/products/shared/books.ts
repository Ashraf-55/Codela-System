import type { EntityDef, HookCtx, RecordRow } from '../framework';
import { mapSeq } from '../../async-seq';

/* Phase 5 (plan 7.3), batch 3: the books. A small chart of accounts, a journal that never changes (a mistake is fixed by a reversing entry),
   expenses, and `post()` which the sales, purchasing and stock hooks use so every money movement lands in the journal in the same transaction. */

export const CHART: readonly [code: string, ar: string, en: string, type: 'asset' | 'liability' | 'equity' | 'revenue' | 'expense'][] = [
  ['1000', 'الخزينة', 'Cash', 'asset'], ['1010', 'البنك والمحافظ', 'Bank & wallets', 'asset'], ['1100', 'العملاء (آجل)', 'Receivables', 'asset'], ['1200', 'المخزون', 'Inventory', 'asset'],
  ['2000', 'الموردون', 'Payables', 'liability'], ['2100', 'ضريبة القيمة المضافة المستحقة', 'VAT payable', 'liability'], ['3000', 'رأس المال والأرباح المحتجزة', 'Equity', 'equity'],
  ['4000', 'إيراد المبيعات', 'Sales revenue', 'revenue'], ['4100', 'مرتجعات المبيعات', 'Sales returns', 'revenue'],
  ['5000', 'تكلفة البضاعة المباعة', 'Cost of goods sold', 'expense'], ['5100', 'فروق الجرد والتالف', 'Stock losses & count differences', 'expense'], ['6000', 'المصروفات', 'Expenses', 'expense'],
];
/** Cash goes to the till, everything else (card, transfer, wallet) to the bank. */
export const cashCode = (method: unknown) => (method === 'cash' ? '1000' : '1010');

async function account(ctx: HookCtx, code: string): Promise<RecordRow> {
  const have = (await ctx.find('ledgerAccount', { code }))[0]; if (have) return have;
  if (!CHART.some((x) => x[0] === code)) ctx.fail(400, 'VALIDATION_ERROR', `Unknown account ${code}`);
  // the first time the books are used the whole standard chart is created, so manual entries can use every account
  for (const [c, ar, en, type] of CHART) if (!(await ctx.find('ledgerAccount', { code: c }))[0]) await ctx.create('ledgerAccount', { code: c, name: ar, nameEn: en, type, active: true, system: true, debitTotal: 0, creditTotal: 0 });
  return (await ctx.find('ledgerAccount', { code }))[0];
}
/** Makes sure an account exists (the standard chart is created first), e.g. a till or bank account of its own. */
export async function openAccount(ctx: HookCtx, code: string, name: string, nameEn: string, type: 'asset' | 'liability' | 'equity' | 'revenue' | 'expense' = 'asset') {
  await account(ctx, '1000'); const have = (await ctx.find('ledgerAccount', { code }))[0]; return have ?? await ctx.create('ledgerAccount', { code, name, nameEn, type, active: true, system: false, debitTotal: 0, creditTotal: 0 });
}
type PostLine = { code: string; debit?: number; credit?: number };
const today = (ctx: HookCtx) => ctx.now.toISOString().slice(0, 10);
async function addTotals(ctx: HookCtx, accountId: string, debit: number, credit: number) { const a = (await ctx.get(accountId))!; await ctx.patch(accountId, { debitTotal: Number(a.data.debitTotal ?? 0) + debit, creditTotal: Number(a.data.creditTotal ?? 0) + credit }); }

/** Writes one balanced entry. Lines with no amount are skipped; an entry that does not balance is a bug and stops the whole transaction. */
export async function post(ctx: HookCtx, e: { memo: string; source: string; refId: string; lines: PostLine[]; date?: string }) {
  const lines = e.lines.filter((l) => Number(l.debit ?? 0) > 0 || Number(l.credit ?? 0) > 0); if (!lines.length) return;
  const dr = lines.reduce((a, l) => a + Number(l.debit ?? 0), 0), cr = lines.reduce((a, l) => a + Number(l.credit ?? 0), 0);
  if (dr !== cr) ctx.fail(500, 'UNBALANCED_JOURNAL', `Journal for ${e.source} does not balance (${dr} vs ${cr})`);
  const rows = await mapSeq(lines, async (l) => ({ accountId: (await account(ctx, l.code)).id, debit: Number(l.debit ?? 0), credit: Number(l.credit ?? 0) }));
  await ctx.create('journalEntry', { date: e.date ?? today(ctx), memo: e.memo, source: e.source, refId: e.refId, lines: rows, totalDebit: dr, totalCredit: cr });
  for (const r of rows) await addTotals(ctx, r.accountId, r.debit, r.credit);
}

export const ledgerAccount: EntityDef = { key: 'ledgerAccount', module: 'ledgerAccounts', labelEn: 'Account', labelAr: 'حساب', titleField: 'name', subtitleField: 'code', searchFields: ['code', 'name', 'nameEn'], filterable: ['type', 'active'], noDelete: true, defaultSort: { field: 'code', dir: 'asc' },
  fields: { code: { type: 'string', required: true, unique: true, max: 10 }, name: { type: 'string', required: true }, nameEn: { type: 'string', max: 120 }, type: { type: 'enum', values: ['asset', 'liability', 'equity', 'revenue', 'expense'], required: true }, active: { type: 'bool', default: true },
    system: { type: 'bool', readonly: true }, debitTotal: { type: 'money', readonly: true }, creditTotal: { type: 'money', readonly: true } },
  beforeSave: (_c, { action, data, existing }) => action === 'create' ? { ...data, system: false, debitTotal: 0, creditTotal: 0 } : { ...existing!.data, name: data.name ?? existing!.data.name, nameEn: data.nameEn ?? existing!.data.nameEn, active: data.active ?? existing!.data.active } };

type JLine = { accountId: string; debit: number; credit: number };
/** One entry of the journal: debits equal credits, never edited or deleted. A wrong entry is cancelled with a reversing entry (give `reversesId`), which swaps every line. */
export const journalEntry: EntityDef = { key: 'journalEntry', module: 'journal', labelEn: 'Journal entry', labelAr: 'قيد يومية', titleField: '$code', subtitleField: 'memo', autoCode: 'JE-', noUpdate: true, noDelete: true, searchFields: ['memo'], filterable: ['source', 'date', 'refId'], defaultSort: { field: 'date', dir: 'desc' },
  fields: { date: { type: 'date' }, memo: { type: 'string', required: true, max: 200 }, reversesId: { type: 'ref', entity: 'journalEntry' },
    lines: { type: 'lines', max: 50, fields: { accountId: { type: 'ref', entity: 'ledgerAccount', required: true }, debit: { type: 'money', min: 0, default: 0 }, credit: { type: 'money', min: 0, default: 0 } } },
    source: { type: 'string', readonly: true }, refId: { type: 'string', readonly: true }, totalDebit: { type: 'money', readonly: true }, totalCredit: { type: 'money', readonly: true } },
  beforeSave: async (ctx, { data }) => {
    const date = String(data.date ?? today(ctx));
    if (data.reversesId) {
      const o = (await ctx.get(String(data.reversesId)))!; if (o.data.source === 'reversal') ctx.fail(409, 'CANNOT_REVERSE', 'A reversing entry cannot be reversed');
      if ((await ctx.find('journalEntry', { reversesId: o.id })).length) ctx.fail(409, 'ALREADY_REVERSED', 'This entry was already reversed');
      const lines = (o.data.lines as JLine[]).map((l) => ({ accountId: l.accountId, debit: l.credit, credit: l.debit }));
      return { ...data, date, lines, source: 'reversal', refId: o.id, totalDebit: o.data.totalCredit, totalCredit: o.data.totalDebit };
    }
    const lines = (data.lines as JLine[] | undefined) ?? []; if (lines.length < 2) ctx.fail(400, 'VALIDATION_ERROR', 'An entry needs at least two lines', 'lines');
    for (const l of lines) {
      if ((Number(l.debit) > 0) === (Number(l.credit) > 0)) ctx.fail(400, 'VALIDATION_ERROR', 'Each line must have either a debit or a credit', 'lines');
      const a = await ctx.get(l.accountId); if (a?.data.active === false) ctx.fail(409, 'ACCOUNT_INACTIVE', 'This account is not in use');
    }
    const dr = lines.reduce((a, l) => a + Number(l.debit), 0), cr = lines.reduce((a, l) => a + Number(l.credit), 0); if (dr !== cr) ctx.fail(409, 'UNBALANCED', `Debits (${dr}) must equal credits (${cr})`);
    return { ...data, date, source: 'manual', refId: '', totalDebit: dr, totalCredit: cr };
  },
  afterSave: async (ctx, { record }) => { for (const l of record.data.lines as JLine[]) await addTotals(ctx, l.accountId, Number(l.debit), Number(l.credit)); } };

/** Money spent by the shop (rent, salaries, utilities...). Paid from the till or the bank; recorded in the journal at once. Permanent. */
export const expense: EntityDef = { key: 'expense', module: 'expenses', labelEn: 'Expense', labelAr: 'مصروف', titleField: '$code', subtitleField: 'category', autoCode: 'EX-', noUpdate: true, noDelete: true, searchFields: ['note'], filterable: ['category', 'branchId', 'date'], defaultSort: { field: 'date', dir: 'desc' },
  fields: { category: { type: 'enum', values: ['rent', 'salaries', 'utilities', 'shipping', 'maintenance', 'marketing', 'other'], default: 'other' }, amount: { type: 'money', min: 1, required: true }, method: { type: 'enum', values: ['cash', 'bank'], default: 'cash' },
    date: { type: 'date' }, branchId: { type: 'ref', entity: 'branch' }, note: { type: 'string', max: 300 } },
  beforeSave: (ctx, { data }) => ({ ...data, date: data.date ?? today(ctx) }),
  afterSave: async (ctx, { record }) => await post(ctx, { memo: `expense ${record.code}`, source: 'expense', refId: record.id, date: String(record.data.date), lines: [{ code: '6000', debit: Number(record.data.amount) }, { code: record.data.method === 'cash' ? '1000' : '1010', credit: Number(record.data.amount) }] }) };

/** Trial balance, profit and loss for [from, to], and the balance sheet as of `to`, worked out from the journal. */
export function accountingSummary(accounts: RecordRow[], entries: RecordRow[], from?: string, to?: string) {
  const by = new Map(accounts.map((a) => [a.id, a] as const)); const upto = new Map<string, { d: number; c: number }>(); const period = new Map<string, { d: number; c: number }>();
  const bump = (m: Map<string, { d: number; c: number }>, id: string, d: number, c: number) => { const x = m.get(id) ?? { d: 0, c: 0 }; x.d += d; x.c += c; m.set(id, x); };
  for (const e of entries) {
    const date = String(e.data.date); if (to && date > to) continue;
    for (const l of e.data.lines as JLine[]) { bump(upto, l.accountId, Number(l.debit), Number(l.credit)); if (!from || date >= from) bump(period, l.accountId, Number(l.debit), Number(l.credit)); }
  }
  const sorted = [...accounts].sort((a, b) => String(a.data.code).localeCompare(String(b.data.code)));
  const trial = sorted.map((a) => { const x = upto.get(a.id) ?? { d: 0, c: 0 }; return { code: a.data.code, name: a.data.name, nameEn: a.data.nameEn, type: a.data.type, debit: x.d, credit: x.c, balance: x.d - x.c }; }).filter((r) => r.debit || r.credit);
  const sum = (type: string, m: Map<string, { d: number; c: number }>, sign: 1 | -1) => [...m].filter(([id]) => by.get(id)?.data.type === type).reduce((a, [, x]) => a + sign * (x.d - x.c), 0);
  const revenue = sum('revenue', period, -1), expenses = sum('expense', period, 1);
  const assets = sum('asset', upto, 1), liabilities = sum('liability', upto, -1), equity = sum('equity', upto, -1), earnings = sum('revenue', upto, -1) - sum('expense', upto, 1);
  const vat = upto.get(accounts.find((a) => a.data.code === '2100')?.id ?? '') ?? { d: 0, c: 0 };
  return { trialBalance: { rows: trial, totalDebit: trial.reduce((a, r) => a + r.debit, 0), totalCredit: trial.reduce((a, r) => a + r.credit, 0) },
    profitAndLoss: { revenue, expenses, netProfit: revenue - expenses }, balanceSheet: { assets, liabilities, equity, currentEarnings: earnings, balanced: assets === liabilities + equity + earnings }, vatPayable: vat.c - vat.d };
}

export const AUTOMOTIVE_BOOK_ENTITIES: EntityDef[] = [ledgerAccount, journalEntry, expense];
