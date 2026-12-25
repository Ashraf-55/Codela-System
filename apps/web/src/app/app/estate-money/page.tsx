'use client';
import { Icon } from '@/components/site2/Icon';
import { minorToNumber, parseAmount } from '@codela/shared/src/money';
import Link from 'next/link';
import { useState } from 'react';
import { api, type ApiError } from '@/lib/api';
import { enumLabel } from '@/lib/i18n';
import { ErrorBox, Loading, useApp, useAsync } from '@/components/app/AppShell';
import { MONEY_PAGES } from '@/lib/money-pages';

type Group = { key: string; total: number; count: number };
interface Finance { month: string; collected: Group[]; spent: Group[]; collectedTotal: number; spentTotal: number; net: number; overdueTotal: number; overdueCount: number; commissionsPending: number | null }
interface TRow { brokerId: string; name: string; target: number; dealsTarget: number | null; achieved: number; deals: number; pct: number | null; targetId: string | null }
interface Targets { month: string; rows: TRow[]; target: number; achieved: number; pct: number | null }

/** Estate: one page for the agency's month — money in (instalments by method), money out (expenses by category), what is overdue, and each broker's sales target against completed deals. All sums come from the server. */
export default function EstateMoney() {
  const app = useApp(); const t = (ar: string, en: string) => (app.locale === 'ar' ? ar : en);
  const [month, setMonth] = useState(() => new Date().toISOString().slice(0, 7));
  const canMoney = app.can('installments.read') || app.can('expenses.read'); const canTargets = app.can('brokers.read') && app.can('sales.read');
  const fin = useAsync(() => (canMoney ? api<Finance>(`/tenant/realestate/finance?month=${month}`).then((r) => r.data) : Promise.resolve(null)), [month]);
  const tgt = useAsync(() => (canTargets ? api<Targets>(`/tenant/realestate/targets?month=${month}`).then((r) => r.data) : Promise.resolve(null)), [month]);
  if (!canMoney && !canTargets) return <div className="alert warn" role="alert">{t('لا تملك صلاحية عرض المالية أو المستهدفات.', 'You cannot view finance or targets.')}</div>;
  const expDef = app.entity('expense'); const payDef = app.entity('installmentPayment');
  const bars = (title: string, groups: Group[], label: (k: string) => string, total: number, tone: string, testid: string) => (
    <section className="card stack" data-testid={testid}><h2 style={{ margin: 0, fontSize: '1.1rem' }}>{title}</h2>
      {!groups.length ? <p className="muted">{t('لا توجد حركات في هذا الشهر.', 'Nothing this month.')}</p>
        : <ul className="stack" style={{ listStyle: 'none', padding: 0, margin: 0 }}>{[...groups].sort((a, b) => b.total - a.total).map((g) => <li key={g.key} className="stack" style={{ gap: 4 }}>
          <div className="row" style={{ justifyContent: 'space-between' }}><span>{label(g.key)} <span className="muted small">({g.count})</span></span><b className="mono">{app.money(g.total)}</b></div>
          <div className={`bar ${tone}`} aria-hidden="true"><i style={{ width: `${total > 0 ? Math.max(2, (Math.abs(g.total) / total) * 100) : 0}%` }} /></div></li>)}</ul>}
    </section>);
  return (
    <>
      <div className="row" style={{ justifyContent: 'space-between', flexWrap: 'wrap', gap: 12 }}>
        <h1 style={{ fontSize: '1.6rem', margin: 0 }}>{t(...MONEY_PAGES['/app/estate-money'])}</h1>
        <label className="row small" style={{ gap: 8 }}>{t('الشهر', 'Month')}<input type="month" value={month} onChange={(e) => e.target.value && setMonth(e.target.value)} style={{ width: 'auto' }} data-testid="em-month" /></label>
      </div>
      {canMoney && (fin.error ? <ErrorBox error={fin.error} retry={fin.reload} /> : !fin.data ? <Loading /> : <>
        <section className="grid g4" aria-label={t('ملخص الشهر', 'Month summary')}>
          <div className="card kpi"><span className="muted small">{t('المحصَّل', 'Collected')}</span><b data-testid="em-in" style={{ color: 'var(--color-success, #059669)' }}>{app.money(fin.data.collectedTotal)}</b></div>
          <div className="card kpi"><span className="muted small">{t('المصروفات', 'Expenses')}</span><b data-testid="em-out">{app.money(fin.data.spentTotal)}</b></div>
          <div className="card kpi"><span className="muted small">{t('الصافي', 'Net')}</span><b data-testid="em-net" style={{ color: fin.data.net < 0 ? 'var(--color-danger, #dc2626)' : undefined }}>{app.money(fin.data.net)}</b></div>
          <div className="card kpi"><span className="muted small">{t('أقساط متأخرة', 'Overdue instalments')}</span><b data-testid="em-overdue">{app.money(fin.data.overdueTotal)}</b><span className="muted small">{fin.data.overdueCount ? <Link href="/app/collections">{t(`${fin.data.overdueCount} قسط — التحصيل`, `${fin.data.overdueCount} due — collections`)}</Link> : t('لا يوجد', 'None')}</span></div>
        </section>
        {fin.data.commissionsPending !== null && fin.data.commissionsPending > 0 && <div className="alert info" role="status">{t('عمولات مستحقة لم تُصرف بعد: ', 'Commissions waiting to be paid: ')}<b className="mono">{app.money(fin.data.commissionsPending)}</b> — <Link href="/app/commissions">{t('صرف العمولات', 'Pay commissions')}</Link></div>}
        <div className="grid g2">
          {app.can('installments.read') && bars(t('المحصَّل حسب طريقة الدفع', 'Collected by method'), fin.data.collected, (k) => enumLabel(k, app.locale, payDef?.fields.method), fin.data.collectedTotal, '', 'em-collected')}
          {app.can('expenses.read') && bars(t('المصروفات حسب البند', 'Expenses by category'), fin.data.spent, (k) => enumLabel(k, app.locale, expDef?.fields.category), fin.data.spentTotal, 'hot', 'em-spent')}
        </div>
        {app.can('expenses.create') && <div><Link className="btn ghost" href="/app/e/expense/new">{t('تسجيل مصروف', 'Record an expense')}</Link></div>}
      </>)}
      {canTargets && (tgt.error ? <ErrorBox error={tgt.error} retry={tgt.reload} /> : !tgt.data ? <Loading /> : <Targets data={tgt.data} month={month} reload={tgt.reload} />)}
    </>
  );
}

function Targets({ data, month, reload }: { data: Targets; month: string; reload: () => void }) {
  const app = useApp(); const t = (ar: string, en: string) => (app.locale === 'ar' ? ar : en);
  const [edit, setEdit] = useState<string | null>(null); const [val, setVal] = useState(''); const [busy, setBusy] = useState(false); const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const canSet = app.can('brokers.update') || app.can('brokers.create');
  const save = async (r: TRow) => {
    const target = parseAmount(val, app.currency); if (!Number.isFinite(target) || target < 0) return;
    setBusy(true); setMsg(null);
    try {
      if (r.targetId) await api(`/tenant/p/salesTarget/${r.targetId}`, { method: 'PATCH', body: { target } });
      else await api('/tenant/p/salesTarget', { method: 'POST', body: { brokerId: r.brokerId, month, target } });
      setMsg({ ok: true, text: t(`تم حفظ مستهدف ${r.name}.`, `Saved ${r.name}'s target.`) }); setEdit(null); reload();
    } catch (e) { setMsg({ ok: false, text: (e as ApiError).message }); } finally { setBusy(false); }
  };
  return (
    <section className="card stack" data-testid="em-targets">
      <div className="row" style={{ justifyContent: 'space-between', flexWrap: 'wrap' }}><h2 style={{ margin: 0, fontSize: '1.1rem' }}>{t('مستهدفات الوسطاء', 'Broker targets')}</h2>
        <span className="small">{t('الإجمالي: ', 'Total: ')}<b className="mono">{app.money(data.achieved)}</b> / <span className="mono">{app.money(data.target)}</span>{data.pct !== null && <b> ({data.pct}%)</b>}</span></div>
      {msg && <div className={`alert ${msg.ok ? 'ok' : 'error'}`} role="status">{msg.text}</div>}
      {!data.rows.length ? <p className="muted">{t('لا يوجد وسطاء نشطون.', 'No active brokers.')}</p> : <div className="table-wrap"><table><caption className="sr-only">{t('مستهدفات الوسطاء', 'Broker targets')}</caption>
        <thead><tr><th scope="col">{t('الوسيط', 'Broker')}</th><th scope="col">{t('المستهدف', 'Target')}</th><th scope="col">{t('المحقَّق', 'Achieved')}</th><th scope="col">{t('الصفقات', 'Deals')}</th><th scope="col" style={{ minWidth: 140 }}>{t('نسبة الإنجاز', 'Progress')}</th></tr></thead>
        <tbody>{data.rows.map((r) => <tr key={r.brokerId}>
          <th scope="row" style={{ fontWeight: 600 }}>{r.name}</th>
          <td>{edit === r.brokerId ? <form className="row" style={{ gap: 6 }} onSubmit={(e) => { e.preventDefault(); void save(r); }}><input type="number" min={1} step="any" value={val} onChange={(e) => setVal(e.target.value)} style={{ width: 130 }} aria-label={t('المستهدف', 'Target')} autoFocus /><button className="btn sm" disabled={busy || val === ''}>{t('حفظ', 'Save')}</button><button type="button" className="btn sm ghost" onClick={() => setEdit(null)}>{t('إلغاء', 'Cancel')}</button></form>
            : <span className="row" style={{ gap: 6 }}><span className="mono">{r.target ? app.money(r.target) : '—'}</span>{canSet && <button className="btn sm ghost" onClick={() => { setEdit(r.brokerId); setVal(r.target ? String(minorToNumber(r.target, app.currency)) : ''); }} aria-label={t(`تعديل مستهدف ${r.name}`, `Edit ${r.name}'s target`)}><Icon name="pencil" size={16} /></button>}</span>}</td>
          <td className="mono">{app.money(r.achieved)}</td><td>{r.deals}{r.dealsTarget ? ` / ${r.dealsTarget}` : ''}</td>
          <td>{r.pct === null ? <span className="muted small">{t('بلا مستهدف', 'No target')}</span> : <div className="stack" style={{ gap: 4 }}><b className="small">{r.pct}%</b><div className={`bar ${r.pct >= 100 ? '' : r.pct < 50 ? 'hot' : ''}`} role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.min(100, r.pct)} aria-label={r.name}><i style={{ width: `${Math.min(100, r.pct)}%` }} /></div></div>}</td>
        </tr>)}</tbody></table></div>}
    </section>
  );
}
