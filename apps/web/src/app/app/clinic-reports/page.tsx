'use client';
import Link from 'next/link';
import { useState } from 'react';
import { api } from '@/lib/api';
import { ErrorBox, Loading, useAsync } from '@/components/app/AppShell';
import { useMed } from '@/components/app/medical-ui';

interface Overview { from: string; to: string; appointments: number; visits: number; noShow: number; cancelled: number; noShowRatePct: number; newPatients?: number; revenue?: number; unpaid?: { count: number; amount: number }; followUpDays?: number;
  doctors: { doctorId: string; name: string | null; appointments: number; visits: number; noShow: number; cancelled: number }[]; patientsWithoutFollowUp?: { patientId: string; name: string | null; phone: string | null; lastVisit: string }[] }

/** Clinic reports: patients, visits, doctor activity, no-shows, cancellations, income, unpaid invoices, patients with no follow-up. Income only for those allowed to see money. */
export default function ClinicReports() {
  const { app, t } = useMed(); const now = new Date(); const pad = (n: number) => String(n).padStart(2, '0');
  const [from, setFrom] = useState(`${now.getFullYear()}-${pad(now.getMonth() + 1)}-01`); const [to, setTo] = useState(`${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`); const [days, setDays] = useState('90');
  const r = useAsync(() => api<Overview>(`/tenant/medical/reports/overview?from=${from}&to=${to}&followUpDays=${days}`).then((x) => x.data), [from, to, days]);
  if (!app.can('appointments.read')) return <div className="alert warn" role="alert">{t('ليس لديك صلاحية عرض التقارير.', 'You cannot view reports.')}</div>;
  if (r.error) return <ErrorBox error={r.error} retry={r.reload} />; if (!r.data) return <Loading />;
  const d = r.data; const stat = (label: string, value: string | number) => <div className="card stack"><span className="muted small">{label}</span><b style={{ fontSize: '1.5rem' }}>{value}</b></div>;
  return (
    <>
      <div className="row between"><h1 style={{ fontSize: '1.6rem', margin: 0 }}>{t('تقارير العيادة', 'Clinic reports')}</h1>
        <div className="row"><label className="row small">{t('من', 'From')}<input type="date" value={from} onChange={(e) => e.target.value && setFrom(e.target.value)} style={{ width: 'auto' }} /></label><label className="row small">{t('إلى', 'To')}<input type="date" value={to} onChange={(e) => e.target.value && setTo(e.target.value)} style={{ width: 'auto' }} /></label></div></div>
      <div className="grid" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))' }}>
        {stat(t('المواعيد', 'Appointments'), d.appointments)}{stat(t('زيارات مكتملة', 'Completed visits'), d.visits)}{stat(t('نسبة الغياب', 'No-show rate'), `${d.noShowRatePct}%`)}{stat(t('ملغيات', 'Cancelled'), d.cancelled)}
        {d.newPatients !== undefined && stat(t('مرضى جدد', 'New patients'), d.newPatients)}{d.revenue !== undefined && stat(t('الإيرادات', 'Revenue'), app.money(d.revenue))}{d.unpaid && stat(t('فواتير مستحقة', 'Unpaid invoices'), `${d.unpaid.count} · ${app.money(d.unpaid.amount)}`)}
      </div>
      <section className="card stack"><h3 style={{ margin: 0 }}>{t('نشاط الأطباء', 'Doctor activity')}</h3>
        {!d.doctors.length ? <p className="muted">{t('لا توجد مواعيد في هذه الفترة.', 'No appointments in this period.')}</p> : <div className="table-wrap"><table><thead><tr><th scope="col">{t('الطبيب', 'Doctor')}</th><th scope="col">{t('المواعيد', 'Appointments')}</th><th scope="col">{t('زيارات', 'Visits')}</th><th scope="col">{t('غياب', 'No-show')}</th><th scope="col">{t('ملغي', 'Cancelled')}</th></tr></thead>
          <tbody>{d.doctors.map((x) => <tr key={x.doctorId}><td>{x.name ?? '—'}</td><td>{x.appointments}</td><td>{x.visits}</td><td>{x.noShow}</td><td>{x.cancelled}</td></tr>)}</tbody></table></div>}</section>
      {d.patientsWithoutFollowUp && <section className="card stack"><div className="row between"><h3 style={{ margin: 0 }}>{t('مرضى بلا متابعة', 'Patients without follow-up')}</h3>
        <label className="row small">{t('آخر زيارة قبل (يوم)', 'Last visit older than (days)')}<select value={days} onChange={(e) => setDays(e.target.value)} style={{ width: 'auto' }}>{['30', '60', '90', '180', '365'].map((x) => <option key={x} value={x}>{x}</option>)}</select></label></div>
        {!d.patientsWithoutFollowUp.length ? <p className="muted">{t('لا يوجد.', 'None.')}</p> : <div className="table-wrap"><table><thead><tr><th scope="col">{t('المريض', 'Patient')}</th><th scope="col">{t('الهاتف', 'Phone')}</th><th scope="col">{t('آخر زيارة', 'Last visit')}</th></tr></thead>
          <tbody>{d.patientsWithoutFollowUp.map((x) => <tr key={x.patientId}><td><Link href={`/app/patient/${x.patientId}`}>{x.name ?? '—'}</Link></td><td className="mono">{x.phone ?? '—'}</td><td className="mono">{x.lastVisit}</td></tr>)}</tbody></table></div>}</section>}
    </>
  );
}
