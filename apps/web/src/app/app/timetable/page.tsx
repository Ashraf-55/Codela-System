'use client';
import { intlTag } from '@codela/shared/src/locales';
import Link from 'next/link';
import { useState } from 'react';
import { ApiError, api } from '@/lib/api';
import { enumLabel } from '@/lib/i18n';
import { Loading, useApp, useAsync, type Rec } from '@/components/app/AppShell';

const iso = (d: Date) => d.toISOString().slice(0, 10);
const addDays = (d: Date, n: number) => { const x = new Date(d); x.setUTCDate(x.getUTCDate() + n); return x; };
const COLOR: Record<string, string> = { scheduled: '#0f766e', held: '#475569', cancelled: '#b91c1c' };

/** Weekly timetable of classes: one column per day, filtered by teacher, room or group. Drag a class to another day to move it; the server re-checks teacher, room, group and student and refuses a clash. */
export default function Timetable() {
  const app = useApp(); const { locale } = app; const t = (a: string, e: string) => (locale === 'ar' ? a : e);
  const [start, setStart] = useState(() => { const n = new Date(); n.setUTCHours(0, 0, 0, 0); return addDays(n, -n.getUTCDay()); });
  const [f, setF] = useState({ instructorId: '', roomId: '', groupId: '' }); const [msg, setMsg] = useState(''); const [over, setOver] = useState('');
  app.ensureRefs(['instructor', 'room', 'studentGroup', 'student']);
  const days = Array.from({ length: 7 }, (_, i) => iso(addDays(start, i)));
  const res = useAsync(async () => (await Promise.all(days.map((d) => api<Rec[]>(`/tenant/p/classSession?date=${d}&pageSize=100`).then((r) => r.data)))).flat(), [days[0]]);
  if (!res.data) return <Loading />;
  const canMove = !!app.entity('classSession')?.canUpdate; const rows = res.data.filter((r) => (!f.instructorId || r.data.instructorId === f.instructorId) && (!f.roomId || r.data.roomId === f.roomId) && (!f.groupId || r.data.groupId === f.groupId));
  async function drop(id: string, date: string) {
    setOver(''); const r = res.data?.find((x) => x.id === id); if (!r || r.data.date === date || r.data.status !== 'scheduled') return; setMsg('');
    try { await api(`/tenant/p/classSession/${id}`, { method: 'PATCH', body: { date } }); res.reload(); } catch (e) { setMsg(`${t('تعذر نقل الحصة', 'Could not move the class')}: ${e instanceof ApiError ? e.message : (e as Error).message}`); }
  }
  const sel = (key: 'instructorId' | 'roomId' | 'groupId', entity: string, label: string, all: string) => <select value={f[key]} onChange={(e) => setF({ ...f, [key]: e.target.value })} aria-label={label} style={{ width: 'auto' }}><option value="">{all}</option>{app.refOptions(entity).map((o) => <option key={o.id} value={o.id}>{o.title}</option>)}</select>;
  const dayName = (d: string) => new Date(`${d}T00:00:00Z`).toLocaleDateString(intlTag(locale), { weekday: 'long', day: 'numeric', month: 'short', timeZone: 'UTC' });
  return (
    <div className="stack">
      <div className="row between"><h1 style={{ fontSize: '1.6rem', margin: 0 }}>{t('جدول الحصص', 'Timetable')}</h1>
        <div className="row"><button className="btn sm" onClick={() => setStart(addDays(start, -7))}>{t('الأسبوع السابق', 'Previous week')}</button><button className="btn sm" onClick={() => { const n = new Date(); n.setUTCHours(0, 0, 0, 0); setStart(addDays(n, -n.getUTCDay())); }}>{t('هذا الأسبوع', 'This week')}</button><button className="btn sm" onClick={() => setStart(addDays(start, 7))}>{t('الأسبوع التالي', 'Next week')}</button>
          {app.entity('classSession')?.canCreate && <Link className="btn primary sm" href="/app/e/classSession/new">{t('حصة جديدة', 'New class')}</Link>}</div></div>
      <div className="row" style={{ flexWrap: 'wrap' }}>{sel('instructorId', 'instructor', t('المدرس', 'Teacher'), t('كل المدرسين', 'All teachers'))}{sel('roomId', 'room', t('القاعة', 'Room'), t('كل القاعات', 'All rooms'))}{sel('groupId', 'studentGroup', t('المجموعة', 'Group'), t('كل المجموعات', 'All groups'))}</div>
      {msg && <div className="alert error" role="alert">{msg}</div>}
      {canMove && <p className="small muted" style={{ margin: 0 }}>{t('اسحب أي حصة مجدولة إلى يوم آخر لنقلها — يُعاد فحص التعارض تلقائيًا.', 'Drag a scheduled class to another day to move it — clashes are re-checked automatically.')}</p>}
      <div className="grid" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))' }}>
        {days.map((d) => (
          <section key={d} className="card stack" onDragOver={(e) => { e.preventDefault(); setOver(d); }} onDragLeave={() => setOver((o) => (o === d ? '' : o))} onDrop={(e) => { e.preventDefault(); void drop(e.dataTransfer.getData('text/plain'), d); }} style={{ padding: 8, gap: 6, minHeight: 120, background: over === d ? 'rgba(100,116,139,.18)' : undefined }} aria-label={dayName(d)}>
            <b className="small">{dayName(d)}</b>
            {rows.filter((r) => r.data.date === d).sort((a, b) => String(a.data.startTime).localeCompare(String(b.data.startTime))).map((r) => (
              <Link key={r.id} href={`/app/e/classSession/${r.id}`} className="small" draggable={canMove && r.data.status === 'scheduled'} onDragStart={(e) => { e.dataTransfer.setData('text/plain', r.id); e.dataTransfer.effectAllowed = 'move'; }}
                style={{ borderInlineStart: `4px solid ${COLOR[String(r.data.status)] ?? '#475569'}`, paddingInlineStart: 6, display: 'block', textDecoration: r.data.status === 'cancelled' ? 'line-through' : undefined }}>
                <b className="mono">{String(r.data.startTime)}–{String(r.data.endTime)}</b> {r.data.groupId ? app.refTitle('studentGroup', r.data.groupId) : app.refTitle('student', r.data.studentId)}
                <span className="muted"> · {app.refTitle('instructor', r.data.instructorId)}{r.data.roomId ? ` · ${app.refTitle('room', r.data.roomId)}` : ''} · {enumLabel(String(r.data.status), locale)}</span></Link>))}
          </section>))}
      </div>
    </div>
  );
}
