'use client';
import { Icon } from '@/components/site2/Icon';
import Link from 'next/link';
import { api } from '@/lib/api';
import { useApp, useAsync } from './AppShell';

interface Row { id: string; code: string | null; name: string; phone: string | null; email: string | null; optedOut: boolean; visits: number; spend: number; lastVisit: string | null }
interface Aud { count: number; reachable: number; withEmail: number; withPhone: number; rows: Row[] }
const wa = (phone: string, text: string) => `https://wa.me/${phone.replace(/\D/g, '').replace(/^0/, '20')}?text=${encodeURIComponent(text)}`;

/** Salon: who a segment reaches right now (on the segment, and on a campaign before it is sent), with a WhatsApp link per customer for sending by hand. */
export function SegmentAudience({ segmentId, message, compact }: { segmentId: string; message?: string; compact?: boolean }) {
  const app = useApp(); const t = (ar: string, en: string) => (app.locale === 'ar' ? ar : en);
  const res = useAsync(() => api<Aud>(`/tenant/booking/segments/${segmentId}/customers`).then((r) => r.data), [segmentId]);
  if (res.error) return <div className="alert error" role="alert">{res.error.message}</div>; if (!res.data) return null;
  const d = res.data;
  return (
    <section className="card stack" aria-labelledby="aud-h" data-testid="segment-audience">
      <h3 id="aud-h" style={{ margin: 0 }}><Icon name="users" size={16} /> {t('العملاء في هذه الشريحة', 'Customers in this segment')}</h3>
      <div className="grid g4">
        <div className="card kpi"><span className="muted small">{t('العدد', 'Customers')}</span><b data-testid="aud-count">{d.count}</b></div>
        <div className="card kpi"><span className="muted small">{t('يقبلون العروض', 'Accept offers')}</span><b>{d.reachable}</b></div>
        <div className="card kpi"><span className="muted small">{t('لهم هاتف', 'With phone')}</span><b>{d.withPhone}</b></div>
        <div className="card kpi"><span className="muted small">{t('لهم بريد', 'With e-mail')}</span><b>{d.withEmail}</b></div>
      </div>
      {!compact && (!d.rows.length ? <p className="muted">{t('لا يوجد عملاء ينطبق عليهم هذا الشرط حاليًا.', 'No customers match right now.')}</p> : <div className="table-wrap"><table><caption className="sr-only">{t('العملاء', 'Customers')}</caption>
        <thead><tr><th scope="col">{t('العميل', 'Customer')}</th><th scope="col">{t('الزيارات', 'Visits')}</th><th scope="col">{t('الإنفاق', 'Spend')}</th><th scope="col">{t('آخر زيارة', 'Last visit')}</th><th scope="col">{t('تواصل', 'Contact')}</th></tr></thead>
        <tbody>{d.rows.map((r) => <tr key={r.id}><th scope="row" style={{ fontWeight: 600 }}><Link href={`/app/e/customer/${r.id}`}>{r.name}</Link></th><td>{r.visits}</td><td className="mono">{app.money(r.spend)}</td><td className="mono">{r.lastVisit ?? '—'}</td>
          <td>{r.optedOut ? <span className="badge">{t('لا يقبل العروض', 'Opted out')}</span> : r.phone ? <a className="btn sm" href={wa(r.phone, message ? `${r.name}، ${message}` : '')} target="_blank" rel="noreferrer"><Icon name="chat" size={16} /> {t('واتساب', 'WhatsApp')}</a> : '—'}</td></tr>)}</tbody></table></div>)}
      {d.count > d.rows.length && <p className="small muted" style={{ margin: 0 }}>{t(`تظهر أول ${d.rows.length} فقط (الأعلى إنفاقًا).`, `Showing the first ${d.rows.length} (top spenders).`)}</p>}
    </section>
  );
}
