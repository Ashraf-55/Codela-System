'use client';
import { intlTag } from '@codela/shared/src/locales';
import Link from 'next/link';
import { useState } from 'react';
import { api } from '@/lib/api';
import { ErrorBox, Loading, useAsync, type Rec } from '@/components/app/AppShell';
import { MsgBox, useMed, useMsg } from '@/components/app/medical-ui';

interface Item { kind: 'inquiry' | 'booking'; id: string; createdAt: string; status: string; name: string; phone: string; email?: string; message?: string; doctorId?: string; doctorName: string | null; serviceName: string | null; preferredDate?: string; preferredTime?: string }

/** One inbox for everything visitors send: questions and booking requests, each with its own next step. */
export default function InboxPage() {
  const { app, t, ev } = useMed(); const { msg, ok, fail, clear } = useMsg();
  const [kind, setKind] = useState<'all' | 'inquiry' | 'booking'>('all'); const [scope, setScope] = useState<'open' | 'done'>('open'); const [openId, setOpenId] = useState(''); const [busy, setBusy] = useState('');
  const [form, setForm] = useState({ doctorId: '', date: '', startTime: '' });
  const list = useAsync(() => api<Item[]>(`/tenant/medical/inbox?kind=${kind}&scope=${scope}&limit=50`).then((r) => r), [kind, scope]);
  const doctors = useAsync(() => (app.can('doctors.read') ? api<Rec[]>('/tenant/p/doctor?pageSize=100&active=true').then((r) => r.data) : Promise.resolve([] as Rec[])), []);
  if (!app.can('inquiries.read') && !app.can('appointmentRequests.read')) return <div className="alert warn" role="alert">{t('ليس لديك صلاحية عرض الطلبات.', 'You cannot view requests.')}</div>;
  if (list.error) return <ErrorBox error={list.error} retry={list.reload} />; if (!list.data) return <Loading />;

  async function run(id: string, fn: () => Promise<unknown>, done: string) { setBusy(id); clear(); try { await fn(); ok(done); setOpenId(''); list.reload(); } catch (e) { fail(e); } finally { setBusy(''); } }
  const handle = (i: Item) => run(i.id, () => api(`/tenant/p/inquiry/${i.id}`, { method: 'PATCH', body: { status: 'handled' } }), t('تم التعامل مع الاستفسار.', 'Inquiry handled.'));
  const reject = (i: Item) => run(i.id, () => api(`/tenant/p/appointmentRequest/${i.id}`, { method: 'PATCH', body: { status: 'rejected' } }), t('تم رفض الطلب.', 'Request rejected.'));
  const convert = (i: Item) => run(i.id, () => api(`/tenant/medical/inbox/booking/${i.id}/convert`, { method: 'POST', body: { ...(form.doctorId ? { doctorId: form.doctorId } : {}), ...(form.date ? { date: form.date } : {}), ...(form.startTime ? { startTime: form.startTime } : {}) } }), t('تم تحويل الطلب إلى موعد.', 'Request turned into an appointment.'));
  const tab = (active: boolean, label: string, on: () => void) => <button className={`btn sm${active ? ' primary' : ''}`} aria-pressed={active} onClick={on}>{label}</button>;

  return (
    <>
      <h1 style={{ fontSize: '1.6rem', margin: 0 }}>{t('الطلبات الواردة', 'Inbox')}</h1>
      <div className="row">{tab(scope === 'open', t('جديدة', 'New'), () => setScope('open'))}{tab(scope === 'done', t('تم التعامل', 'Handled'), () => setScope('done'))}<span className="muted">|</span>
        {tab(kind === 'all', t('الكل', 'All'), () => setKind('all'))}{tab(kind === 'booking', t('طلبات حجز', 'Booking requests'), () => setKind('booking'))}{tab(kind === 'inquiry', t('استفسارات', 'Questions'), () => setKind('inquiry'))}</div>
      <MsgBox msg={msg} />
      {!list.data.data.length ? <div className="card"><p className="muted">{scope === 'open' ? t('لا توجد طلبات جديدة. 🎉', 'No new requests. 🎉') : t('لا توجد طلبات منتهية.', 'Nothing handled yet.')}</p></div> : list.data.data.map((i) => (
        <article key={`${i.kind}${i.id}`} className="card stack">
          <div className="row between"><div className="row"><span className={`badge ${i.kind === 'booking' ? 'info' : ''}`}>{i.kind === 'booking' ? t('طلب حجز', 'Booking request') : t('استفسار', 'Question')}</span><b>{i.name}</b><span className="mono small">{i.phone}</span></div><span className="small muted">{new Date(i.createdAt).toLocaleString(intlTag(app.locale, 'date'), { dateStyle: 'medium', timeStyle: 'short' })}</span></div>
          {i.message && <p style={{ margin: 0 }}>{i.message}</p>}
          {i.kind === 'booking' && <p className="small muted" style={{ margin: 0 }}>{[i.doctorName, i.serviceName, i.preferredDate && `${i.preferredDate} ${i.preferredTime ?? ''}`].filter(Boolean).join(' · ')}</p>}
          {scope === 'done' && <span className="badge">{ev(i.kind === 'booking' ? 'appointmentRequest' : 'inquiry', 'status', i.status)}</span>}
          {scope === 'open' && i.kind === 'inquiry' && app.can('inquiries.update') && <div className="row"><button className="btn primary sm" disabled={busy === i.id} onClick={() => handle(i)}>{t('تم التعامل', 'Mark handled')}</button></div>}
          {scope === 'open' && i.kind === 'booking' && app.can('appointmentRequests.update') && (openId === i.id ? (
            <div className="stack card flat">
              <div className="grid g3">
                <label className="stack small">{t('الطبيب', 'Doctor')}<select value={form.doctorId || i.doctorId || ''} onChange={(e) => setForm({ ...form, doctorId: e.target.value })}><option value="">{t('اختر…', 'Select…')}</option>{doctors.data?.map((d) => <option key={d.id} value={d.id}>{d.data.name}</option>)}</select></label>
                <label className="stack small">{t('التاريخ', 'Date')}<input type="date" value={form.date || i.preferredDate || ''} onChange={(e) => setForm({ ...form, date: e.target.value })} /></label>
                <label className="stack small">{t('الوقت', 'Time')}<input type="time" value={form.startTime || i.preferredTime || ''} onChange={(e) => setForm({ ...form, startTime: e.target.value })} /></label>
              </div>
              <div className="row"><button className="btn primary sm" disabled={busy === i.id} onClick={() => convert(i)}>{t('تأكيد الموعد', 'Confirm appointment')}</button><button className="btn sm" onClick={() => setOpenId('')}>{t('إلغاء', 'Cancel')}</button></div>
              <p className="small muted" style={{ margin: 0 }}>{t('لو رقم الهاتف مسجل لمريض سيُستخدم نفس المريض، وإلا يُنشأ مريض جديد.', 'If the phone matches a patient, that patient is used; otherwise a new patient is created.')}</p>
            </div>
          ) : <div className="row"><button className="btn primary sm" onClick={() => { setOpenId(i.id); setForm({ doctorId: '', date: '', startTime: '' }); }}>{t('حوّل إلى موعد', 'Make appointment')}</button><button className="btn sm" disabled={busy === i.id} onClick={() => reject(i)}>{t('رفض', 'Reject')}</button></div>)}
        </article>
      ))}
      {list.data.meta && (list.data.meta as { hasMore?: boolean }).hasMore && <p className="muted small">{t('يوجد المزيد؛ ضيّق البحث بالتصنيف.', 'There are more; narrow the list with the filters.')}</p>}
      <p className="small"><Link href="/app/e/appointmentRequest">{t('كل طلبات الحجز', 'All booking requests')}</Link> · <Link href="/app/e/inquiry">{t('كل الاستفسارات', 'All questions')}</Link></p>
    </>
  );
}
