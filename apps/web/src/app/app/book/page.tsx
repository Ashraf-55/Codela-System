'use client';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { useState } from 'react';
import { api } from '@/lib/api';
import { Loading, useApp, useAsync, type Rec } from '@/components/app/AppShell';
import SalonBook from '@/components/app/SalonBook';
import { MsgBox, todayLocal, useMed, useMsg } from '@/components/app/medical-ui';

/** Book an appointment in three short steps: 1) the patient  2) the doctor and the time  3) confirm. */
export default function BookPage() { const app = useApp(); return app.me.tenant.productSlug === 'booking' ? <SalonBook /> : <MedBook />; }
function MedBook() {
  const { app, t } = useMed(); const router = useRouter(); const walkin = useSearchParams().get('walkin') === '1'; const { msg, fail, clear } = useMsg();
  const [step, setStep] = useState(1); const [q, setQ] = useState(''); const [patient, setPatient] = useState<Rec | null>(null); const [fresh, setFresh] = useState({ name: '', phone: '' }); const [busy, setBusy] = useState(false);
  const [f, setF] = useState({ doctorId: '', appointmentTypeId: '', date: todayLocal(), startTime: '', notes: '', caseId: '' });
  const found = useAsync(() => (q.trim().length >= 2 ? api<Rec[]>(`/tenant/p/patient?q=${encodeURIComponent(q.trim())}&pageSize=8`).then((r) => r.data) : Promise.resolve([] as Rec[])), [q]);
  const doctors = useAsync(() => api<Rec[]>('/tenant/p/doctor?pageSize=100&active=true').then((r) => r.data), []);
  const types = useAsync(() => (app.can('appointmentTypes.read') ? api<Rec[]>('/tenant/p/appointmentType?pageSize=100&active=true').then((r) => r.data) : Promise.resolve([] as Rec[])), []);
  const cases = useAsync(() => (patient && app.can('cases.read') ? api<Rec[]>(`/tenant/p/treatmentCase?patientId=${patient.id}&status=open&pageSize=50`).then((r) => r.data) : Promise.resolve([] as Rec[])), [patient?.id]);
  if (!app.can('appointments.create')) return <div className="alert warn" role="alert">{t('ليس لديك صلاحية حجز المواعيد.', 'You cannot book appointments.')}</div>;
  if (!doctors.data) return <Loading />;
  const doctor = doctors.data.find((d) => d.id === f.doctorId); const type = types.data?.find((x) => x.id === f.appointmentTypeId);
  const set = (k: keyof typeof f, v: string) => setF((s) => ({ ...s, [k]: v }));

  async function createPatient() {
    setBusy(true); clear();
    try { const r = await api<Rec>('/tenant/p/patient', { method: 'POST', body: { name: fresh.name.trim(), phone: fresh.phone.trim() } }); setPatient(r.data); setStep(2); } catch (e) { fail(e); } finally { setBusy(false); }
  }
  async function confirm() {
    setBusy(true); clear();
    try {
      const body: Record<string, unknown> = { patientId: patient!.id, doctorId: f.doctorId, date: f.date, startTime: f.startTime, ...(f.appointmentTypeId ? { appointmentTypeId: f.appointmentTypeId } : {}), ...(f.caseId ? { caseId: f.caseId } : {}), ...(f.notes.trim() ? { notes: f.notes.trim() } : {}), ...(walkin ? { status: 'arrived' } : {}) };
      await api('/tenant/p/appointment', { method: 'POST', body }); router.push('/app/today');
    } catch (e) { fail(e); } finally { setBusy(false); }
  }
  const stepper = [t('المريض', 'Patient'), t('الطبيب والموعد', 'Doctor & time'), t('تأكيد', 'Confirm')];

  return (
    <>
      <div className="row between"><h1 style={{ fontSize: '1.6rem', margin: 0 }}>{walkin ? t('حضور مباشر', 'Walk-in') : t('حجز موعد', 'Book an appointment')}</h1><Link className="btn" href="/app/today">{t('رجوع لليوم', 'Back to today')}</Link></div>
      <ol className="row" style={{ listStyle: 'none', padding: 0, margin: 0 }} aria-label={t('الخطوات', 'Steps')}>{stepper.map((s, i) => <li key={s} className={`badge ${i + 1 === step ? 'info' : i + 1 < step ? 'ok' : ''}`} aria-current={i + 1 === step ? 'step' : undefined}>{i + 1}. {s}</li>)}</ol>
      <MsgBox msg={msg} />
      {step === 1 && (
        <section className="card stack">
          <label className="stack small">{t('ابحث عن المريض بالاسم أو الهاتف', 'Find the patient by name or phone')}<input value={q} onChange={(e) => setQ(e.target.value)} placeholder={t('اكتب حرفين على الأقل', 'Type at least 2 characters')} autoFocus /></label>
          {q.trim().length >= 2 && (found.data?.length ? found.data.map((p) => <button key={p.id} className="btn" style={{ justifyContent: 'space-between' }} onClick={() => { setPatient(p); setStep(2); }}><b>{p.data.name}</b><span className="mono small">{p.data.phone ?? ''} · {p.code}</span></button>) : <p className="muted small">{t('لا يوجد مريض بهذا البحث.', 'No patient found.')}</p>)}
          {app.can('patients.create') && <details><summary>{t('مريض جديد', 'New patient')}</summary><div className="stack" style={{ marginTop: 8 }}>
            <label className="stack small">{t('الاسم', 'Name')}<input value={fresh.name} onChange={(e) => setFresh({ ...fresh, name: e.target.value })} /></label>
            <label className="stack small">{t('الهاتف', 'Phone')}<input value={fresh.phone} inputMode="tel" onChange={(e) => setFresh({ ...fresh, phone: e.target.value })} /></label>
            <button className="btn primary" disabled={busy || fresh.name.trim().length < 2 || fresh.phone.trim().length < 7} onClick={createPatient}>{t('حفظ والمتابعة', 'Save and continue')}</button></div></details>}
        </section>
      )}
      {step === 2 && patient && (
        <section className="card stack">
          <p>{t('المريض:', 'Patient:')} <b>{patient.data.name}</b></p>
          <label className="stack small">{t('الطبيب', 'Doctor')}<select value={f.doctorId} onChange={(e) => set('doctorId', e.target.value)}><option value="">{t('اختر…', 'Select…')}</option>{doctors.data.map((d) => <option key={d.id} value={d.id}>{d.data.name}</option>)}</select></label>
          {!!types.data?.length && <label className="stack small">{t('نوع الموعد', 'Appointment type')}<select value={f.appointmentTypeId} onChange={(e) => set('appointmentTypeId', e.target.value)}><option value="">{t('عادي', 'Standard')}</option>{types.data.map((x) => <option key={x.id} value={x.id}>{x.data.name}{x.data.durationMin ? ` (${x.data.durationMin} ${t('د', 'min')})` : ''}</option>)}</select></label>}
          <div className="grid g2"><label className="stack small">{t('التاريخ', 'Date')}<input type="date" value={f.date} onChange={(e) => set('date', e.target.value)} /></label><label className="stack small">{t('الوقت', 'Time')}<input type="time" value={f.startTime} onChange={(e) => set('startTime', e.target.value)} /></label></div>
          {!!cases.data?.length && <label className="stack small">{t('الحالة العلاجية (اختياري)', 'Treatment case (optional)')}<select value={f.caseId} onChange={(e) => set('caseId', e.target.value)}><option value="">—</option>{cases.data.map((c) => <option key={c.id} value={c.id}>{c.code} · {c.data.title}</option>)}</select></label>}
          <details><summary>{t('ملاحظات إضافية', 'More details')}</summary><label className="stack small" style={{ marginTop: 8 }}>{t('ملاحظات', 'Notes')}<textarea rows={2} value={f.notes} onChange={(e) => set('notes', e.target.value)} /></label></details>
          <div className="row between"><button className="btn" onClick={() => setStep(1)}>{t('رجوع', 'Back')}</button><button className="btn primary" disabled={!f.doctorId || !f.date || !f.startTime} onClick={() => setStep(3)}>{t('التالي', 'Next')}</button></div>
        </section>
      )}
      {step === 3 && patient && (
        <section className="card stack">
          <h3 style={{ margin: 0 }}>{t('راجع ثم أكّد', 'Review and confirm')}</h3>
          <dl className="stack small" style={{ margin: 0 }}>
            <div className="row between"><dt className="muted">{t('المريض', 'Patient')}</dt><dd style={{ margin: 0 }}><b>{patient.data.name}</b></dd></div>
            <div className="row between"><dt className="muted">{t('الطبيب', 'Doctor')}</dt><dd style={{ margin: 0 }}>{doctor?.data.name}</dd></div>
            {type && <div className="row between"><dt className="muted">{t('النوع', 'Type')}</dt><dd style={{ margin: 0 }}>{type.data.name}</dd></div>}
            <div className="row between"><dt className="muted">{t('الموعد', 'When')}</dt><dd style={{ margin: 0 }} className="mono">{f.date} {f.startTime}</dd></div>
            {walkin && <div className="row between"><dt className="muted">{t('الحالة', 'Status')}</dt><dd style={{ margin: 0 }}>{t('وصل (حضور مباشر)', 'Arrived (walk-in)')}</dd></div>}
          </dl>
          <div className="row between"><button className="btn" onClick={() => setStep(2)}>{t('تعديل', 'Edit')}</button><button className="btn primary" disabled={busy} onClick={confirm}>{t('تأكيد الحجز', 'Confirm booking')}</button></div>
        </section>
      )}
    </>
  );
}
