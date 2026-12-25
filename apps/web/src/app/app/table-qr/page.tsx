'use client';
import { Icon } from '@/components/site2/Icon';
import { useEffect, useState } from 'react';
import QRCode from 'qrcode';
import { ApiError, api } from '@/lib/api';
import { ErrorBox, Loading, useApp } from '@/components/app/AppShell';

interface Code { id: string; number: string; zone: string; token: string }

/** One printable QR code per table: guests scan it, see the menu and order to their table; a waiter confirms the order before it reaches the kitchen. */
export default function TableQr() {
  const app = useApp(); const t = (ar: string, en: string) => (app.locale === 'ar' ? ar : en);
  const [codes, setCodes] = useState<(Code & { svg: string; url: string })[] | null>(null); const [err, setErr] = useState<ApiError | null>(null);
  useEffect(() => { let live = true; const site = `${window.location.origin}/sites/${app.me.tenant.slug}/table`;
    api<Code[]>('/tenant/restaurant/tables/qr', { method: 'POST', body: {} }).then(async (r) => { const out = await Promise.all(r.data.map(async (c) => { const url = `${site}?t=${c.token}`; return { ...c, url, svg: await QRCode.toString(url, { type: 'svg', margin: 1, errorCorrectionLevel: 'M' }) }; })); if (live) setCodes(out); })
      .catch((e) => live && setErr(e as ApiError)); return () => { live = false; }; }, [app.me.tenant.slug]);
  if (!app.can('tables.update')) return <div className="alert warn" role="alert">{t('لا تملك صلاحية إدارة الطاولات.', 'You cannot manage tables.')}</div>;
  if (err) return <ErrorBox error={err} retry={() => window.location.reload()} />; if (!codes) return <Loading />;
  return (
    <>
      <div className="row between no-print"><h1 style={{ fontSize: '1.6rem', margin: 0 }}>{t('رموز QR للطاولات', 'Table QR codes')}</h1><button className="btn primary" onClick={() => window.print()}><Icon name="printer" size={16} /> {t('طباعة', 'Print')}</button></div>
      <p className="muted small no-print" style={{ margin: 0 }}>{t('ضع كل رمز على طاولته. يمسحه الضيف فيرى المنيو ويطلب لطاولته مباشرة، ويؤكد النادل الطلب من نقطة البيع قبل أن يصل للمطبخ.', 'Put each code on its table. Guests scan it, see the menu and order to their table; a waiter confirms the order from the POS before it reaches the kitchen.')}</p>
      <div className="print-area grid" data-testid="qr-grid" style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(180px, 1fr))', gap: 12 }}>
        {codes.map((c) => <figure key={c.id} className="card stack" style={{ alignItems: 'center', margin: 0, breakInside: 'avoid', textAlign: 'center' }}>
          <b>{app.me.tenant.name}</b><div style={{ width: 150, height: 150 }} dangerouslySetInnerHTML={{ __html: c.svg }} />
          <figcaption><b style={{ fontSize: '1.3rem' }}>{t('طاولة', 'Table')} {c.number}</b>{c.zone ? <div className="small muted">{c.zone}</div> : null}<div className="small muted">{t('امسح لتطلب', 'Scan to order')}</div></figcaption>
          <a className="btn sm no-print" href={c.url} target="_blank" rel="noreferrer">{t('افتح الرابط', 'Open link')}</a></figure>)}
      </div>
      {!codes.length && <p className="muted">{t('لا توجد طاولات بعد.', 'No tables yet.')}</p>}
    </>
  );
}
