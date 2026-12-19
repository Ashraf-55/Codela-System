'use client';
import { intlTag } from '@codela/shared/src/locales';
import { useCallback, useEffect, useState } from 'react';
import { ApiError, api } from '@/lib/api';
import { enumLabel, fmtMoney, type Locale } from '@/lib/i18n';
import { PayPanel } from '@/components/PayPanel';
import { Steps, orderSteps } from '@/components/Steps';

interface Tracked { code: string; status: string; paymentStatus: string; paymentMethod: { name: string; type: string } | null; trackingNumber: string | null; carrier: string | null; placedAt: string; reservedUntil: string | null;
  subtotal: number; discount: number; shippingFee: number; tax: number; total: number; items: { name: string; qty: number; lineTotal: number }[] }
/** The browser remembers the last order placed here (code + phone) so the shopper lands on it right after checkout; nothing is stored on the server. */
export const orderKey = (site?: string) => `codela-order:${site ?? 'host'}`;

/**
 * Store order page (plan 6.2 / 14.1): one place to follow an order — clear steps, what was bought, the totals,
 * and when it waits for a manual payment the "pay, send the receipt, follow" steps right here (not on the home page).
 */
export function StoreOrder({ locale, currency, site, home }: { locale: Locale; currency: string; site?: string; home: string }) {
  const t = (ar: string, en: string) => (locale === 'ar' ? ar : en); const money = (n: number) => fmtMoney(n, currency, locale);
  const [who, setWho] = useState<{ code: string; phone: string } | null>(null); const [o, setO] = useState<Tracked | null>(null);
  const [err, setErr] = useState(''); const [busy, setBusy] = useState(false); const [fresh, setFresh] = useState(false);

  const load = useCallback(async (code: string, phone: string) => {
    setBusy(true); setErr('');
    try { const r = await api<Tracked>(`/public/actions/track?code=${encodeURIComponent(code)}&phone=${encodeURIComponent(phone)}`, { site }); setO(r.data); setWho({ code: r.data.code, phone }); try { sessionStorage.setItem(orderKey(site), JSON.stringify({ code: r.data.code, phone })); } catch { /* private mode */ } }
    catch (x) { setO(null); setErr((x as ApiError).message); } finally { setBusy(false); }
  }, [site]);
  useEffect(() => {
    const qs = new URLSearchParams(window.location.search); setFresh(qs.get('new') === '1');
    try { const saved = JSON.parse(sessionStorage.getItem(orderKey(site)) ?? 'null'); if (saved?.code && saved?.phone && (!qs.get('code') || qs.get('code') === saved.code)) { void load(saved.code, saved.phone); return; } } catch { /* ignore */ }
  }, [load, site]);

  function find(e: React.FormEvent<HTMLFormElement>) { e.preventDefault(); const f = new FormData(e.currentTarget); void load(String(f.get('code') ?? '').trim().toUpperCase(), String(f.get('phone') ?? '').trim()); }
  const manual = !!o?.paymentMethod && o.paymentMethod.type !== 'cod';
  const ended = o && ['cancelled', 'returned'].includes(o.status);
  const waitsForPay = o && !ended && o.paymentStatus === 'unpaid' && (o.status === 'awaiting_payment' || (manual && o.status === 'pending'));
  const fmtDate = (iso: string) => new Date(iso).toLocaleString(intlTag(locale, 'date'), { dateStyle: 'medium', timeStyle: 'short' });

  return (
    <div className="stack" style={{ maxWidth: 760, marginInline: 'auto', width: '100%' }}>
      <h1>{t('طلبي', 'My order')}</h1>
      {!o && (
        <form className="card stack" onSubmit={find}>
          <p className="muted">{t('اكتب رقم الطلب ورقم الهاتف الذي طلبت به.', 'Enter the order code and the phone you ordered with.')}</p>
          <div className="grid g2">
            <label className="field">{t('رقم الطلب', 'Order code')} *<input name="code" required className="ltr" placeholder="ORD-0001" autoComplete="off" /></label>
            <label className="field">{t('رقم الهاتف', 'Phone')} *<input name="phone" required type="tel" className="ltr" autoComplete="tel" /></label>
          </div>
          <div><button className="btn primary" disabled={busy}>{busy ? '…' : t('اعرض طلبي', 'Show my order')}</button></div>
        </form>
      )}
      {err && <div className="alert error" role="alert">{err}</div>}
      {busy && !o && <p className="muted" role="status">{t('جارٍ التحميل…', 'Loading…')}</p>}
      {o && <>
        {fresh && <div className="alert ok" role="status"><b>{t('تم استلام طلبك ✔', 'Order received ✔')}</b> {manual ? t('بقيت خطوة واحدة: حوّل المبلغ وأرسل الإيصال من الأسفل.', 'One step left: transfer the amount and send the receipt below.') : t('سنتواصل معك للتأكيد، والدفع عند الاستلام.', 'We will contact you to confirm; you pay on delivery.')}</div>}
        <div className="card stack">
          <div className="row between" style={{ flexWrap: 'wrap' }}><span>{t('رقم الطلب', 'Order')} <b className="mono">{o.code}</b></span><span className="muted small">{fmtDate(o.placedAt)}</span></div>
          {ended ? <div className="alert warn">{t('حالة الطلب', 'Order status')}: <b>{enumLabel(o.status, locale)}</b></div> : <Steps label={t('مراحل الطلب', 'Order stages')} steps={orderSteps(o.status, manual, locale === 'ar')} />}
          {(o.trackingNumber || o.carrier) && <p>{t('الشحن', 'Shipping')}: {o.carrier && <b>{o.carrier}</b>} {o.trackingNumber && <span className="mono">{o.trackingNumber}</span>}</p>}
        </div>
        {waitsForPay && who && (
          <div className="card stack">
            <h2 style={{ fontSize: '1.25rem' }}>{t('ادفع وأرسل الإيصال', 'Pay and send the receipt')}</h2>
            <ol className="small" style={{ margin: 0, paddingInlineStart: 20 }}><li>{t('حوّل المبلغ إلى الحساب الموضّح بالأسفل.', 'Transfer the amount to the account below.')}</li><li>{t('اكتب رقم العملية أو ارفع صورة الإيصال.', 'Enter the transfer reference or upload the receipt.')}</li><li>{t('نراجع الدفع ونبدأ تجهيز طلبك فورًا.', 'We check the payment and prepare your order right away.')}</li></ol>
            {o.reservedUntil && <p className="small muted">{t('المنتجات محجوزة لك حتى', 'Your items are held until')} <b>{fmtDate(o.reservedUntil)}</b>.</p>}
            <PayPanel productSlug="ecommerce" locale={locale} currency={currency} site={site} lookup={who} onSent={() => void load(who.code, who.phone)} />
          </div>
        )}
        <div className="card stack">
          <h2 style={{ fontSize: '1.25rem' }}>{t('المنتجات', 'Items')}</h2>
          {o.items.map((i, n) => <div key={n} className="row between"><span>{i.name} <span className="muted">× {i.qty}</span></span><b className="mono">{money(i.lineTotal)}</b></div>)}
          <div style={{ borderTop: '1px solid var(--border)' }} />
          <div className="row between"><span>{t('المجموع', 'Subtotal')}</span><span className="mono">{money(o.subtotal)}</span></div>
          {o.discount > 0 && <div className="row between"><span>{t('الخصم', 'Discount')}</span><span className="mono">−{money(o.discount)}</span></div>}
          <div className="row between"><span>{t('الشحن', 'Shipping')}</span><span className="mono">{money(o.shippingFee)}</span></div>
          {o.tax > 0 && <div className="row between"><span>{t('الضريبة', 'Tax')}</span><span className="mono">{money(o.tax)}</span></div>}
          <div className="row between" style={{ fontSize: '1.15rem' }}><b>{t('الإجمالي', 'Total')}</b><b className="mono">{money(o.total)}</b></div>
          {o.paymentMethod && <p className="small muted">{t('طريقة الدفع', 'Payment')}: {o.paymentMethod.name} · {enumLabel(o.paymentStatus, locale)}</p>}
        </div>
        <div className="row" style={{ flexWrap: 'wrap' }}><a className="btn" href={home}>{t('← متابعة التسوق', '← Keep shopping')}</a><button className="btn" onClick={() => { setO(null); setWho(null); setFresh(false); try { sessionStorage.removeItem(orderKey(site)); } catch { /* ignore */ } }}>{t('طلب آخر', 'Another order')}</button></div>
      </>}
    </div>
  );
}
