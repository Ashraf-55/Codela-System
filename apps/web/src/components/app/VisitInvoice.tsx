'use client';
import { Icon } from '@/components/site2/Icon';
import { useEffect } from 'react';
import { api } from '@/lib/api';
import { enumLabel } from '@/lib/i18n';
import { useApp, useAsync, type Rec } from './AppShell';

/** Salon: the visit's invoice, built from the booking itself — services and their snapshot prices, what the package / membership / coupon / points took off,
 *  what was paid and refunded, and what is still owed. Printable (only this card prints). */
export function VisitInvoice({ visit }: { visit: Rec }) {
  const app = useApp(); const t = (ar: string, en: string) => (app.locale === 'ar' ? ar : en); const m = app.money; const d = visit.data;
  const res = useAsync(async () => {
    const get = (e: string, perm: string) => (app.can(perm) ? api<Rec[]>(`/tenant/p/${e}?appointmentId=${visit.id}&pageSize=50&sort=createdAt&dir=asc`).then((r) => r.data).catch(() => [] as Rec[]) : Promise.resolve([] as Rec[]));
    const [pays, refunds, points] = await Promise.all([get('payment', 'payments.read'), get('refund', 'refunds.read'), get('loyaltyEntry', 'loyaltyLedger.read')]);
    return { pays, refunds, earned: points.filter((p) => p.data.type === 'earn').reduce((a, p) => a + Number(p.data.points ?? 0), 0) };
  }, [visit.id, visit.updatedAt]);
  useEffect(() => { app.ensureRefs(['customer', 'staff', 'branch']); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const items = (d.items as { name?: string; durationMin?: number; price?: number }[] | undefined) ?? [];
  const gross = Number(d.grossPrice ?? d.price ?? 0), member = Number(d.memberDiscount ?? 0), other = Math.max(0, Number(d.discount ?? 0) - member), net = Number(d.price ?? 0);
  const paid = Number(d.paidAmount ?? 0), refunded = Number(d.refundedAmount ?? 0); const closedFee = ['cancelled', 'no_show'].includes(String(d.status));
  const due = (closedFee ? Number(d.cancelFee ?? 0) : net) - paid; const payDef = app.entity('payment');
  return (
    <section className="card stack print-area" aria-labelledby="vi-h" data-testid="visit-invoice">
      <div className="row between"><div><h2 id="vi-h" style={{ margin: 0 }}>{app.me.tenant.name}</h2><span className="muted small">{t('فاتورة زيارة', 'Visit invoice')} <b className="mono">{visit.code}</b> · <span className="mono">{d.date} {d.startTime}</span></span></div>
        <button className="btn no-print" onClick={() => window.print()}><Icon name="printer" size={16} /> {t('طباعة', 'Print')}</button></div>
      <div className="grid g3 small">
        <div><span className="muted">{t('العميل', 'Customer')}</span><div><b>{app.refTitle('customer', d.customerId)}</b></div></div>
        <div><span className="muted">{t('مقدم الخدمة', 'With')}</span><div>{app.refTitle('staff', d.staffId)}</div></div>
        <div><span className="muted">{t('الحالة', 'Status')}</span><div>{enumLabel(String(d.status), app.locale, app.entity('appointment')?.fields.status)}</div></div>
      </div>
      <div className="table-wrap"><table><caption className="sr-only">{t('الخدمات', 'Services')}</caption><thead><tr><th scope="col">{t('الخدمة', 'Service')}</th><th scope="col">{t('المدة', 'Duration')}</th><th scope="col">{t('السعر', 'Price')}</th></tr></thead>
        <tbody>{(items.length ? items : [{ name: app.refTitle('service', d.serviceId), durationMin: d.durationMin, price: gross }]).map((it, i) => <tr key={i}><td>{it.name}</td><td>{it.durationMin ? `${it.durationMin} ${t('دقيقة', 'min')}` : '—'}</td><td className="mono">{m(Number(it.price ?? 0))}</td></tr>)}</tbody></table></div>
      <dl className="dl" style={{ maxWidth: 420, marginInlineStart: 'auto' }}>
        <dt>{t('الإجمالي قبل الخصم', 'Subtotal')}</dt><dd className="mono">{m(gross)}</dd>
        {member > 0 && <><dt>{t('خصم العضوية', 'Membership discount')}</dt><dd className="mono">− {m(member)}</dd></>}
        {other > 0 && <><dt>{d.customerPackageId ? t('الباقة / الكوبون / النقاط', 'Package / coupon / points') : d.couponCode ? `${t('كوبون', 'Coupon')} ${d.couponCode}${d.redeemPoints ? ` + ${t('نقاط', 'points')}` : ''}` : t('خصم النقاط', 'Points')}</dt><dd className="mono">− {m(other)}</dd></>}
        <dt><b>{closedFee ? t('رسوم الإلغاء', 'Cancellation fee') : t('المطلوب', 'Total')}</b></dt><dd className="mono"><b>{m(closedFee ? Number(d.cancelFee ?? 0) : net)}</b></dd>
        <dt>{t('المدفوع', 'Paid')}</dt><dd className="mono">{m(paid)}</dd>
        {refunded > 0 && <><dt>{t('المسترد', 'Refunded')}</dt><dd className="mono">{m(refunded)}</dd></>}
        <dt>{due > 0 ? t('المتبقي', 'Balance due') : t('الرصيد', 'Balance')}</dt><dd className="mono" style={{ color: due > 0 ? 'var(--color-danger, #b91c1c)' : undefined }}><b>{m(Math.max(0, due))}</b></dd>
      </dl>
      {!!res.data?.pays.length && <div className="small"><b>{t('الدفعات', 'Payments')}:</b> {res.data.pays.map((p) => `${p.code} · ${enumLabel(String(p.data.method), app.locale, payDef?.fields.method)} · ${m(Number(p.data.amount))}`).join(' — ')}</div>}
      {!!res.data?.earned && <p className="small" style={{ margin: 0 }}><Icon name="star" size={16} /> {t(`نقاط ولاء مكتسبة من هذه الزيارة: ${res.data.earned}`, `Loyalty points earned on this visit: ${res.data.earned}`)}</p>}
      <p className="small muted" style={{ margin: 0 }}>{t('شكرًا لزيارتكم.', 'Thank you for your visit.')}</p>
    </section>
  );
}
