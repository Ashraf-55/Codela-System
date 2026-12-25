'use client';
import { Icon } from '@/components/site2/Icon';
import Link from 'next/link';
import { useState } from 'react';
import { api, type ApiError } from '@/lib/api';
import { ErrorBox, Loading, useApp, useAsync } from '@/components/app/AppShell';

interface Stock { branches: { id: string; name: string }[]; products: { id: string; name: string; unit: string | null; lowStockAt: number; total: number; byBranch: Record<string, number> }[] }

/** Salon: stock of every product in every branch (from the stock ledger only), low stock in red, and moving stock between branches in one step. */
export default function SalonStock() {
  const app = useApp(); const t = (ar: string, en: string) => (app.locale === 'ar' ? ar : en);
  const res = useAsync(() => api<Stock>('/tenant/booking/stock').then((r) => r.data), []);
  const [f, setF] = useState({ productId: '', from: '', to: '', qty: '1' }); const [busy, setBusy] = useState(false); const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  if (!app.can('inventory.read')) return <div className="alert warn" role="alert">{t('لا تملك صلاحية عرض المخزون.', 'You cannot view stock.')}</div>;
  if (res.error) return <ErrorBox error={res.error} retry={res.reload} />; if (!res.data) return <Loading />;
  const d = res.data; const cols = [{ id: 'main', name: t('المخزن الرئيسي', 'Main store') }, ...d.branches];
  const showMain = d.products.some((p) => (p.byBranch.main ?? 0) !== 0) || !d.branches.length; const shown = showMain ? cols : d.branches;
  const opt = (v: string) => (v === 'main' ? undefined : v);
  async function move(e: React.FormEvent) {
    e.preventDefault(); setBusy(true); setMsg(null);
    try { await api('/tenant/booking/stock/transfer', { method: 'POST', body: { productId: f.productId, fromBranchId: opt(f.from), toBranchId: opt(f.to), qty: Number(f.qty) } });
      setMsg({ ok: true, text: t('تم نقل الكمية.', 'Stock moved.') }); setF({ ...f, qty: '1' }); res.reload(); }
    catch (x) { setMsg({ ok: false, text: (x as ApiError).message }); } finally { setBusy(false); }
  }
  const low = d.products.filter((p) => p.lowStockAt > 0 && p.total <= p.lowStockAt);
  return (
    <>
      <div className="row between"><h1 style={{ fontSize: '1.6rem', margin: 0 }}>{t('المخزون حسب الفرع', 'Stock by branch')}</h1>
        <div className="row">{app.can('purchases.read') && <Link className="btn sm" href="/app/e/purchaseOrder">{t('أوامر الشراء', 'Purchase orders')}</Link>}{app.can('purchases.create') && <Link className="btn sm primary" href="/app/e/purchaseOrder/new">{t('أمر شراء', 'Purchase order')}</Link>}</div></div>
      {low.length > 0 && <div className="alert warn" role="status"><Icon name="alert" size={16} /> {t('أصناف وصلت لحد الطلب: ', 'At reorder level: ')}{low.map((p) => p.name).join('، ')}</div>}
      <section className="card stack"><div className="table-wrap"><table data-testid="stock-table"><caption className="sr-only">{t('المخزون', 'Stock')}</caption>
        <thead><tr><th scope="col">{t('الصنف', 'Product')}</th>{shown.map((c) => <th key={c.id} scope="col">{c.name}</th>)}<th scope="col">{t('الإجمالي', 'Total')}</th></tr></thead>
        <tbody>{d.products.map((p) => { const isLow = p.lowStockAt > 0 && p.total <= p.lowStockAt; return <tr key={p.id}><th scope="row" style={{ fontWeight: 600 }}><Link href={`/app/e/product/${p.id}`}>{p.name}</Link>{p.unit ? <span className="muted small"> ({p.unit})</span> : null}</th>
          {shown.map((c) => <td key={c.id} className="mono">{p.byBranch[c.id] ?? 0}</td>)}<td className="mono" style={{ color: isLow ? 'var(--color-danger, #b91c1c)' : undefined }}><b>{p.total}</b></td></tr>; })}</tbody></table></div>
        {!d.products.length && <p className="muted">{t('لا توجد أصناف بعد.', 'No products yet.')}</p>}</section>
      {app.can('inventory.create') && d.products.length > 0 && cols.length > 1 && <form className="card stack" onSubmit={move} aria-labelledby="tr-h"><h2 id="tr-h" style={{ margin: 0, fontSize: '1.1rem' }}>{t('نقل بين الفروع', 'Move between branches')}</h2>
        {msg && <div className={`alert ${msg.ok ? 'ok' : 'error'}`} role="status">{msg.text}</div>}
        <div className="grid g4">
          <label className="stack small">{t('الصنف', 'Product')}<select required value={f.productId} onChange={(e) => setF({ ...f, productId: e.target.value })}><option value="">{t('اختر…', 'Select…')}</option>{d.products.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select></label>
          <label className="stack small">{t('من', 'From')}<select required value={f.from} onChange={(e) => setF({ ...f, from: e.target.value })}><option value="">{t('اختر…', 'Select…')}</option>{cols.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></label>
          <label className="stack small">{t('إلى', 'To')}<select required value={f.to} onChange={(e) => setF({ ...f, to: e.target.value })}><option value="">{t('اختر…', 'Select…')}</option>{cols.filter((c) => c.id !== f.from).map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></label>
          <label className="stack small">{t('الكمية', 'Quantity')}<input type="number" min={1} required value={f.qty} onChange={(e) => setF({ ...f, qty: e.target.value })} /></label>
        </div><div><button className="btn primary" disabled={busy}>{t('نقل', 'Move')}</button></div></form>}
    </>
  );
}
