'use client';
import { Icon } from '@/components/site2/Icon';
import { intlTag } from '@codela/shared/src/locales';
import { useState } from 'react';
import { api, ApiError } from '@/lib/api';
import { ErrorBox, useApp, useAsync } from '@/components/app/AppShell';

// Business performance (plan 7.7): a period against the one of the same length just before it, the six-month trend,
// services, customers and the team — the numbers come from /business/insights; Excel and the printable PDF use the same report.
interface Fig { revenue: number; expenses: number; netProfit: number; invoiced: number; collected: number; newCustomers: number; dealsWon: number; wonValue: number; dealsLost: number; winRateBp: number; projectsStarted: number; projectsCompleted: number; projectCosts: number }
interface Ins {
  anomalies: { metric: 'revenue' | 'expenses' | 'collected'; current: number; previous: number; changePct: number }[];
  period: { from: string; to: string }; previousPeriod: { from: string; to: string }; current: Fig; previous: Fig;
  now: { openDeals: number; pipeline: number; weightedPipeline: number; activeProjects: number; overdueProjects: number; receivable: number };
  services: { id: string; name: string; projects: number; invoiced: number; costs: number; margin: number }[];
  customers: { id: string; name: string; invoiced: number; collected: number; costs: number; margin: number }[];
  staff: { id: string; name: string; done: number; open: number; overdue: number; minutes: number; onTimeBp: number }[] | null;
  trend: { month: string; revenue: number; expenses: number; invoiced: number; collected: number }[]; books: boolean; booksStarted: boolean; truncated: boolean;
}
const iso = (d: Date) => d.toISOString().slice(0, 10);
function preset(k: string): [string, string] {
  const n = new Date(); const y = n.getFullYear(), m = n.getMonth();
  if (k === 'last') return [iso(new Date(Date.UTC(y, m - 1, 1))), iso(new Date(Date.UTC(y, m, 0)))];
  if (k === 'quarter') { const q = Math.floor(m / 3) * 3; return [iso(new Date(Date.UTC(y, q, 1))), iso(new Date(Date.UTC(y, q + 3, 0)))]; }
  if (k === 'year') return [`${y}-01-01`, `${y}-12-31`];
  return [iso(new Date(Date.UTC(y, m, 1))), iso(new Date(Date.UTC(y, m + 1, 0)))];
}

export function BusinessInsights() {
  const app = useApp(); const { locale } = app; const t = (ar: string, en: string) => (locale === 'ar' ? ar : en); const m = (n: number) => app.money(n);
  const [range, setRange] = useState<[string, string]>(() => preset('month')); const [pick, setPick] = useState('month'); const [table, setTable] = useState(false);
  const res = useAsync<Ins | null>(async () => { if (!app.can('reports.read')) return null; try { return (await api<Ins>(`/tenant/business/insights?from=${range[0]}&to=${range[1]}`)).data as unknown as Ins; } catch (e) { if (e instanceof ApiError && e.status === 403) return null; throw e; } }, [range[0], range[1]]);
  if (res.error) return <ErrorBox error={res.error} retry={res.reload} />;
  if (res.data === null) return null; // no reports permission: the page shows the other reports only
  const d = res.data; const qs = `from=${range[0]}&to=${range[1]}&lang=${locale}`;
  const num = (n: number) => n.toLocaleString(intlTag(locale));
  const tile = (label: string, cur: number, prev: number, money: boolean, higherIsGood = true) => {
    const diff = prev ? Math.round(((cur - prev) / Math.abs(prev)) * 1000) / 10 : null; const up = cur > prev, same = cur === prev; const good = same ? null : up === higherIsGood;
    return (<div className="card kpi ins-kpi" key={label}><span>{label}</span><b className="mono">{money ? m(cur) : num(cur)}</b>
      <small className={`ins-delta ${good === null ? '' : good ? 'up' : 'down'}`}>{same ? '＝' : up ? '▲' : '▼'} {diff === null ? (same ? t('بدون تغيير', 'No change') : t('جديد', 'New')) : `${Math.abs(diff)}%`}</small>
      <small className="muted">{t('الفترة السابقة', 'Previous period')}: <span className="mono">{money ? m(prev) : num(prev)}</span></small></div>);
  };
  const max = d ? Math.max(1, ...d.trend.flatMap((x) => [x.revenue, x.expenses])) : 1;
  const monthName = (ym: string) => new Date(`${ym}-01T00:00:00Z`).toLocaleDateString(intlTag(locale), { month: 'short', year: '2-digit', timeZone: 'UTC' });
  const bar = (v: number, top: number) => <span className="ins-meter" aria-hidden><i style={{ width: `${top > 0 ? Math.max(2, Math.round((Math.max(0, v) / top) * 100)) : 0}%` }} /></span>;
  return (
    <section className="ins" aria-label={t('أداء الشركة', 'Company performance')}>
      <div className="row between" style={{ flexWrap: 'wrap', gap: 8 }}>
        <h2 style={{ margin: 0, fontSize: '1.2rem' }}>{t('أداء الشركة', 'Company performance')}</h2>
        <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
          <div className="seg" role="group" aria-label={t('الفترة', 'Period')}>{([['month', t('هذا الشهر', 'This month')], ['last', t('الشهر الماضي', 'Last month')], ['quarter', t('هذا الربع', 'This quarter')], ['year', t('هذا العام', 'This year')]] as const).map(([k, l]) =>
            <button key={k} className={`btn sm${pick === k ? ' primary' : ''}`} aria-pressed={pick === k} onClick={() => { setPick(k); setRange(preset(k)); }}>{l}</button>)}</div>
          <label className="small">{t('من', 'From')} <input type="date" value={range[0]} max={range[1]} onChange={(e) => { if (e.target.value) { setPick(''); setRange([e.target.value, range[1]]); } }} /></label>
          <label className="small">{t('إلى', 'To')} <input type="date" value={range[1]} min={range[0]} onChange={(e) => { if (e.target.value) { setPick(''); setRange([range[0], e.target.value]); } }} /></label>
          {app.can('invoices.export') && <a className="btn sm" href={`/api/v1/tenant/business/insights.xlsx?${qs}`}><Icon name="chart" size={16} /> {t('تصدير Excel', 'Export Excel')}</a>}
          <a className="btn sm" href={`/api/v1/tenant/business/insights/print?${qs}`} target="_blank" rel="noreferrer"><Icon name="printer" size={16} /> {t('طباعة / PDF', 'Print / PDF')}</a>
        </div>
      </div>
      {!d ? <div className="grid g4">{[0, 1, 2, 3].map((i) => <div key={i} className="skeleton" style={{ height: 96 }} />)}</div> : <>
        <p className="muted small" style={{ margin: 0 }}>{t('مقارنة', 'Comparing')} {d.period.from} → {d.period.to} {t('بالفترة', 'with')} {d.previousPeriod.from} → {d.previousPeriod.to}{d.truncated ? ` · ${t('بيانات كثيرة: تم حساب أول 20,000 سجل فقط', 'Large data: only the first 20,000 records were counted')}` : ''}</p>
        {d.anomalies.map((a) => <div key={a.metric} className="alert error" role="status">{({ revenue: t('الإيرادات قلّت', 'Revenue fell'), expenses: t('المصروفات زادت', 'Expenses rose'), collected: t('التحصيل قلّ', 'Collections fell') })[a.metric]} {Math.abs(a.changePct)}% {t('عن الفترة السابقة', 'against the previous period')}: {m(a.previous)} → {m(a.current)}</div>)}
        {d.books && !d.booksStarted && <p className="small" style={{ margin: 0 }}>ℹ️ {t('الدفاتر المحاسبية لم تُفتح بعد، لذلك الإيرادات والمصروفات صفر. افتحها من صفحة الإدارة المالية.', 'The books are not open yet, so revenue and expenses show zero. Open them from the Finance page.')}</p>}
        <div className="ins-kpis">
          {d.books && <>{tile(t('الإيرادات', 'Revenue'), d.current.revenue, d.previous.revenue, true)}{tile(t('المصروفات', 'Expenses'), d.current.expenses, d.previous.expenses, true, false)}{tile(t('صافي الربح', 'Net profit'), d.current.netProfit, d.previous.netProfit, true)}</>}
          {tile(t('المفوتر', 'Invoiced'), d.current.invoiced, d.previous.invoiced, true)}{tile(t('المحصّل', 'Collected'), d.current.collected, d.previous.collected, true)}
          {tile(t('عملاء جدد', 'New customers'), d.current.newCustomers, d.previous.newCustomers, false)}{tile(t('صفقات مكسوبة', 'Deals won'), d.current.dealsWon, d.previous.dealsWon, false)}{tile(t('قيمة الصفقات المكسوبة', 'Value of deals won'), d.current.wonValue, d.previous.wonValue, true)}
        </div>
        <div className="grid g4 ins-now">
          <div className="stat"><span className="muted small">{t('الصفقات المفتوحة', 'Open deals')}</span><b className="mono">{m(d.now.pipeline)}</b><small className="muted">{num(d.now.openDeals)} {t('صفقة', 'deals')} · {t('المرجّحة', 'weighted')}: <span className="mono">{m(d.now.weightedPipeline)}</span></small></div>
          <div className="stat"><span className="muted small">{t('نسبة الفوز', 'Win rate')}</span><b className="mono">{(d.current.winRateBp / 100).toFixed(1)}%</b><small className="muted">{num(d.current.dealsWon)} {t('مكسوبة', 'won')} · {num(d.current.dealsLost)} {t('خاسرة', 'lost')}</small></div>
          <div className="stat"><span className="muted small">{t('المشاريع الجارية', 'Live projects')}</span><b className="mono">{num(d.now.activeProjects)}</b><small className={d.now.overdueProjects ? 'error' : 'muted'}>{d.now.overdueProjects ? `${num(d.now.overdueProjects)} ${t('متأخرة عن موعدها', 'past their end date')}` : t('لا مشاريع متأخرة', 'None late')}</small></div>
          <div className="stat"><span className="muted small">{t('مستحق على العملاء', 'Owed by customers')}</span><b className="mono">{m(d.now.receivable)}</b><small className="muted">{t('تكاليف المشاريع في الفترة', 'Project costs in period')}: {m(d.current.projectCosts)}</small></div>
        </div>
        {d.books && <section className="card ins-trend">
          <div className="row between" style={{ flexWrap: 'wrap', gap: 6 }}><h3 style={{ margin: 0 }}>{t('الإيرادات والمصروفات — آخر 6 أشهر', 'Revenue and expenses — last 6 months')}</h3>
            <div className="row" style={{ gap: 12 }}><span className="ins-key"><i className="s1" />{t('الإيرادات', 'Revenue')}</span><span className="ins-key"><i className="s2" />{t('المصروفات', 'Expenses')}</span>
              <button className="btn sm" onClick={() => setTable((v) => !v)} aria-pressed={table}>{table ? t('عرض الرسم', 'Show chart') : t('عرض كجدول', 'Show table')}</button></div></div>
          {table ? <div style={{ overflowX: 'auto' }}><table className="table"><thead><tr><th>{t('الشهر', 'Month')}</th><th>{t('الإيرادات', 'Revenue')}</th><th>{t('المصروفات', 'Expenses')}</th><th>{t('المفوتر', 'Invoiced')}</th><th>{t('المحصّل', 'Collected')}</th></tr></thead>
            <tbody>{d.trend.map((x) => <tr key={x.month}><td>{monthName(x.month)}</td><td className="mono">{m(x.revenue)}</td><td className="mono">{m(x.expenses)}</td><td className="mono">{m(x.invoiced)}</td><td className="mono">{m(x.collected)}</td></tr>)}</tbody></table></div>
            : <div className="ins-chart" role="img" aria-label={t('رسم بياني للإيرادات والمصروفات الشهرية', 'Monthly revenue and expenses chart')}>
              {[1, 0.5].map((g) => <div key={g} className="ins-grid" style={{ bottom: `${g * 100}%` }}><span>{m(Math.round(max * g))}</span></div>)}
              {d.trend.map((x) => <div key={x.month} className="ins-col" tabIndex={0}>
                <div className="ins-bars"><i className="s1" style={{ height: `${(Math.max(0, x.revenue) / max) * 100}%` }} /><i className="s2" style={{ height: `${(Math.max(0, x.expenses) / max) * 100}%` }} /></div>
                <span className="ins-lbl">{monthName(x.month)}</span>
                <div className="ins-tip" role="tooltip"><b>{monthName(x.month)}</b><span><i className="s1" />{t('الإيرادات', 'Revenue')}: <b className="mono">{m(x.revenue)}</b></span><span><i className="s2" />{t('المصروفات', 'Expenses')}: <b className="mono">{m(x.expenses)}</b></span><span>{t('الصافي', 'Net')}: <b className="mono">{m(x.revenue - x.expenses)}</b></span></div>
              </div>)}
            </div>}
        </section>}
        <div className="grid g2">
          <section className="card"><h3>{t('أداء الخدمات', 'Services')}</h3>{!d.services.length ? <p className="muted small">{t('اربط المشاريع بخدمة لترى ربحية كل خدمة.', 'Link projects to a service to see what each service earns.')}</p> :
            <div style={{ overflowX: 'auto' }}><table className="table"><thead><tr><th>{t('الخدمة', 'Service')}</th><th>{t('المشاريع', 'Projects')}</th><th>{t('المفوتر', 'Invoiced')}</th><th>{t('الهامش', 'Margin')}</th></tr></thead>
              <tbody>{d.services.map((s) => <tr key={s.id}><td>{s.name}{bar(s.margin, d.services[0].margin)}</td><td className="mono">{num(s.projects)}</td><td className="mono">{m(s.invoiced)}</td><td className="mono" style={{ color: s.margin < 0 ? 'var(--danger)' : undefined }}>{m(s.margin)}</td></tr>)}</tbody></table></div>}</section>
          <section className="card"><h3>{t('أربح العملاء', 'Most profitable customers')}</h3>{!d.customers.length ? <p className="muted small">{t('لا فواتير في هذه الفترة.', 'No invoices in this period.')}</p> :
            <div style={{ overflowX: 'auto' }}><table className="table"><thead><tr><th>{t('العميل', 'Customer')}</th><th>{t('المفوتر', 'Invoiced')}</th><th>{t('المحصّل', 'Collected')}</th><th>{t('الهامش', 'Margin')}</th></tr></thead>
              <tbody>{d.customers.map((c) => <tr key={c.id}><td>{c.name}{bar(c.margin, d.customers[0].margin)}</td><td className="mono">{m(c.invoiced)}</td><td className="mono">{m(c.collected)}</td><td className="mono" style={{ color: c.margin < 0 ? 'var(--danger)' : undefined }}>{m(c.margin)}</td></tr>)}</tbody></table></div>}</section>
        </div>
        {d.staff && <section className="card"><h3>{t('إنتاجية الفريق', 'Team output')}</h3>{!d.staff.length ? <p className="muted small">—</p> :
          <div style={{ overflowX: 'auto' }}><table className="table"><thead><tr><th>{t('الموظف', 'Employee')}</th><th>{t('مهام منجزة', 'Tasks done')}</th><th>{t('في الموعد', 'On time')}</th><th>{t('مفتوحة', 'Open')}</th><th>{t('متأخرة', 'Late')}</th><th>{t('ساعات الحضور', 'Hours attended')}</th></tr></thead>
            <tbody>{d.staff.map((s) => <tr key={s.id}><td>{s.name}{bar(s.done, d.staff![0].done)}</td><td className="mono">{num(s.done)}</td><td className="mono">{s.done ? `${(s.onTimeBp / 100).toFixed(0)}%` : '—'}</td><td className="mono">{num(s.open)}</td><td className="mono">{s.overdue ? <span className="badge bad"><Icon name="alert" size={16} /> {num(s.overdue)}</span> : '0'}</td><td className="mono">{num(Math.round(s.minutes / 6) / 10)}</td></tr>)}</tbody></table></div>}</section>}
      </>}
    </section>
  );
}
