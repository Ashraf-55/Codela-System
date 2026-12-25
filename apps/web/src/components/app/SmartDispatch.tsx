'use client';
import { Icon } from '@/components/site2/Icon';
import { useEffect, useState } from 'react';
import { ApiError, api } from '@/lib/api';
import { useApp } from '@/components/app/AppShell';
import { enumLabel } from '@/lib/i18n';

type Item = { shipmentId: string; code: string | null; areaId: string | null; priority: string; driverId: string; score: number; reason: string; others: { driverId: string; score: number }[] };
type Res = { items: Item[]; none: { shipmentId: string; code: string | null; why: string }[]; ms: number };
// Fleet smart dispatch (plan 8.3): one button suggests a driver per waiting shipment with a score and the reason; the dispatcher keeps, changes or unticks each row and approves.
export function SmartDispatch({ onDone }: { onDone: () => void }) {
  const app = useApp(); const ar = app.locale === 'ar'; const L = (a: string, e: string) => (ar ? a : e);
  const [res, setRes] = useState<Res | null>(null); const [pick, setPick] = useState<Record<string, string>>({}); const [off, setOff] = useState<Record<string, boolean>>({});
  const [busy, setBusy] = useState(false); const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  useEffect(() => { app.ensureRefs(['driver', 'area']); }, [app]);
  const run = async () => { setBusy(true); setMsg(null);
    try { const r = (await api<Res>('/tenant/fleet/dispatch/suggest')).data; setRes(r); setPick(Object.fromEntries(r.items.map((i) => [i.shipmentId, i.driverId]))); setOff({});
      if (!r.items.length && !r.none.length) setMsg({ ok: true, text: L('لا توجد شحنات تنتظر مندوبًا الآن', 'No shipment is waiting for a driver right now') });
    } catch (e) { setMsg({ ok: false, text: (e as ApiError).message }); } finally { setBusy(false); } };
  const chosen = res?.items.filter((i) => !off[i.shipmentId]) ?? [];
  const apply = async () => { setBusy(true);
    try { const r = (await api<{ assigned: number; failed: { shipmentId: string; error: string }[] }>('/tenant/fleet/dispatch/apply', { method: 'POST', body: { items: chosen.map((i) => ({ shipmentId: i.shipmentId, driverId: pick[i.shipmentId] })) } })).data;
      setMsg({ ok: !r.failed.length, text: `${L('تم التكليف', 'Assigned')} ${r.assigned}${r.failed.length ? ` · ${L('لم يتم التكليف', 'not assigned')} ${r.failed.length}: ${r.failed.map((f) => f.error).join('، ')}` : ''}` }); setRes(null); onDone();
    } catch (e) { setMsg({ ok: false, text: (e as ApiError).message }); } finally { setBusy(false); } };
  const driver = (id: string) => app.refTitle('driver', id);
  return (
    <section className="card stack dispatch" aria-label={L('التوزيع الذكي', 'Smart dispatch')}>
      <div className="row between"><div><b><Icon name="sparkles" size={16} /> {L('التوزيع الذكي', 'Smart dispatch')}</b><div className="muted small">{L('يقترح النظام أنسب مندوب لكل شحنة منتظرة، وأنت تعتمد أو تغيّر.', 'The system suggests the best driver for each waiting shipment; you approve or change it.')}</div></div>
        <button className="btn primary" disabled={busy} onClick={() => void run()}>{busy && !res ? L('جارٍ الحساب…', 'Working…') : L('وزّع تلقائيًا', 'Dispatch automatically')}</button></div>
      {msg && <div className={`alert ${msg.ok ? 'ok' : 'error'}`} role={msg.ok ? 'status' : 'alert'}>{msg.text}</div>}
      {res && res.items.length > 0 && <>
        <ul className="dispatch-list">{res.items.map((i) => {
          const opts = [i.driverId, ...i.others.map((o) => o.driverId)]; const all = app.refOptions('driver').filter((d) => !opts.includes(d.id)); const changed = pick[i.shipmentId] !== i.driverId;
          return <li key={i.shipmentId} className={`dispatch-row${off[i.shipmentId] ? ' off' : ''}`}>
            <label className="row" style={{ gap: 8 }}><input type="checkbox" checked={!off[i.shipmentId]} onChange={(e) => setOff({ ...off, [i.shipmentId]: !e.target.checked })} aria-label={i.code ?? ''} />
              <span className="mono"><b>{i.code}</b></span>{i.priority !== 'normal' && <span className={`badge ${i.priority === 'urgent' ? 'bad' : 'warn'}`}>{enumLabel(i.priority, app.locale, app.entity('shipment')?.fields.priority)}</span>}
              {i.areaId && <span className="muted small">{app.refTitle('area', i.areaId)}</span>}</label>
            <div className="dispatch-pick">
              <select value={pick[i.shipmentId]} onChange={(e) => setPick({ ...pick, [i.shipmentId]: e.target.value })} aria-label={L('المندوب', 'Driver')}>
                <option value={i.driverId}><Icon name="star" size={16} /> {driver(i.driverId)} · {i.score}</option>{i.others.map((o) => <option key={o.driverId} value={o.driverId}>{driver(o.driverId)} · {o.score}</option>)}
                {all.length > 0 && <optgroup label={L('باقي المناديب', 'Other drivers')}>{all.map((d) => <option key={d.id} value={d.id}>{d.title}</option>)}</optgroup>}</select>
              <span className="score" style={{ ['--s' as string]: `${i.score}%` }} title={L('درجة الملاءمة', 'Fit score')}><span>{i.score}</span></span></div>
            <div className="muted small">{changed ? L('اختيارك — سيُسجَّل السبب للمندوب الذي اخترته', 'Your choice — the reason is recorded for the driver you chose') : i.reason}</div>
          </li>; })}</ul>
        <div className="row between"><span className="muted small">{L(`حُسب في ${res.ms} مللي ثانية`, `Worked out in ${res.ms} ms`)}</span>
          <div className="row"><button className="btn" onClick={() => setRes(null)}>{L('إلغاء', 'Cancel')}</button><button className="btn primary" disabled={busy || !chosen.length} onClick={() => void apply()}>✓ {L(`اعتمد ${chosen.length}`, `Approve ${chosen.length}`)}</button></div></div>
      </>}
      {res && res.none.length > 0 && <div className="alert warn small">{res.none.map((n) => <div key={n.shipmentId}><b className="mono">{n.code}</b>: {n.why}</div>)}</div>}
    </section>
  );
}
