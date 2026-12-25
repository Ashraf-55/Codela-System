'use client';
import { Icon } from '@/components/site2/Icon';
import { useEffect, useState } from 'react';
import { ApiError, api } from '@/lib/api';
import { Loading, useApp, useAsync, type Rec } from '@/components/app/AppShell';
import { useI18n } from '@/components/Providers';

interface TLine { name: string; qty: number; extras?: string[]; modifiers?: string[]; size?: string; note?: string }
const NEXT: Record<string, string> = { new: 'preparing', preparing: 'ready', ready: 'bumped' };

/** Kitchen display: tickets for each prep station, oldest first, with the time left (red when late). Tap the big button to move a ticket along; the order follows by itself. Refreshes every 10 seconds. */
export default function Kitchen() {
  const app = useApp(); const { locale } = useI18n(); const t = (a: string, e: string) => (locale === 'ar' ? a : e);
  const [station, setStation] = useState(''); const [now, setNow] = useState(() => Date.now()); const [err, setErr] = useState(''); const [busy, setBusy] = useState('');
  const list = useAsync(async () => { const out: Rec[] = []; for (const st of ['new', 'preparing', 'ready']) out.push(...(await api<Rec[]>(`/tenant/p/kitchenTicket?status=${st}&pageSize=100`)).data); return out.sort((a, b) => String(a.data.dueAt).localeCompare(String(b.data.dueAt))); }, []);
  const stations = useAsync(() => api<Rec[]>('/tenant/p/station?pageSize=100&active=true').then((r) => r.data), []);
  const orders = useAsync(() => api<Rec[]>('/tenant/p/order?pageSize=100').then((r) => r.data), [list.data?.length]);
  useEffect(() => { const i = setInterval(() => { setNow(Date.now()); list.reload(); }, 10_000); return () => clearInterval(i); }, [list]);
  if (!list.data || !stations.data) return <Loading />;
  const canMove = app.can('kitchen.update'); const codeOf = (id: unknown) => String(orders.data?.find((o) => o.id === id)?.code ?? '');
  const shown = list.data.filter((x) => !station || x.data.stationId === station);
  async function move(tk: Rec, body: object) { setBusy(tk.id); setErr(''); try { await api(`/tenant/p/kitchenTicket/${tk.id}`, { method: 'PATCH', body }); list.reload(); } catch (e) { setErr(e instanceof ApiError ? e.message : (e as Error).message); } finally { setBusy(''); } }
  const label: Record<string, string> = { new: t('ابدأ التحضير', 'Start'), preparing: t('جاهز', 'Ready'), ready: t('تم الاستلام', 'Picked up') };
  return (
    <div className="stack">
      <div className="row between"><h1 style={{ fontSize: '1.6rem', margin: 0 }}>{t('شاشة المطبخ', 'Kitchen display')}</h1>
        <div className="row" role="tablist" aria-label={t('المحطات', 'Stations')}><button className={`btn sm ${!station ? 'primary' : ''}`} onClick={() => setStation('')}>{t('الكل', 'All')}</button>{stations.data.map((s) => <button key={s.id} className={`btn sm ${station === s.id ? 'primary' : ''}`} onClick={() => setStation(s.id)}>{String(s.data.name)}</button>)}</div></div>
      {err && <div className="alert error" role="alert">{err}</div>}
      {!shown.length && <p className="alert ok" role="status">{t('لا توجد تذاكر الآن.', 'No tickets right now.')}</p>}
      <div className="grid" style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(260px, 1fr))' }}>
        {shown.map((tk) => {
          const left = Math.round((Date.parse(String(tk.data.dueAt)) - now) / 60_000); const late = left < 0 && tk.data.status !== 'ready'; const status = String(tk.data.status);
          return (
            <section key={tk.id} className="card stack" style={{ borderInlineStart: `6px solid ${late ? '#b91c1c' : status === 'ready' ? '#0f766e' : status === 'preparing' ? '#7e22ce' : '#b45309'}` }} aria-label={codeOf(tk.data.orderId)}>
              <div className="row between"><b>{codeOf(tk.data.orderId)} · {app.refTitle('station', tk.data.stationId)}</b><span className={`badge ${late ? 'danger' : ''}`}>{late ? t(`متأخر ${-left} د`, `${-left} min late`) : t(`${left} د`, `${left} min`)}</span></div>
              {tk.data.priority === 'rush' && <span className="badge danger">{t('عاجل', 'Rush')}</span>}
              <ul className="stack" style={{ listStyle: 'none', padding: 0, margin: 0 }}>{((tk.data.lines as TLine[]) ?? []).map((l, i) => <li key={i}><b>{l.qty}×</b> {l.name}{l.size ? ` (${l.size})` : ''}{[...(l.extras ?? []), ...(l.modifiers ?? [])].length ? <span className="muted small"> — {[...(l.extras ?? []), ...(l.modifiers ?? [])].join('، ')}</span> : null}{l.note ? <div className="small" style={{ color: '#b45309' }}><Icon name="alert" size={16} /> {l.note}</div> : null}</li>)}</ul>
              {canMove && <div className="row"><button className="btn primary grow" disabled={busy === tk.id} onClick={() => move(tk, { status: NEXT[status] })}>{label[status]}</button>
                {status !== 'ready' && <button className="btn sm" disabled={busy === tk.id} onClick={() => move(tk, { priority: tk.data.priority === 'rush' ? 'normal' : 'rush' })}>{tk.data.priority === 'rush' ? t('إلغاء العاجل', 'Not rush') : t('عاجل', 'Rush')}</button>}</div>}
            </section>);
        })}
      </div>
    </div>
  );
}
