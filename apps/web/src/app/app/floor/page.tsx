'use client';
import { Icon } from '@/components/site2/Icon';
import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import { ApiError, api } from '@/lib/api';
import { enumLabel } from '@/lib/i18n';
import { ErrorBox, Loading, useApp, useAsync, type Rec } from '@/components/app/AppShell';

interface FTable { id: string; number: string; seats: number; zone: string; status: string; posX: number | null; posY: number | null; shape: string; mergedIntoId: string | null; orders: { id: string; code: string; status: string; total: number; placedAt: string; channel: string }[] }
interface Floor { tables: FTable[]; waiting: Rec[]; reservations: Rec[]; today: string }
const COLOR: Record<string, string> = { free: '#16a34a', occupied: '#dc2626', reserved: '#d97706', out_of_service: '#64748b' };
const mins = (iso: string) => Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 60_000));

/** The dining room at a glance: every table where it really is, what is on it, joined tables, guests waiting and today's reservations. Drag tables to draw the room once. */
export default function FloorPage() {
  const app = useApp(); const { locale } = app; const t = (ar: string, en: string) => (locale === 'ar' ? ar : en);
  const res = useAsync(() => api<Floor>('/tenant/restaurant/floor').then((r) => r.data), []);
  const [zone, setZone] = useState(''); const [edit, setEdit] = useState(false); const [sel, setSel] = useState(''); const [join, setJoin] = useState<string[]>([]);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null); const [drag, setDrag] = useState<{ id: string; x: number; y: number } | null>(null); const box = useRef<HTMLDivElement>(null);
  const [wl, setWl] = useState({ name: '', phone: '', partySize: '2', quotedMin: '15' }); const [seatAt, setSeatAt] = useState<Record<string, string>>({});
  useEffect(() => { const i = setInterval(() => { if (!edit && !drag) res.reload(); }, 20000); return () => clearInterval(i); }, [edit, drag]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!app.can('tables.read')) return <div className="alert warn" role="alert">{t('لا تملك صلاحية عرض الصالة.', 'You cannot view the dining room.')}</div>;
  if (res.error) return <ErrorBox error={res.error} retry={res.reload} />; if (!res.data) return <Loading />;
  const f = res.data; const zones = [...new Set(f.tables.map((x) => x.zone).filter(Boolean))]; const shown = f.tables.filter((x) => !zone || x.zone === zone);
  const canEdit = app.can('tables.update'); const st = (s: string) => enumLabel(s, locale, app.entity('restaurantTable')?.fields.status);
  // tables never placed are laid out in a grid until someone drags them
  const spot = (x: FTable, i: number) => (x.posX !== null && x.posY !== null ? { x: x.posX, y: x.posY } : { x: 8 + (i % 6) * 16, y: 10 + Math.floor(i / 6) * 22 });
  async function run(fn: () => Promise<unknown>, ok: string) { setMsg(null); try { await fn(); setMsg({ ok: true, text: ok }); res.reload(); } catch (e) { setMsg({ ok: false, text: (e as ApiError).message }); res.reload(); } }
  const where = (e: React.PointerEvent) => { const r = box.current!.getBoundingClientRect(); return { x: Math.max(0, Math.min(94, Math.round(((e.clientX - r.left) / r.width) * 100))), y: Math.max(0, Math.min(90, Math.round(((e.clientY - r.top) / r.height) * 100))) }; };
  const cur = f.tables.find((x) => x.id === sel); const kids = cur ? f.tables.filter((x) => x.mergedIntoId === cur.id) : [];
  const free = f.tables.filter((x) => x.status === 'free' && !x.mergedIntoId);
  const counts = Object.fromEntries(['free', 'occupied', 'reserved'].map((s) => [s, f.tables.filter((x) => x.status === s).length]));
  return (
    <>
      <div className="row between"><h1 style={{ fontSize: '1.6rem', margin: 0 }}>{t('الصالة', 'Dining room')}</h1>
        <div className="row">{app.entity('order')?.canCreate && <Link className="btn sm primary" href="/app/pos">{t('نقطة البيع', 'Point of sale')}</Link>}{canEdit && <button className={`btn sm${edit ? ' primary' : ''}`} aria-pressed={edit} onClick={() => setEdit(!edit)} data-testid="floor-edit">{edit ? t('✓ إنهاء ترتيب الصالة', '✓ Done arranging') : t('ترتيب الصالة', 'Arrange tables')}</button>}</div></div>
      <section className="grid g4" aria-label={t('ملخص', 'Summary')}>
        {(['free', 'occupied', 'reserved'] as const).map((s) => <div key={s} className="card kpi" style={{ borderTop: `4px solid ${COLOR[s]}` }}><span className="small muted">{st(s)}</span><b style={{ fontSize: '1.6rem' }}>{counts[s]}</b></div>)}
        <div className="card kpi" style={{ borderTop: '4px solid #7c3aed' }}><span className="small muted">{t('ينتظرون طاولة', 'Waiting')}</span><b style={{ fontSize: '1.6rem' }} data-testid="waiting-count">{f.waiting.length}</b></div></section>
      {msg && <div className={`alert ${msg.ok ? 'ok' : 'error'}`} role={msg.ok ? 'status' : 'alert'}>{msg.text}</div>}
      {zones.length > 1 && <div className="row" role="group" aria-label={t('المنطقة', 'Zone')}><button className={`btn sm${!zone ? ' primary' : ''}`} onClick={() => setZone('')}>{t('كل الصالة', 'Whole room')}</button>{zones.map((z) => <button key={z} className={`btn sm${zone === z ? ' primary' : ''}`} aria-pressed={zone === z} onClick={() => setZone(z)}>{z}</button>)}</div>}
      {edit && <p className="small muted" style={{ margin: 0 }}>{t('اسحب كل طاولة إلى مكانها الحقيقي في الصالة؛ يُحفظ المكان فور الإفلات.', 'Drag each table to where it really stands; its place is saved when you let go.')}</p>}
      <div className="grid" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(min(320px, 100%), 1fr))', alignItems: 'start' }}>
        <section className="card" style={{ gridColumn: 'span 2', padding: 8 }} aria-label={t('مخطط الصالة', 'Floor plan')}>
          <div ref={box} data-testid="floor-map" style={{ position: 'relative', width: '100%', aspectRatio: '16 / 10', minHeight: 260, borderRadius: 12, background: 'repeating-linear-gradient(0deg, transparent 0 23px, rgba(100,116,139,.08) 23px 24px), repeating-linear-gradient(90deg, transparent 0 23px, rgba(100,116,139,.08) 23px 24px)', touchAction: edit ? 'none' : 'auto' }}
            onPointerMove={(e) => { if (drag) setDrag({ ...drag, ...where(e) }); }}
            onPointerUp={() => { if (!drag) return; const d = drag; setDrag(null); void run(() => api(`/tenant/p/restaurantTable/${d.id}`, { method: 'PATCH', body: { posX: d.x, posY: d.y } }), t('حُفظ مكان الطاولة', 'Table place saved')); }}>
            {shown.map((x, i) => { const p = drag?.id === x.id ? drag : spot(x, i); const held = x.orders.some((o) => o.status === 'held'); const main = x.mergedIntoId ? f.tables.find((m) => m.id === x.mergedIntoId) : undefined;
              const w = x.shape === 'long' ? 'clamp(64px, 14%, 120px)' : 'clamp(48px, 9%, 80px)';
              return <button key={x.id} type="button" data-testid={`table-${x.number}`} aria-label={`${t('طاولة', 'Table')} ${x.number} — ${st(x.status)}`} aria-pressed={sel === x.id}
                onPointerDown={(e) => { if (!edit) return; e.preventDefault(); (e.target as HTMLElement).releasePointerCapture?.(e.pointerId); setDrag({ id: x.id, ...spot(x, i) }); }}
                onClick={() => { if (!edit) { setSel(x.id); setJoin([]); } }}
                style={{ position: 'absolute', left: `${p.x}%`, top: `${p.y}%`, width: w, aspectRatio: x.shape === 'long' ? '2 / 1' : '1', borderRadius: x.shape === 'round' ? '50%' : 12, border: `3px solid ${COLOR[x.status] ?? '#64748b'}`, background: sel === x.id ? 'var(--color-primary, #7c3aed)' : 'var(--color-surface, #fff)', color: sel === x.id ? '#fff' : 'inherit',
                  boxShadow: held ? '0 0 0 4px rgba(124,58,237,.35)' : '0 2px 6px rgba(0,0,0,.12)', cursor: edit ? 'grab' : 'pointer', display: 'grid', placeItems: 'center', padding: 2, fontSize: 12, lineHeight: 1.1, userSelect: 'none', transition: drag?.id === x.id ? 'none' : 'left .2s, top .2s' }}>
                <span><b style={{ fontSize: 14 }}>{x.number}</b><br /><span className="muted" style={{ color: 'inherit', opacity: 0.8 }}><Icon name="user" size={16} />{x.seats}</span>{x.orders.length > 0 && <><br /><span>{mins(x.orders[0].placedAt)}′</span></>}{main && <><br /><Icon name="link" size={16} />{main.number}</>}{held && <><br /><Icon name="qr" size={16} /></>}</span></button>; })}
            {!shown.length && <p className="muted" style={{ padding: 16 }}>{t('لا توجد طاولات بعد. أضفها من «الطاولات».', 'No tables yet. Add them under Tables.')}</p>}
          </div>
          <div className="row small" style={{ marginTop: 6, flexWrap: 'wrap' }}>{Object.entries(COLOR).map(([s, c]) => <span key={s} className="row" style={{ gap: 4 }}><i style={{ width: 10, height: 10, background: c, display: 'inline-block', borderRadius: 2 }} />{st(s)}</span>)}<span><Icon name="qr" size={16} /> {t('طلب QR ينتظر التأكيد', 'QR order to confirm')}</span><span><Icon name="link" size={16} /> {t('مضمومة لطاولة', 'Joined')}</span></div>
        </section>

        <aside className="stack">
          {cur && <section className="card stack" aria-label={`${t('طاولة', 'Table')} ${cur.number}`} data-testid="table-panel">
            <div className="row between"><h2 style={{ margin: 0, fontSize: '1.2rem' }}>{t('طاولة', 'Table')} {cur.number}</h2><span className="badge" style={{ background: COLOR[cur.status], color: '#fff' }}>{st(cur.status)}</span></div>
            <p className="small muted" style={{ margin: 0 }}>{cur.seats} {t('مقاعد', 'seats')}{cur.zone ? ` · ${cur.zone}` : ''}{kids.length ? ` · ${t('مضموم إليها', 'joined')}: ${kids.map((k) => k.number).join('، ')} (${cur.seats + kids.reduce((a, k) => a + k.seats, 0)} ${t('مقعدًا', 'seats')})` : ''}</p>
            {cur.orders.map((o) => <Link key={o.id} href={`/app/e/order/${o.id}`} className="row between card flat" style={{ padding: 8 }}><span><b className="mono">{o.code}</b> <span className="small muted">{enumLabel(o.status, locale, app.entity('order')?.fields.status)} · {mins(o.placedAt)} {t('دقيقة', 'min')}</span></span><b className="mono">{app.money(o.total)}</b></Link>)}
            {!cur.orders.length && <p className="muted small" style={{ margin: 0 }}>{t('لا طلبات مفتوحة على هذه الطاولة.', 'No open orders on this table.')}</p>}
            <div className="row" style={{ flexWrap: 'wrap' }}>
              {app.entity('order')?.canCreate && cur.status !== 'out_of_service' && !cur.mergedIntoId && <Link className="btn sm primary" href={`/app/pos?table=${cur.id}`}>{t('طلب على الطاولة', 'Order here')}</Link>}
              {canEdit && kids.length > 0 && <button className="btn sm" onClick={() => void run(() => api(`/tenant/restaurant/tables/${cur.id}/split`, { method: 'POST', body: {} }), t('فُصلت الطاولات', 'Tables split'))}>{t('فصل الطاولات', 'Split tables')}</button>}
              {canEdit && cur.status === 'free' && <button className="btn sm" onClick={() => void run(() => api(`/tenant/p/restaurantTable/${cur.id}`, { method: 'PATCH', body: { status: 'out_of_service' } }), t('أُوقفت الطاولة', 'Table out of service'))}>{t('إيقاف الطاولة', 'Out of service')}</button>}
              {canEdit && (cur.status === 'out_of_service' || (cur.status === 'occupied' && !cur.orders.length && !kids.length && !cur.mergedIntoId)) && <button className="btn sm" onClick={() => void run(() => api(`/tenant/p/restaurantTable/${cur.id}`, { method: 'PATCH', body: { status: 'free' } }), t('الطاولة متاحة', 'Table is free'))}>{t('إتاحة الطاولة', 'Mark free')}</button>}</div>
            {canEdit && !cur.mergedIntoId && cur.status !== 'out_of_service' && free.filter((x) => x.id !== cur.id).length > 0 && <div className="stack" style={{ gap: 4 }}><b className="small">{t('ضم طاولات لمجموعة كبيرة', 'Join tables for a big party')}</b>
              <div className="row" style={{ flexWrap: 'wrap' }}>{free.filter((x) => x.id !== cur.id).map((x) => <label key={x.id} className="row small"><input type="checkbox" checked={join.includes(x.id)} onChange={(e) => setJoin((j) => (e.target.checked ? [...j, x.id] : j.filter((y) => y !== x.id)))} /> {x.number} ({x.seats})</label>)}</div>
              <div><button className="btn sm" disabled={!join.length} data-testid="join-tables" onClick={() => void run(() => api('/tenant/restaurant/tables/merge', { method: 'POST', body: { intoId: cur.id, tableIds: join } }).then(() => setJoin([])), t('ضُمّت الطاولات', 'Tables joined'))}>{t('ضم', 'Join')}</button></div></div>}
          </section>}

          {app.can('reservations.read') && <section className="card stack" aria-label={t('قائمة الانتظار', 'Waitlist')} data-testid="waitlist">
            <h2 style={{ margin: 0, fontSize: '1.2rem' }}>{t('⏳ قائمة الانتظار', '⏳ Waitlist')}</h2>
            {app.can('reservations.create') && <form className="stack" onSubmit={(e) => { e.preventDefault(); void run(() => api('/tenant/p/waitlistParty', { method: 'POST', body: { name: wl.name, phone: wl.phone, partySize: Number(wl.partySize), quotedMin: Number(wl.quotedMin) } }).then(() => setWl({ name: '', phone: '', partySize: '2', quotedMin: '15' })), t('أُضيف للانتظار', 'Added to the waitlist')); }}>
              <div className="grid g2"><label className="field">{t('الاسم', 'Name')}<input required minLength={2} value={wl.name} onChange={(e) => setWl({ ...wl, name: e.target.value })} /></label><label className="field">{t('الهاتف', 'Phone')}<input required type="tel" className="ltr" value={wl.phone} onChange={(e) => setWl({ ...wl, phone: e.target.value })} /></label>
                <label className="field">{t('عدد الأفراد', 'Party size')}<input type="number" min={1} max={100} required value={wl.partySize} onChange={(e) => setWl({ ...wl, partySize: e.target.value })} /></label><label className="field">{t('الانتظار المتوقع (دقيقة)', 'Quoted wait (min)')}<input type="number" min={0} max={300} value={wl.quotedMin} onChange={(e) => setWl({ ...wl, quotedMin: e.target.value })} /></label></div>
              <div><button className="btn sm primary">{t('أضف للانتظار', 'Add to waitlist')}</button></div></form>}
            {!f.waiting.length && <p className="muted small" style={{ margin: 0 }}>{t('لا أحد ينتظر الآن.', 'Nobody is waiting.')}</p>}
            {f.waiting.map((w) => { const late = mins(w.createdAt) > Number(w.data.quotedMin ?? 0); const fits = free.filter((x) => x.seats >= Number(w.data.partySize));
              return <div key={w.id} className="card flat stack" style={{ padding: 8, gap: 6 }}>
                <div className="row between"><span><b>{String(w.data.name)}</b> <span className="small muted"><Icon name="user" size={16} />{String(w.data.partySize)} · <span className="ltr">{String(w.data.phone)}</span></span></span><span className={`badge${late ? ' warn' : ''}`}>{mins(w.createdAt)} / {String(w.data.quotedMin ?? 0)} {t('د', 'm')}</span></div>
                {app.can('reservations.update') && <div className="row" style={{ flexWrap: 'wrap' }}>
                  {w.data.status === 'waiting' ? <button className="btn sm" onClick={() => void run(() => api(`/tenant/p/waitlistParty/${w.id}`, { method: 'PATCH', body: { status: 'notified' } }), t('أُرسل تنبيه «طاولتك جاهزة»', '"Table ready" sent'))}><Icon name="chat" size={16} /> {t('أبلغه أن طاولته جاهزة', 'Tell them the table is ready')}</button> : <span className="small badge">{t('أُبلغ', 'Notified')}</span>}
                  <select value={seatAt[w.id] ?? ''} onChange={(e) => setSeatAt({ ...seatAt, [w.id]: e.target.value })} aria-label={t('الطاولة', 'Table')} style={{ width: 'auto' }}><option value="">{fits.length ? t('اختر طاولة…', 'Pick a table…') : t('لا طاولة مناسبة متاحة', 'No fitting free table')}</option>{fits.map((x) => <option key={x.id} value={x.id}>{x.number} ({x.seats})</option>)}</select>
                  <button className="btn sm primary" disabled={!seatAt[w.id]} onClick={() => void run(() => api(`/tenant/p/waitlistParty/${w.id}`, { method: 'PATCH', body: { status: 'seated', tableId: seatAt[w.id] } }), t('جلس الضيوف', 'Guests seated'))}>{t('أجلسهم', 'Seat')}</button>
                  <button className="btn sm" onClick={() => void run(() => api(`/tenant/p/waitlistParty/${w.id}`, { method: 'PATCH', body: { status: 'left' } }), t('حُذف من الانتظار', 'Removed from the waitlist'))}>{t('غادر', 'Left')}</button></div>}
              </div>; })}
          </section>}

          {app.can('reservations.read') && <section className="card stack" aria-label={t('حجوزات اليوم', "Today's reservations")}><h2 style={{ margin: 0, fontSize: '1.2rem' }}>{t('حجوزات اليوم', "Today's reservations")}</h2>
            {!f.reservations.length && <p className="muted small" style={{ margin: 0 }}>{t('لا حجوزات اليوم.', 'No reservations today.')}</p>}
            {f.reservations.map((r) => <Link key={r.id} href={`/app/e/reservation/${r.id}`} className="row between"><span><b className="mono">{String(r.data.time)}</b> {String(r.data.name)} <span className="small muted"><Icon name="user" size={16} />{String(r.data.partySize)}</span></span><span className="small">{r.data.tableId ? f.tables.find((x) => x.id === r.data.tableId)?.number : t('بدون طاولة', 'No table')}</span></Link>)}</section>}
        </aside>
      </div>
    </>
  );
}
