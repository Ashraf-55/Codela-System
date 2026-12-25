'use client';
import { Icon } from '@/components/site2/Icon';
import { useState } from 'react';
import { api, listAll } from '@/lib/api';
import { enumLabel } from '@/lib/i18n';
import { ErrorBox, Loading, useApp, useAsync, type Rec } from '@/components/app/AppShell';

interface Row { ingredientId: string; name: string; unit: string; stock: number; theoretical: number; waste: number; countLoss: number; purchased: number; actual: number; variance: number; variancePct: number | null; theoreticalCost: number; lossCost: number }
interface Usage { from: string; to: string; rows: Row[]; theoreticalCost: number; lossCost: number }

/** Theoretical usage (what the recipes of the dishes sold should use) against actual usage (that plus waste and what the stock counts found missing), per ingredient. */
export default function UsagePage() {
  const app = useApp(); const { locale } = app; const t = (ar: string, en: string) => (locale === 'ar' ? ar : en);
  const today = new Date().toISOString().slice(0, 10); const [from, setFrom] = useState(`${today.slice(0, 7)}-01`); const [to, setTo] = useState(today); const [branchId, setBranchId] = useState('');
  const branches = useAsync(() => (app.entity('branch') ? listAll<Rec>('branch') : Promise.resolve([] as Rec[])), []);
  const res = useAsync(() => api<Usage>(`/tenant/restaurant/usage?${new URLSearchParams({ from, to, ...(branchId ? { branchId } : {}) })}`).then((r) => r.data), [from, to, branchId]);
  if (!app.can('stock.read')) return <div className="alert warn" role="alert">{t('لا تملك صلاحية عرض المخزون.', 'You cannot view stock.')}</div>;
  if (res.error) return <ErrorBox error={res.error} retry={res.reload} />; if (!res.data) return <Loading />;
  const d = res.data; const unit = (u: string) => enumLabel(u, locale, app.entity('ingredient')?.fields.unit); const flag = (r: Row) => (r.variancePct ?? 0) > 5;
  return (
    <>
      <h1 style={{ fontSize: '1.6rem', margin: 0 }}>{t('الاستهلاك النظري مقابل الفعلي', 'Theoretical vs actual usage')}</h1>
      <p className="muted small" style={{ margin: 0 }}>{t('النظري = ما تحتاجه وصفات الأصناف المبيعة. الفعلي = النظري + الهالك + العجز الذي ظهر في الجرد. الفرق الكبير يعني هدرًا أو وصفة غير دقيقة أو فقدًا.', 'Theoretical = what the recipes of the dishes sold need. Actual = theoretical + waste + what stock counts found missing. A big gap means waste, a wrong recipe or loss.')}</p>
      <div className="row" style={{ flexWrap: 'wrap' }}><label className="field">{t('من', 'From')}<input type="date" className="ltr" value={from} max={to} onChange={(e) => e.target.value && setFrom(e.target.value)} /></label><label className="field">{t('إلى', 'To')}<input type="date" className="ltr" value={to} min={from} onChange={(e) => e.target.value && setTo(e.target.value)} /></label>
        {(branches.data?.length ?? 0) > 0 && <label className="field">{t('الفرع', 'Branch')}<select value={branchId} onChange={(e) => setBranchId(e.target.value)}><option value="">{t('كل الفروع', 'All branches')}</option>{branches.data!.map((b) => <option key={b.id} value={b.id}>{String(b.data.name)}</option>)}</select></label>}</div>
      <section className="grid g4"><div className="card kpi"><span className="small muted">{t('تكلفة الاستهلاك النظري', 'Theoretical cost')}</span><b style={{ fontSize: '1.4rem' }}>{app.money(d.theoreticalCost)}</b></div>
        <div className="card kpi" style={{ borderTop: '4px solid #dc2626' }}><span className="small muted">{t('تكلفة الهالك والعجز', 'Waste & loss cost')}</span><b style={{ fontSize: '1.4rem' }} data-testid="loss-cost">{app.money(d.lossCost)}</b></div>
        <div className="card kpi"><span className="small muted">{t('نسبة الفاقد من النظري', 'Loss vs theoretical')}</span><b style={{ fontSize: '1.4rem' }}>{d.theoreticalCost > 0 ? `${Math.round((d.lossCost / d.theoreticalCost) * 1000) / 10}%` : '—'}</b></div>
        <div className="card kpi"><span className="small muted">{t('مكوّنات فيها فرق أكبر من 5%', 'Ingredients over 5% gap')}</span><b style={{ fontSize: '1.4rem' }}>{d.rows.filter(flag).length}</b></div></section>
      <section className="card stack"><div className="table-wrap"><table data-testid="usage-table"><caption className="sr-only">{t('الاستهلاك', 'Usage')}</caption>
        <thead><tr><th scope="col">{t('المكوّن', 'Ingredient')}</th><th scope="col">{t('النظري', 'Theoretical')}</th><th scope="col">{t('الهالك', 'Waste')}</th><th scope="col">{t('عجز الجرد', 'Count loss')}</th><th scope="col">{t('الفعلي', 'Actual')}</th><th scope="col">{t('الفرق', 'Gap')}</th><th scope="col">{t('تكلفة الفاقد', 'Loss cost')}</th><th scope="col">{t('المشتريات', 'Purchased')}</th><th scope="col">{t('الرصيد الآن', 'In stock')}</th></tr></thead>
        <tbody>{d.rows.map((r) => <tr key={r.ingredientId}><th scope="row">{r.name} <span className="muted small">({unit(r.unit)})</span></th><td className="mono">{r.theoretical}</td><td className="mono">{r.waste}</td><td className="mono">{r.countLoss}</td><td className="mono"><b>{r.actual}</b></td>
          <td className="mono" style={{ color: flag(r) ? 'var(--color-danger, #b91c1c)' : undefined }}>{r.variance > 0 ? '+' : ''}{r.variance}{r.variancePct !== null ? ` (${r.variancePct}%)` : ''}{flag(r) && <> <Icon name="alert" size={15} label={t('فرق كبير', 'Large difference')} /></>}</td><td className="mono">{app.money(r.lossCost)}</td><td className="mono">{r.purchased}</td><td className="mono">{r.stock}</td></tr>)}</tbody></table></div>
        {!d.rows.length && <p className="muted">{t('لا حركة مخزون في هذه الفترة.', 'No stock movement in this period.')}</p>}</section>
    </>
  );
}
