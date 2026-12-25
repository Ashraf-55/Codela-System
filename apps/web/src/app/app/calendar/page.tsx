'use client';
import { Icon } from '@/components/site2/Icon';
import { intlTag } from '@codela/shared/src/locales';
import Link from 'next/link';
import { useMemo, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import { api, listAll } from '@/lib/api';
import { enumLabel } from '@/lib/i18n';
import { ErrorBox, Loading, useApp, useAsync, type Rec } from '@/components/app/AppShell';

type View = 'day' | 'week' | 'month';
const iso = (d: Date) => d.toISOString().slice(0, 10);
const addDays = (d: Date, n: number) => { const x = new Date(d); x.setUTCDate(x.getUTCDate() + n); return x; };
const parse = (s: string) => new Date(`${s}T00:00:00Z`);
const startOfWeek = (d: Date) => addDays(d, -d.getUTCDay());
const COLOR: Record<string, string> = { pending: '#b45309', scheduled: '#b45309', confirmed: '#0f766e', arrived: '#1d4ed8', in_progress: '#7e22ce', completed: '#475569', cancelled: '#b91c1c', no_show: '#7c2d12' };

/** which fields/entities hold the provider and the person for each product's appointments */
const CFG: Record<string, { staff: string; person: string; staffEntity: string; personEntity: string }> = {
  booking: { staff: 'staffId', person: 'customerId', staffEntity: 'staff', personEntity: 'customer' },
  medical: { staff: 'doctorId', person: 'patientId', staffEntity: 'doctor', personEntity: 'patient' },
};
/** Clinic: book the same patient with the same doctor every N days (a course of physiotherapy, follow-ups). The server books all of them or none, and names the date that clashes. */
function Recurring({ patientId, onDone }: { patientId?: string; onDone: () => void }) {
  const app = useApp(); const t = (ar: string, en: string) => (app.locale === 'ar' ? ar : en);
  const [f, setF] = useState({ patientId: patientId ?? '', doctorId: '', appointmentTypeId: '', startDate: iso(addDays(new Date(), 1)), startTime: '10:00', everyDays: '7', count: '4', notes: '' });
  const [busy, setBusy] = useState(false); const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });
  const dates = Array.from({ length: Math.min(52, Math.max(0, Number(f.count) || 0)) }, (_, i) => iso(addDays(parse(f.startDate), i * (Number(f.everyDays) || 7))));
  async function save() {
    setBusy(true); setMsg(null);
    try { const r = await api<Rec[]>('/tenant/medical/appointments/recurring', { method: 'POST', body: { patientId: f.patientId, doctorId: f.doctorId, startDate: f.startDate, startTime: f.startTime, everyDays: Number(f.everyDays), count: Number(f.count), ...(f.appointmentTypeId ? { appointmentTypeId: f.appointmentTypeId } : {}), ...(f.notes.trim() ? { notes: f.notes.trim() } : {}) } });
      setMsg({ ok: true, text: t(`تم حجز المواعيد (${r.data.length}).`, `${r.data.length} appointments booked.`) }); onDone(); }
    catch (e) { setMsg({ ok: false, text: (e as Error).message }); } finally { setBusy(false); }
  }
  return <section className="card stack" aria-labelledby="rec-h"><h3 id="rec-h" style={{ margin: 0 }}><Icon name="refresh" size={16} /> {t('مواعيد متكررة', 'Repeating appointments')}</h3>
    <p className="small muted" style={{ margin: 0 }}>{t('يُحجز الكل أو لا شيء: لو أي موعد يتعارض مع موعد آخر أو إجازة أو خارج جدول الطبيب، يظهر تاريخه ولا يُحجز أي موعد.', 'All or nothing: if any date clashes with another booking, a leave or the doctor\'s hours, that date is named and nothing is booked.')}</p>
    {msg && <div className={`alert ${msg.ok ? 'ok' : 'error'}`} role={msg.ok ? 'status' : 'alert'}>{msg.text}</div>}
    <div className="grid g3">
      <label className="stack small">{t('المريض', 'Patient')}<select value={f.patientId} onChange={set('patientId')}><option value="">{t('اختر', 'Select')}</option>{app.refOptions('patient').map((o) => <option key={o.id} value={o.id}>{o.title}</option>)}</select></label>
      <label className="stack small">{t('الطبيب', 'Doctor')}<select value={f.doctorId} onChange={set('doctorId')}><option value="">{t('اختر', 'Select')}</option>{app.refOptions('doctor').map((o) => <option key={o.id} value={o.id}>{o.title}</option>)}</select></label>
      <label className="stack small">{t('نوع الموعد', 'Appointment type')}<select value={f.appointmentTypeId} onChange={set('appointmentTypeId')}><option value="">—</option>{app.refOptions('appointmentType').map((o) => <option key={o.id} value={o.id}>{o.title}</option>)}</select></label>
      <label className="stack small">{t('أول موعد', 'First date')}<input type="date" value={f.startDate} onChange={set('startDate')} /></label>
      <label className="stack small">{t('الساعة', 'Time')}<input type="time" value={f.startTime} onChange={set('startTime')} /></label>
      <div className="grid g2"><label className="stack small">{t('كل (يوم)', 'Every (days)')}<input type="number" min={1} max={90} value={f.everyDays} onChange={set('everyDays')} /></label><label className="stack small">{t('العدد', 'How many')}<input type="number" min={2} max={52} value={f.count} onChange={set('count')} /></label></div>
    </div>
    <label className="stack small">{t('ملاحظة', 'Note')}<input value={f.notes} onChange={set('notes')} maxLength={500} /></label>
    {dates.length > 1 && <p className="small" style={{ margin: 0 }}><b>{t('المواعيد:', 'Dates:')}</b> <span className="mono">{dates.join(' · ')}</span></p>}
    <div><button className="btn primary" disabled={busy || !f.patientId || !f.doctorId || dates.length < 2} onClick={save}>{busy ? t('جارٍ الحجز…', 'Booking…') : t(`احجز المواعيد (${dates.length})`, `Book ${dates.length} appointments`)}</button></div>
  </section>;
}
/** Salon calendar: day / week / month over real bookings, filterable by staff and branch; every chip opens the booking. */
export default function CalendarPage() {
  const app = useApp(); const { locale } = app; const t = (ar: string, en: string) => (locale === 'ar' ? ar : en);
  const [view, setView] = useState<View>('week'); const [cursor, setCursor] = useState(() => parse(iso(new Date()))); const [staff, setStaff] = useState(''); const [hideDone, setHideDone] = useState(false); const [room, setRoom] = useState(''); const [msg, setMsg] = useState(''); const [over, setOver] = useState('');
  const [cols, setCols] = useState<'none' | 'staff' | 'room'>('staff'); // the day view: one column per provider (or room), drag a booking between them
  const days = view === 'day' ? [cursor] : view === 'week' ? Array.from({ length: 7 }, (_, i) => addDays(startOfWeek(cursor), i)) : (() => { const first = new Date(Date.UTC(cursor.getUTCFullYear(), cursor.getUTCMonth(), 1)); const s = startOfWeek(first); return Array.from({ length: 42 }, (_, i) => addDays(s, i)); })();
  const from = iso(days[0]), to = iso(days[days.length - 1]);
  // only the days on screen are loaded (at most 6 weeks, 1000 bookings), filtered on the server by date
  const res = useAsync(() => listAll<Rec>('appointment', `date_from=${from}&date_to=${to}&sort=date&dir=asc`, 10), [from, to]);
  const cfg = CFG[app.me.tenant.productSlug]; const isClinic = app.me.tenant.productSlug === 'medical'; const sp = useSearchParams(); const [showRec, setShowRec] = useState(sp.get('recurring') === '1');
  const leaves = useAsync(() => (isClinic && app.entity('doctorLeave') ? listAll<Rec>('doctorLeave', '', 5) : Promise.resolve([] as Rec[])), [isClinic]);
  const offOn = (d: string) => (leaves.data ?? []).filter((l) => (!staff || l.data.doctorId === staff) && String(l.data.fromDate) <= d && d <= String(l.data.toDate));
  useMemo(() => { if (cfg) app.ensureRefs([cfg.staffEntity, 'service', cfg.personEntity, ...(app.me.tenant.productSlug === 'booking' ? ['room'] : []), ...(app.me.tenant.productSlug === 'medical' ? ['appointmentType'] : [])]); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  if (!cfg) return <div className="alert error">404</div>;
  if (res.error) return <ErrorBox error={res.error} retry={res.reload} />; if (!res.data) return <Loading />;
  const isSalon = app.me.tenant.productSlug === 'booking';
  const rows = res.data.filter((r) => (!staff || r.data[cfg.staff] === staff) && (!room || r.data.roomId === room) && !(hideDone && ['cancelled', 'no_show', 'completed'].includes(r.data.status)));
  const byDate = (d: string) => rows.filter((r) => r.data.date === d).sort((a, b) => String(a.data.startTime).localeCompare(String(b.data.startTime)));
  const step = (n: number) => setCursor(view === 'month' ? new Date(Date.UTC(cursor.getUTCFullYear(), cursor.getUTCMonth() + n, 1)) : addDays(cursor, n * (view === 'week' ? 7 : 1)));
  const title = cursor.toLocaleDateString(intlTag(locale, 'date'), { timeZone: 'UTC', month: 'long', year: 'numeric', ...(view === 'day' ? { day: 'numeric', weekday: 'long' } : {}) });
  const canMove = (r: Rec) => app.entity('appointment')?.canUpdate && ['pending', 'confirmed', 'scheduled'].includes(String(r.data.status));
  /** Dragging a booking to another day asks the server to move it; the server re-checks staff, room, schedule and time off, and refuses if the slot is not free. */
  async function drop(id: string, to: Record<string, string>) {
    setOver(''); const r = res.data?.find((x) => x.id === id); if (!r || !canMove(r) || Object.entries(to).every(([k, v]) => r.data[k] === v)) return; setMsg('');
    try { await api(`/tenant/p/appointment/${id}`, { method: 'PATCH', body: to }); res.reload(); }
    catch (e) { setMsg(`${t('تعذر نقل الحجز', 'Could not move the booking')}: ${(e as Error).message}`); }
  }
  const chip = (r: Rec) => (
    <Link key={r.id} href={`/app/e/appointment/${r.id}`} className="small" draggable={canMove(r)} onDragStart={(e) => { e.dataTransfer.setData('text/plain', r.id); e.dataTransfer.effectAllowed = 'move'; }} title={enumLabel(r.data.status, locale, app.entity('appointment')?.fields.status)} style={{ display: 'block', borderInlineStart: `4px solid ${COLOR[r.data.status] ?? '#64748b'}`, padding: '3px 6px', background: 'var(--color-surface-2, rgba(100,116,139,.12))', borderRadius: 4, textDecoration: 'none', color: 'inherit', textDecorationLine: ['cancelled', 'no_show'].includes(r.data.status) ? 'line-through' : 'none' }}>
      <b className="mono">{r.data.startTime}</b> {app.refTitle('service', r.data.serviceId)} <span className="muted">· {app.refTitle(cfg.personEntity, r.data[cfg.person])}{view === 'week' || (view === 'day' && cols !== 'staff') ? ` · ${app.refTitle(cfg.staffEntity, r.data[cfg.staff])}` : ''}</span></Link>);
  return (
    <>
      <div className="row between"><h1 style={{ fontSize: '1.6rem', margin: 0 }}>{t('التقويم', 'Calendar')} — {title}</h1>
        <div className="row"><button className="btn sm" onClick={() => step(-1)} aria-label={t('السابق', 'Previous')}>‹</button><button className="btn sm" onClick={() => setCursor(parse(iso(new Date())))}>{t('اليوم', 'Today')}</button><button className="btn sm" onClick={() => step(1)} aria-label={t('التالي', 'Next')}>›</button>
          {(['day', 'week', 'month'] as View[]).map((v) => <button key={v} className={`btn sm${view === v ? ' primary' : ''}`} aria-pressed={view === v} onClick={() => setView(v)}>{v === 'day' ? t('يوم', 'Day') : v === 'week' ? t('أسبوع', 'Week') : t('شهر', 'Month')}</button>)}</div></div>
      <div className="row"><select value={staff} onChange={(e) => setStaff(e.target.value)} aria-label={t('مقدم الخدمة', 'Provider')} style={{ width: 'auto' }}><option value="">{t('الكل', 'Everyone')}</option>{app.refOptions(cfg.staffEntity).map((o) => <option key={o.id} value={o.id}>{o.title}</option>)}</select>
        {isSalon && <select value={room} onChange={(e) => setRoom(e.target.value)} aria-label={t('الغرفة', 'Room')} style={{ width: 'auto' }}><option value="">{t('كل الغرف', 'All rooms')}</option>{app.refOptions('room').map((o) => <option key={o.id} value={o.id}>{o.title}</option>)}</select>}
        <label className="row small"><input type="checkbox" checked={hideDone} onChange={(e) => setHideDone(e.target.checked)} /> {t('إخفاء المنتهي والملغي', 'Hide finished / cancelled')}</label>
        {app.entity('appointment')?.canCreate && <Link className="btn sm primary" href="/app/e/appointment/new">{t('حجز جديد', 'New booking')}</Link>}
        {isClinic && app.can('appointments.create') && <button className={`btn sm${showRec ? ' primary' : ''}`} aria-expanded={showRec} onClick={() => setShowRec(!showRec)}><Icon name="refresh" size={16} /> {t('مواعيد متكررة', 'Repeating')}</button>}
        {isClinic && app.entity('doctorLeave')?.canCreate && <Link className="btn sm" href="/app/e/doctorLeave/new"><Icon name="calendar" size={16} /> {t('إجازة طبيب', 'Doctor leave')}</Link>}
        <span className="row small">{Object.keys(COLOR).map((s) => <span key={s} className="row" style={{ gap: 4 }}><i style={{ width: 10, height: 10, background: COLOR[s], display: 'inline-block', borderRadius: 2 }} />{enumLabel(s, locale, app.entity('appointment')?.fields.status)}</span>)}</span></div>
      {msg && <div className="alert error" role="alert">{msg}</div>}
      {showRec && <Recurring patientId={sp.get('patientId') ?? undefined} onDone={res.reload} />}
      {view === 'day' && <div className="row small" role="group" aria-label={t('عرض اليوم', 'Day layout')}>{t('أعمدة حسب:', 'Columns by:')}
        {(isSalon ? ['staff', 'room', 'none'] as const : ['staff', 'none'] as const).map((c) => <button key={c} className={`btn sm${cols === c ? ' primary' : ''}`} aria-pressed={cols === c} onClick={() => setCols(c)}>{c === 'staff' ? (isClinic ? t('الأطباء', 'Doctors') : t('الموظفين', 'Staff')) : c === 'room' ? t('الغرف', 'Rooms') : t('بدون أعمدة', 'No columns')}</button>)}</div>}
      {app.entity('appointment')?.canUpdate && <p className="small muted" style={{ margin: 0 }}>{view === 'day' && cols !== 'none' ? t(`اسحب أي حجز إلى عمود ${cols === 'room' ? 'غرفة' : isClinic ? 'طبيب' : 'موظف'} آخر لنقله إليه — يُعاد التحقق من التوافر تلقائيًا.`, `Drag a booking to another ${cols === 'room' ? 'room' : isClinic ? 'doctor' : 'staff member'}'s column to move it — availability is re-checked automatically.`) : t('اسحب أي حجز إلى يوم آخر لتأجيله — يُعاد التحقق من التوافر تلقائيًا.', 'Drag a booking to another day to move it — availability is re-checked automatically.')}</p>}
      {view === 'day' && cols !== 'none' ? (() => { const k = iso(cursor), list = byDate(k); const field = cols === 'room' ? 'roomId' : cfg.staff; const opts = app.refOptions(cols === 'room' ? 'room' : cfg.staffEntity).filter((o) => (cols === 'room' ? !room || o.id === room : !staff || o.id === staff));
        const lanes = [...opts.map((o) => ({ id: o.id, title: o.title })), ...(list.some((r) => !opts.some((o) => o.id === r.data[field])) ? [{ id: '', title: cols === 'room' ? t('بدون غرفة', 'No room') : '—' }] : [])];
        return <div className="grid" data-testid="cal-columns" style={{ gridTemplateColumns: `repeat(${Math.max(1, lanes.length)}, minmax(180px, 1fr))`, gap: 6, overflowX: 'auto' }}>
          {lanes.map((l) => { const mine = list.filter((r) => (l.id ? r.data[field] === l.id : !opts.some((o) => o.id === r.data[field]))); const key = `${k}|${l.id}`;
            return <div key={key} className="card stack" onDragOver={(e) => { if (!l.id) return; e.preventDefault(); setOver(key); }} onDragLeave={() => setOver((o) => (o === key ? '' : o))} onDrop={(e) => { e.preventDefault(); if (l.id) void drop(e.dataTransfer.getData('text/plain'), { [field]: l.id }); }} style={{ padding: 8, gap: 4, minHeight: 220, background: over === key ? 'var(--color-surface-2, rgba(100,116,139,.18))' : undefined }}>
              <b className="small" style={{ borderBottom: '1px solid var(--color-border, #e2e8f0)', paddingBottom: 4 }}>{l.title} <span className="muted">({mine.length})</span></b>
              {offOn(k).filter((x) => cols === 'staff' && x.data.doctorId === l.id).map((x) => <span key={x.id} className="small badge warn"><Icon name="calendar" size={16} /> {t('إجازة', 'On leave')}</span>)}
              {mine.map(chip)}{!mine.length && <p className="muted small" style={{ margin: 0 }}>{t('لا حجوزات.', 'No bookings.')}</p>}</div>; })}
        </div>; })() :
      <div className="grid" style={{ gridTemplateColumns: view === 'day' ? '1fr' : 'repeat(7, minmax(0, 1fr))', gap: 6, overflowX: 'auto' }}>
        {view !== 'day' && days.slice(0, 7).map((d) => <b key={'h' + d.getTime()} className="small muted" style={{ textAlign: 'center' }}>{d.toLocaleDateString(intlTag(locale, 'date'), { timeZone: 'UTC', weekday: 'short' })}</b>)}
        {days.map((d) => { const k = iso(d), list = byDate(k), out = view === 'month' && d.getUTCMonth() !== cursor.getUTCMonth(), isToday = k === iso(new Date());
          return (<div key={k} className="card stack" onDragOver={(e) => { e.preventDefault(); setOver(k); }} onDragLeave={() => setOver((o) => (o === k ? '' : o))} onDrop={(e) => { e.preventDefault(); void drop(e.dataTransfer.getData('text/plain'), { date: k }); }} style={{ padding: 8, gap: 4, background: over === k ? 'var(--color-surface-2, rgba(100,116,139,.18))' : undefined, minHeight: view === 'month' ? 96 : 160, opacity: out ? 0.45 : 1, outline: isToday ? '2px solid var(--color-primary)' : undefined }}>
            <button className="btn sm" style={{ alignSelf: 'start' }} onClick={() => { setCursor(d); setView('day'); }}>{d.getUTCDate()}</button>
            {offOn(k).map((l) => <Link key={l.id} href={`/app/e/doctorLeave/${l.id}`} className="small badge warn" title={enumLabel(String(l.data.reason), locale)}><Icon name="calendar" size={16} /> {app.refTitle('doctor', l.data.doctorId)}</Link>)}
            {list.slice(0, view === 'month' ? 3 : 50).map(chip)}{view === 'month' && list.length > 3 && <span className="small muted">+{list.length - 3}</span>}
            {view === 'day' && !list.length && <p className="muted small">{t('لا حجوزات في هذا اليوم.', 'No bookings on this day.')}</p>}</div>); })}
      </div>}
    </>
  );
}
