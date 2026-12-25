'use client';
import { Icon } from '@/components/site2/Icon';
import { useEffect, useState } from 'react';
import { api, ApiError } from '@/lib/api';
import { enumLabel } from '@/lib/i18n';
import { ErrorBox, Loading, useApp, useAsync, type Rec } from '@/components/app/AppShell';
import { MONEY_PAGES } from '@/lib/money-pages';

interface Acc { trialBalance: { rows: { code: string; name: string; nameEn: string; debit: number; credit: number; balance: number }[]; totalDebit: number; totalCredit: number }; profitAndLoss: { revenue: number; expenses: number; netProfit: number }; balanceSheet: { assets: number; liabilities: number; equity: number; currentEarnings: number; balanced: boolean }; vatPayable: number; cash: { id: string | null; name: string; kind: string; code: string; balance: number }[]; started: boolean }
interface Stmt { kind: string; party: { name: string }; rows: { date: string; type: string; ref: string; debit: number; credit: number; balance: number }[]; balance: number }

/** Business finance: cash and bank balances, profit and loss, VAT, trial balance, account statements and project profitability. */
export default function Finance() {
  const app = useApp(); const { locale } = app; const t = (ar: string, en: string) => (locale === 'ar' ? ar : en);
  const [from, setFrom] = useState(''); const [to, setTo] = useState(''); const [kind, setKind] = useState<'customer' | 'supplier'>('customer'); const [party, setParty] = useState(''); const [msg, setMsg] = useState<string | null>(null);
  useEffect(() => { app.ensureRefs(['customer', 'supplier']); }, [app]);
  const acc = useAsync<Acc>(async () => (await api<Acc>(`/tenant/business/accounting?${new URLSearchParams({ ...(from ? { from } : {}), ...(to ? { to } : {}) })}`)).data as unknown as Acc, [from, to]);
  const stmt = useAsync<Stmt | null>(async () => (party ? ((await api<Stmt>(`/tenant/business/statement/${kind}/${party}`)).data as unknown as Stmt) : null), [kind, party]);
  const projects = useAsync<{ data: Rec[] }>(() => api<Rec[]>('/tenant/p/project?pageSize=100').then((r) => ({ data: r.data })).catch(() => ({ data: [] })), []);
  if (acc.error) return <ErrorBox error={acc.error} retry={acc.reload} />; if (!acc.data || !projects.data) return <Loading />;
  const a = acc.data; const m = (n: number) => app.money(n);
  async function open() { setMsg(null); try { await api('/tenant/business/books/open', { method: 'POST', body: {} }); acc.reload(); } catch (e) { setMsg(e instanceof ApiError ? e.message : t('حدث خطأ', 'Something went wrong')); } }
  const typeLabel = (x: string) => ({ invoice: t('فاتورة', 'Invoice'), payment: t('دفعة', 'Payment'), goods_received: t('استلام بضاعة', 'Goods received') } as Record<string, string>)[x] ?? x;
  const profit = projects.data.data.map((p) => { const inv = Number(p.data.invoiced ?? 0), sp = Number(p.data.spent ?? 0); return { p, inv, col: Number(p.data.collected ?? 0), sp, profit: inv - sp, margin: inv > 0 ? Math.round(((inv - sp) * 100) / inv) : null }; }).sort((x, y) => y.profit - x.profit);
  return (
    <>
      <h1 style={{ fontSize: '1.6rem', margin: 0 }}>{t(...MONEY_PAGES['/app/finance'])}</h1>
      {!a.started && <section className="card" style={{ display: 'grid', gap: 8 }}><b>{t('الدفاتر المحاسبية لم تُفتح بعد', 'The books are not open yet')}</b><span className="muted small">{t('عندك حركات قديمة. ابدأ الدفاتر مرة واحدة: النقدية والفواتير غير المسددة والمخزون بالتكلفة تتحول لأرصدة افتتاحية، وبعدها كل عملية تُسجَّل تلقائيًا.', 'You have earlier activity. Open the books once: cash, unpaid invoices and stock at cost become opening balances; every operation is then recorded automatically.')}</span><div><button className="btn primary" onClick={open}>{t('فتح الدفاتر', 'Open the books')}</button></div>{msg && <p role="alert" className="error">{msg}</p>}</section>}
      <section className="card row" style={{ gap: 8, flexWrap: 'wrap' }}><label>{t('من', 'From')} <input type="date" value={from} onChange={(e) => setFrom(e.target.value)} /></label><label>{t('إلى', 'To')} <input type="date" value={to} onChange={(e) => setTo(e.target.value)} /></label></section>
      <div className="grid g2">
        <section className="card"><h3>{t('الخزائن والبنوك', 'Tills & banks')}</h3>{a.cash.map((c) => <div key={c.code} className="row between small"><span>{c.id ? c.name : c.kind === 'cash' ? t('الخزينة العامة', 'General cash') : t('البنك والمحافظ العامة', 'General bank & wallets')} <span className="muted">({enumLabel(c.kind, locale)})</span></span><b className="mono">{m(c.balance)}</b></div>)}</section>
        <section className="card"><h3>{t('الأرباح والخسائر', 'Profit & loss')}</h3>
          <div className="row between small"><span>{t('الإيرادات', 'Revenue')}</span><b className="mono">{m(a.profitAndLoss.revenue)}</b></div><div className="row between small"><span>{t('المصروفات وتكلفة البضاعة', 'Expenses & cost of goods')}</span><b className="mono">{m(a.profitAndLoss.expenses)}</b></div>
          <div className="row between"><b>{t('صافي الربح', 'Net profit')}</b><b className="mono" style={{ color: a.profitAndLoss.netProfit < 0 ? 'var(--danger, #c0392b)' : undefined }}>{m(a.profitAndLoss.netProfit)}</b></div>
          <div className="row between small"><span>{t('ضريبة القيمة المضافة المستحقة', 'VAT payable')}</span><b className="mono">{m(a.vatPayable)}</b></div></section>
        <section className="card"><h3>{t('الميزانية', 'Balance sheet')}</h3>
          <div className="row between small"><span>{t('الأصول', 'Assets')}</span><b className="mono">{m(a.balanceSheet.assets)}</b></div><div className="row between small"><span>{t('الالتزامات', 'Liabilities')}</span><b className="mono">{m(a.balanceSheet.liabilities)}</b></div>
          <div className="row between small"><span>{t('حقوق الملكية + الأرباح', 'Equity + earnings')}</span><b className="mono">{m(a.balanceSheet.equity + a.balanceSheet.currentEarnings)}</b></div><span className={a.balanceSheet.balanced ? 'muted small' : 'error small'}>{a.balanceSheet.balanced ? t('✓ الميزانية متزنة', '✓ Balanced') : t('غير متزنة', 'Not balanced')}</span></section>
        <section className="card"><h3>{t('ميزان المراجعة', 'Trial balance')}</h3><div style={{ overflowX: 'auto', maxHeight: 260 }}><table className="table"><thead><tr><th>{t('الحساب', 'Account')}</th><th>{t('مدين', 'Debit')}</th><th>{t('دائن', 'Credit')}</th></tr></thead>
          <tbody>{a.trialBalance.rows.map((r) => <tr key={r.code}><td>{r.code} {locale === 'ar' ? r.name : r.nameEn || r.name}</td><td className="mono">{m(r.debit)}</td><td className="mono">{m(r.credit)}</td></tr>)}<tr><td><b>{t('الإجمالي', 'Total')}</b></td><td className="mono"><b>{m(a.trialBalance.totalDebit)}</b></td><td className="mono"><b>{m(a.trialBalance.totalCredit)}</b></td></tr></tbody></table></div></section>
      </div>
      <section className="card" style={{ display: 'grid', gap: 8 }}>
        <div className="row between" style={{ flexWrap: 'wrap', gap: 8 }}><h3 style={{ margin: 0 }}>{t('كشف حساب', 'Account statement')}</h3>
          <div className="row" style={{ gap: 6 }}><select value={kind} onChange={(e) => { setKind(e.target.value as 'customer' | 'supplier'); setParty(''); }} aria-label={t('نوع الطرف', 'Party type')}><option value="customer">{t('عميل', 'Customer')}</option><option value="supplier">{t('مورد', 'Supplier')}</option></select>
            <select value={party} onChange={(e) => setParty(e.target.value)} aria-label={t('الطرف', 'Party')}><option value="">—</option>{app.refOptions(kind).map((o) => <option key={o.id} value={o.id}>{o.title}</option>)}</select>{stmt.data && <button className="btn small" onClick={() => window.print()}><Icon name="printer" size={16} /></button>}</div></div>
        {stmt.data && <><b>{stmt.data.party.name} — {kind === 'customer' ? t('المستحق على العميل', 'Owed by the customer') : t('المستحق للمورد', 'Owed to the supplier')}: <span className="mono">{m(stmt.data.balance)}</span></b>
          <div style={{ overflowX: 'auto' }}><table className="table"><thead><tr><th>{t('التاريخ', 'Date')}</th><th>{t('البيان', 'Type')}</th><th>{t('المرجع', 'Ref')}</th><th>{t('مدين', 'Debit')}</th><th>{t('دائن', 'Credit')}</th><th>{t('الرصيد', 'Balance')}</th></tr></thead>
            <tbody>{stmt.data.rows.map((r) => <tr key={r.ref}><td>{r.date}</td><td>{typeLabel(r.type)}</td><td>{r.ref}</td><td className="mono">{r.debit ? m(r.debit) : ''}</td><td className="mono">{r.credit ? m(r.credit) : ''}</td><td className="mono">{m(r.balance)}</td></tr>)}{!stmt.data.rows.length && <tr><td colSpan={6} className="muted">—</td></tr>}</tbody></table></div></>}
      </section>
      <section className="card" style={{ display: 'grid', gap: 8 }}><h3 style={{ margin: 0 }}>{t('ربحية المشاريع', 'Project profitability')}</h3>
        <div style={{ overflowX: 'auto' }}><table className="table"><thead><tr><th>{t('المشروع', 'Project')}</th><th>{t('المفوتر', 'Invoiced')}</th><th>{t('المحصّل', 'Collected')}</th><th>{t('المصروف', 'Spent')}</th><th>{t('الربح', 'Profit')}</th><th>%</th></tr></thead>
          <tbody>{profit.map((x) => <tr key={x.p.id}><td>{String(x.p.data.name)}</td><td className="mono">{m(x.inv)}</td><td className="mono">{m(x.col)}</td><td className="mono">{m(x.sp)}</td><td className="mono" style={{ color: x.profit < 0 ? 'var(--danger, #c0392b)' : undefined }}>{m(x.profit)}</td><td>{x.margin === null ? '—' : `${x.margin}%`}</td></tr>)}{!profit.length && <tr><td colSpan={6} className="muted">—</td></tr>}</tbody></table></div></section>
    </>
  );
}
