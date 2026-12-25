'use client';
import { Icon } from '@/components/site2/Icon';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { api } from '@/lib/api';
import { ErrorBox, Loading, useAsync } from '@/components/app/AppShell';
import { MsgBox, todayLocal, toneOf, useMed, useMsg } from '@/components/app/medical-ui';

interface Item { id: string; code: string; status: string; startTime: string; durationMin: number; patientId: string; patientName: string | null; patientPhone: string | null; doctorId: string; doctorName: string | null; typeName: string | null; typeColor: string | null; waitingMin: number | null }
interface Today { date: string; columns: Record<'booked' | 'waiting' | 'inProgress' | 'done' | 'closed', Item[]>; counts: Record<string, number>; capped: boolean }
const COLS: ['booked' | 'waiting' | 'inProgress' | 'done' | 'closed', string, string, string][] = [
  ['booked', 'محجوز / مؤكد', 'Booked', 'calendar'], ['waiting', 'في الانتظار', 'Waiting', 'sofa'], ['inProgress', 'داخل الكشف', 'With the doctor', 'stethoscope'], ['done', 'تم الكشف', 'Done', 'check'], ['closed', 'ملغي / لم يحضر', 'Cancelled / no-show', 'ban'],
];

/** Reception "today": one board — booked, waiting (with minutes), with the doctor, done. One press moves a patient to the next stage. */
export default function TodayPage() {
  const { app, t, ev } = useMed(); const router = useRouter(); const { msg, ok, fail, clear } = useMsg();
  const [date, setDate] = useState(todayLocal()); const [doctor, setDoctor] = useState(''); const [busy, setBusy] = useState('');
  const data = useAsync(() => api<Today>(`/tenant/medical/today?date=${date}${doctor ? `&doctorId=${doctor}` : ''}`).then((r) => r.data), [date, doctor]);
  const doctors = useAsync(() => (app.can('doctors.read') ? api<{ id: string; data: { name: string } }[]>('/tenant/p/doctor?pageSize=100').then((r) => r.data) : Promise.resolve([])), []);
  useEffect(() => { const i = setInterval(() => data.reload(), 30_000); return () => clearInterval(i); }, [data]);
  if (!app.can('appointments.read')) return <div className="alert warn" role="alert">{t('ليس لديك صلاحية عرض المواعيد.', 'You cannot view appointments.')}</div>;
  if (data.error) return <ErrorBox error={data.error} retry={data.reload} />; if (!data.data) return <Loading />;
  const canEdit = app.can('appointments.update');

  async function act(id: string, run: () => Promise<unknown>, done: string) { setBusy(id); clear(); try { await run(); ok(done); data.reload(); } catch (e) { fail(e); } finally { setBusy(''); } }
  const setStatus = (i: Item, status: string, done: string) => act(i.id, () => api(`/tenant/p/appointment/${i.id}`, { method: 'PATCH', body: { status } }), done);
  const start = (i: Item) => act(i.id, async () => { await api(`/tenant/medical/appointments/${i.id}/start-visit`, { method: 'POST' }); if (app.can('records.create')) router.push(`/app/patient/${i.patientId}?tab=visit&appointment=${i.id}`); }, t('بدأ الكشف.', 'Visit started.'));
  const invoice = (i: Item) => act(i.id, async () => { const r = await api<{ created: boolean; invoice: { id: string } }>(`/tenant/medical/appointments/${i.id}/invoice`, { method: 'POST' }); if (r.data.invoice) ok(r.data.created ? t('تم إنشاء الفاتورة (مسودة).', 'Invoice created (draft).') : t('الفاتورة موجودة بالفعل.', 'The invoice already exists.')); }, t('تم.', 'Done.'));

  const buttons = (col: string, i: Item) => (
    <div className="row" style={{ gap: 6 }}>
      {canEdit && col === 'booked' && <button className="btn primary sm" disabled={busy === i.id} onClick={() => setStatus(i, 'arrived', t('تم تسجيل وصول المريض.', 'Patient marked as arrived.'))}>{t('وصل', 'Arrived')}</button>}
      {canEdit && col === 'booked' && <button className="btn sm" disabled={busy === i.id} onClick={() => setStatus(i, 'no_show', t('تم التسجيل: لم يحضر.', 'Marked as no-show.'))}>{t('لم يحضر', 'No-show')}</button>}
      {canEdit && col === 'waiting' && <button className="btn primary sm" disabled={busy === i.id} onClick={() => start(i)}>{app.can('records.create') ? t('ابدأ الكشف', 'Start visit') : t('دخل', 'Went in')}</button>}
      {canEdit && col === 'inProgress' && <button className="btn primary sm" disabled={busy === i.id} onClick={() => setStatus(i, 'completed', t('تم إنهاء الزيارة.', 'Visit completed.'))}>{t('إنهاء الزيارة', 'Finish visit')}</button>}
      {canEdit && col === 'inProgress' && app.can('records.create') && <Link className="btn sm" href={`/app/patient/${i.patientId}?tab=visit&appointment=${i.id}`}>{t('فتح الملف', 'Open file')}</Link>}
      {(col === 'inProgress' || col === 'done' || col === 'waiting') && app.can('invoices.create') && <button className="btn sm" disabled={busy === i.id} onClick={() => invoice(i)}>{t('فاتورة', 'Invoice')}</button>}
    </div>
  );

  return (
    <>
      <div className="row between"><h1 style={{ fontSize: '1.6rem', margin: 0 }}>{t('اليوم', 'Today')}</h1>
        <div className="row">
          <label className="row small">{t('التاريخ', 'Date')}<input type="date" value={date} onChange={(e) => setDate(e.target.value || todayLocal())} style={{ width: 'auto' }} /></label>
          {(doctors.data?.length ?? 0) > 0 && <label className="row small">{t('الطبيب', 'Doctor')}<select value={doctor} onChange={(e) => setDoctor(e.target.value)} style={{ width: 'auto' }}><option value="">{t('الكل', 'All')}</option>{doctors.data!.map((d) => <option key={d.id} value={d.id}>{d.data.name}</option>)}</select></label>}
          {app.can('appointments.create') && <Link className="btn primary" href="/app/book">{t('+ حجز موعد', '+ Book appointment')}</Link>}
          {app.can('appointments.create') && <Link className="btn" href="/app/book?walkin=1">{t('+ حضور مباشر', '+ Walk-in')}</Link>}
        </div></div>
      <MsgBox msg={msg} />
      {data.data.capped && <div className="alert warn" role="status">{t('يوجد أكثر من 400 موعد في هذا اليوم؛ اختر طبيبًا لتضييق القائمة.', 'More than 400 appointments this day; pick a doctor to narrow the list.')}</div>}
      <div className="grid" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(230px, 1fr))', alignItems: 'start' }}>
        {COLS.map(([key, ar, en, icon]) => (
          <section key={key} className="card stack" aria-label={t(ar, en)}>
            <h3 style={{ margin: 0 }}><Icon name={icon} size={18} /> {t(ar, en)} <span className="badge">{data.data!.counts[key]}</span></h3>
            {!data.data!.columns[key].length ? <p className="muted small">{t('لا أحد هنا.', 'Nobody here.')}</p> : data.data!.columns[key].map((i) => (
              <article key={i.id} className="card flat stack" style={{ borderInlineStart: `4px solid ${i.typeColor ?? 'var(--border)'}` }}>
                <div className="row between"><Link href={`/app/patient/${i.patientId}`}><b>{i.patientName ?? '—'}</b></Link><span className="mono small">{i.startTime}</span></div>
                <div className="small muted">{[i.doctorName, i.typeName, i.patientPhone].filter(Boolean).join(' · ')}</div>
                <div className="row" style={{ gap: 6 }}><span className={`badge ${toneOf(i.status)}`}>{ev('appointment', 'status', i.status)}</span>{i.waitingMin !== null && <span className="badge warn">{t(`ينتظر ${i.waitingMin} د`, `Waiting ${i.waitingMin} min`)}</span>}</div>
                {buttons(key, i)}
              </article>
            ))}
          </section>
        ))}
      </div>
    </>
  );
}
