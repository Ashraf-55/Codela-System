'use client';
import { useState } from 'react';
import { toMinor } from '@codela/shared/src/money';
import { ApiError, api } from '@/lib/api';
import { enumLabel } from '@/lib/i18n';
import { ErrorBox, Loading, useApp, useAsync, type Rec } from '@/components/app/AppShell';
import { MONEY_PAGES } from '@/lib/money-pages';

interface Acc { trialBalance: { rows: { code: string; name: string; nameEn: string; balance: number }[] }; profitAndLoss: { revenue: number; expenses: number; netProfit: number }; vatPayable: number }
const SOURCE: Record<string, [string, string]> = { order: ['بيع', 'Sale'], order_refund: ['رد مبلغ', 'Refund'], supplier_payment: ['دفعة مورد', 'Supplier payment'], expense: ['مصروف', 'Expense'], stock: ['مخزون', 'Stock'], manual: ['قيد يدوي', 'Manual entry'], reversal: ['قيد عكسي', 'Reversal'] };

/** The restaurant's money: what is in the till and the bank right now (from the books every sale, supplier payment and expense writes to), expenses, moving cash to the bank, and shift differences. */
export default function Treasury() {
  const app = useApp(); const { locale, currency } = app; const t = (ar: string, en: string) => (locale === 'ar' ? ar : en);
  const today = new Date().toISOString().slice(0, 10); const month = `${today.slice(0, 7)}-01`;
  const acc = useAsync(() => api<Acc>(`/tenant/auto/accounting?from=${month}&to=${today}`).then((r) => r.data), []);
  const data = useAsync(async () => ({ entries: (await api<Rec[]>('/tenant/p/journalEntry?pageSize=15')).data, accounts: (await api<Rec[]>('/tenant/p/ledgerAccount?pageSize=100')).data, shifts: app.entity('shift') ? (await api<Rec[]>('/tenant/p/shift?status=closed&pageSize=5')).data : [] }), []);
  const [ex, setEx] = useState({ category: 'utilities', amount: '', method: 'cash', note: '' }); const [dep, setDep] = useState(''); const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null); const [busy, setBusy] = useState(false);
  if (!app.can('journal.read')) return <div className="alert warn" role="alert">{t('لا تملك صلاحية عرض الخزينة.', 'You cannot view the treasury.')}</div>;
  if (acc.error || data.error) return <ErrorBox error={(acc.error ?? data.error)!} retry={() => { acc.reload(); data.reload(); }} />; if (!acc.data || !data.data) return <Loading />;
  const bal = (code: string) => acc.data!.trialBalance.rows.find((r) => r.code === code)?.balance ?? 0; const m = (n: number) => app.money(n);
  const id = (code: string) => data.data!.accounts.find((a) => a.data.code === code)?.id;
  async function go(fn: () => Promise<unknown>, ok: string) { setBusy(true); setMsg(null); try { await fn(); setMsg({ ok: true, text: ok }); acc.reload(); data.reload(); } catch (e) { setMsg({ ok: false, text: (e as ApiError).message }); } finally { setBusy(false); } }
  const cats = app.entity('expense')?.fields.category?.values ?? [];
  return (
    <>
      <h1 style={{ fontSize: '1.6rem', margin: 0 }}>{t(...MONEY_PAGES['/app/treasury'])}</h1>
      <section className="grid g4" aria-label={t('الأرصدة', 'Balances')}>
        <div className="card kpi" style={{ borderTop: '4px solid #16a34a' }}><span className="small muted">{t('النقدية في الخزينة', 'Cash in the till')}</span><b style={{ fontSize: '1.6rem' }} data-testid="cash-balance">{m(bal('1000'))}</b></div>
        <div className="card kpi" style={{ borderTop: '4px solid #2563eb' }}><span className="small muted">{t('البنك والمحافظ', 'Bank & wallets')}</span><b style={{ fontSize: '1.6rem' }} data-testid="bank-balance">{m(bal('1010'))}</b></div>
        <div className="card kpi"><span className="small muted">{t('مستحق للموردين', 'Owed to suppliers')}</span><b style={{ fontSize: '1.6rem' }}>{m(-bal('2000'))}</b></div>
        <div className="card kpi"><span className="small muted">{t('صافي ربح الشهر', 'Net profit this month')}</span><b style={{ fontSize: '1.6rem', color: acc.data.profitAndLoss.netProfit < 0 ? 'var(--color-danger, #b91c1c)' : undefined }}>{m(acc.data.profitAndLoss.netProfit)}</b><span className="small muted">{t('ضريبة مستحقة', 'VAT owed')}: {m(acc.data.vatPayable)}</span></div></section>
      {msg && <div className={`alert ${msg.ok ? 'ok' : 'error'}`} role={msg.ok ? 'status' : 'alert'}>{msg.text}</div>}
      <div className="grid g2" style={{ alignItems: 'start' }}>
        {app.entity('expense')?.canCreate && <form className="card stack" aria-labelledby="ex-h" onSubmit={(e) => { e.preventDefault(); void go(() => api('/tenant/p/expense', { method: 'POST', body: { category: ex.category, amount: toMinor(ex.amount, currency), method: ex.method, note: ex.note || undefined } }).then(() => setEx({ ...ex, amount: '', note: '' })), t('سُجّل المصروف', 'Expense recorded')); }}>
          <h2 id="ex-h" style={{ margin: 0, fontSize: '1.1rem' }}>{t('➖ صرف مصروف', '➖ Pay an expense')}</h2>
          <div className="grid g2"><label className="field">{t('البند', 'Category')}<select value={ex.category} onChange={(e) => setEx({ ...ex, category: e.target.value })}>{cats.map((c) => <option key={c} value={c}>{enumLabel(c, locale, app.entity('expense')?.fields.category)}</option>)}</select></label>
            <label className="field">{t('المبلغ', 'Amount')}<input required inputMode="decimal" className="ltr" value={ex.amount} onChange={(e) => setEx({ ...ex, amount: e.target.value })} /></label>
            <label className="field">{t('من', 'From')}<select value={ex.method} onChange={(e) => setEx({ ...ex, method: e.target.value })}><option value="cash">{t('الخزينة (نقدي)', 'Till (cash)')}</option><option value="bank">{t('البنك', 'Bank')}</option></select></label>
            <label className="field">{t('ملاحظة', 'Note')}<input maxLength={300} value={ex.note} onChange={(e) => setEx({ ...ex, note: e.target.value })} /></label></div>
          <div><button className="btn primary" disabled={busy || !(toMinor(ex.amount || '0', currency) > 0)}>{t('تسجيل', 'Record')}</button></div></form>}
        {app.entity('journalEntry')?.canCreate && <form className="card stack" aria-labelledby="dep-h" onSubmit={(e) => { e.preventDefault(); const cash = id('1000'), bank = id('1010'); const amt = toMinor(dep, currency); if (!cash || !bank) return;
          void go(() => api('/tenant/p/journalEntry', { method: 'POST', body: { memo: t('إيداع نقدية الخزينة في البنك', 'Cash deposited to the bank'), lines: [{ accountId: bank, debit: amt, credit: 0 }, { accountId: cash, debit: 0, credit: amt }] } }).then(() => setDep('')), t('سُجّل الإيداع', 'Deposit recorded')); }}>
          <h2 id="dep-h" style={{ margin: 0, fontSize: '1.1rem' }}>{t('🏦 إيداع نقدية في البنك', '🏦 Deposit cash to the bank')}</h2>
          <label className="field">{t('المبلغ', 'Amount')}<input required inputMode="decimal" className="ltr" value={dep} onChange={(e) => setDep(e.target.value)} /></label>
          {!id('1000') && <p className="small muted" style={{ margin: 0 }}>{t('تظهر الحسابات بعد أول عملية بيع أو مصروف.', 'Accounts appear after the first sale or expense.')}</p>}
          <div><button className="btn" disabled={busy || !id('1000') || !(toMinor(dep || '0', currency) > 0) || toMinor(dep || '0', currency) > bal('1000')}>{t('إيداع', 'Deposit')}</button></div></form>}
      </div>
      {data.data.shifts.length > 0 && <section className="card stack"><h2 style={{ margin: 0, fontSize: '1.1rem' }}>{t('آخر الورديات المغلقة', 'Last closed shifts')}</h2><div className="table-wrap"><table><thead><tr><th scope="col">{t('الوردية', 'Shift')}</th><th scope="col">{t('المتوقع', 'Expected')}</th><th scope="col">{t('الفعلي', 'Counted')}</th><th scope="col">{t('الفرق', 'Difference')}</th></tr></thead>
        <tbody>{data.data.shifts.map((s) => <tr key={s.id}><th scope="row" className="mono">{s.code}</th><td className="mono">{m(Number(s.data.expectedCash ?? 0))}</td><td className="mono">{m(Number(s.data.closingCash ?? 0))}</td><td className="mono" style={{ color: Number(s.data.difference ?? 0) < 0 ? 'var(--color-danger, #b91c1c)' : undefined }}>{m(Number(s.data.difference ?? 0))}</td></tr>)}</tbody></table></div></section>}
      <section className="card stack"><h2 style={{ margin: 0, fontSize: '1.1rem' }}>{t('آخر الحركات', 'Latest movements')}</h2><div className="table-wrap"><table data-testid="journal"><thead><tr><th scope="col">{t('التاريخ', 'Date')}</th><th scope="col">{t('النوع', 'Kind')}</th><th scope="col">{t('البيان', 'Memo')}</th><th scope="col">{t('المبلغ', 'Amount')}</th></tr></thead>
        <tbody>{data.data.entries.map((e) => <tr key={e.id}><td className="mono">{String(e.data.date)}</td><td>{(SOURCE[String(e.data.source)] ?? [String(e.data.source), String(e.data.source)])[locale === 'ar' ? 0 : 1]}</td><td>{e.data.source === 'manual' ? String(e.data.memo) : <span className="mono">{String(e.data.memo).split(' ').pop()}</span>}</td><td className="mono">{m(Number(e.data.totalDebit))}</td></tr>)}</tbody></table></div>
        {!data.data.entries.length && <p className="muted">{t('لا حركات بعد.', 'Nothing yet.')}</p>}</section>
    </>
  );
}
