'use client';
import { api } from '@/lib/api';
import { fmtMoney } from '@/lib/i18n';
import { ErrorBox, Loading, useApp, useAsync } from '@/components/app/AppShell';

interface Row { itemId: string; name: string; price: number; cost: number | null; margin: number | null; marginBp: number | null; complete: boolean }

/** What each dish costs to make at today's average ingredient prices, and what is left of the price. Dishes that cannot be costed are listed apart instead of being shown as free. */
export default function FoodCost() {
  const app = useApp(); const { locale, currency } = app; const t = (a: string, e: string) => (locale === 'ar' ? a : e);
  const res = useAsync(() => api<Row[]>('/tenant/restaurant/food-cost').then((r) => r.data), []);
  if (res.error) return <ErrorBox error={res.error} retry={res.reload} />; if (!res.data) return <Loading />;
  const ok = res.data.filter((r) => r.complete).sort((a, b) => Number(a.marginBp) - Number(b.marginBp)); const missing = res.data.filter((r) => !r.complete);
  const m = (n: number) => fmtMoney(n, currency, locale); const tone = (bp: number | null) => (bp === null ? '' : bp < 3000 ? 'danger' : bp < 5000 ? 'warn' : 'ok');
  return (
    <div className="stack">
      <div className="row between"><h1 style={{ fontSize: '1.6rem', margin: 0 }}>{t('تكلفة الأصناف', 'Food cost')}</h1><button className="btn sm" onClick={res.reload}>{t('تحديث', 'Refresh')}</button></div>
      <p className="muted small" style={{ margin: 0 }}>{t('محسوبة بمتوسط تكلفة المكونات الحالي. الأقل هامشًا في الأعلى.', 'Calculated at the current average ingredient cost. Lowest margin first.')}</p>
      {!ok.length ? <p className="alert warn" role="status">{t('لا توجد أصناف لها وصفة وتكلفة مكونات بعد.', 'No dish has a recipe with ingredient costs yet.')}</p> : (
        <div style={{ overflowX: 'auto' }}><table className="table"><thead><tr><th>{t('الصنف', 'Dish')}</th><th>{t('السعر', 'Price')}</th><th>{t('التكلفة', 'Cost')}</th><th>{t('الهامش', 'Margin')}</th><th>%</th></tr></thead>
          <tbody>{ok.map((r) => <tr key={r.itemId}><td>{r.name}</td><td className="mono">{m(r.price)}</td><td className="mono">{m(Number(r.cost))}</td><td className="mono">{m(Number(r.margin))}</td><td><span className={`badge ${tone(r.marginBp)}`}>{(Number(r.marginBp) / 100).toFixed(1)}%</span></td></tr>)}</tbody></table></div>)}
      {!!missing.length && <section className="card stack"><b>{t('أصناف لا يمكن حساب تكلفتها', 'Dishes that cannot be costed')}</b><p className="small muted" style={{ margin: 0 }}>{t('لا توجد وصفة، أو أحد المكونات بلا تكلفة بعد (سجّل فاتورة مشتريات).', 'No recipe, or an ingredient has no cost yet (record a purchase).')}</p>
        <ul className="stack" style={{ margin: 0 }}>{missing.map((r) => <li key={r.itemId}>{r.name}</li>)}</ul></section>}
    </div>
  );
}
