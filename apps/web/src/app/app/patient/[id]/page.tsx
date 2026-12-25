'use client';
import { Icon } from '@/components/site2/Icon';
import { amountStep, parseAmount } from '@codela/shared/src/money';
import Link from 'next/link';
import { useParams, useRouter, useSearchParams } from 'next/navigation';
import { useState, type ReactNode } from 'react';
import { api } from '@/lib/api';
import { Attachments } from '@/components/app/Attachments';
import { Cell } from '@/components/app/Cells';
import { ErrorBox, Loading, useAsync, type Rec } from '@/components/app/AppShell';
import { MsgBox, toneOf, useMed, useMsg } from '@/components/app/medical-ui';

type Row = { id: string; code: string | null; data: Record<string, any>; createdAt: string };
interface File {
  patient: Row; overview: { nextAppointment: Row | null; lastVisit: Row | null; openCases: number; insuranceCompany: string | null; policyNo: string | null; outstanding: number | null };
  history?: Row[]; visits?: Row[]; notes?: Row[]; cases?: Row[]; invoices?: Row[]; payments?: Row[]; messages?: { id: string; channel: string; template: string; status: string; createdAt: string }[];
  orders: { prescriptions?: Row[]; labs?: Row[]; imaging?: Row[] }; dental: { plans?: Row[]; labOrders?: Row[] };
}
const TABS = ['overview', 'visit', 'history', 'visits', 'notes', 'cases', 'invoices', 'payments', 'documents', 'messages', 'dental'] as const;
type Tab = (typeof TABS)[number];

/** One patient, everything in tabs: overview, the visit in progress (note + orders), history, visits, notes, cases, invoices, payments, documents, messages, dental. */
export default function PatientFilePage() {
  const { id } = useParams<{ id: string }>(); const sp = useSearchParams(); const router = useRouter(); const { app, t, ev } = useMed(); const { msg, ok, fail, clear } = useMsg();
  const tab = (TABS.includes(sp.get('tab') as Tab) ? sp.get('tab') : 'overview') as Tab; const apptId = sp.get('appointment') ?? '';
  const file = useAsync(() => api<File>(`/tenant/medical/patients/${id}/file`).then((r) => r.data), [id]);
  if (file.error) return <ErrorBox error={file.error} retry={file.reload} />; if (!file.data) return <Loading />;
  const f = file.data; const p = f.patient.data;
  const go = (x: Tab) => router.replace(`/app/patient/${id}?tab=${x}${x === 'visit' && apptId ? `&appointment=${apptId}` : ''}`);
  const labels: Record<Tab, [string, string]> = { overview: ['نظرة عامة', 'Overview'], visit: ['الكشف الحالي', 'Current visit'], history: ['تاريخ مرضي', 'Medical history'], visits: ['زيارات', 'Visits'], notes: ['ملاحظات', 'Notes'], cases: ['حالات', 'Cases'], invoices: ['فواتير', 'Invoices'], payments: ['مدفوعات', 'Payments'], documents: ['مستندات', 'Documents'], messages: ['مراسلات', 'Messages'], dental: ['أسنان', 'Dental'] };
  const visible = TABS.filter((x) => (x === 'overview' || x === 'documents') || (x === 'visit' ? !!f.notes && app.can('records.create') : x === 'dental' ? !!(f.dental.plans || app.can('dentalChart.read')) : x === 'messages' ? !!f.messages?.length || app.can('patients.update') : !!(f as any)[x]));
  async function run(fn: () => Promise<unknown>, done: string) { clear(); try { await fn(); ok(done); file.reload(); } catch (e) { fail(e); } }
  const money = (n: unknown) => app.money(Number(n ?? 0));
  const Table = ({ rows, cols, empty }: { rows: Row[]; cols: [string, (r: Row) => ReactNode][]; empty: string }) => !rows.length ? <p className="muted">{empty}</p> : (
    <div className="table-wrap"><table><thead><tr>{cols.map(([h]) => <th key={h} scope="col">{h}</th>)}</tr></thead><tbody>{rows.map((r) => <tr key={r.id}>{cols.map(([h, fn]) => <td key={h}>{fn(r)}</td>)}</tr>)}</tbody></table></div>);
  const link = (e: string, r: Row) => <Link href={`/app/e/${e}/${r.id}`}>{r.code ?? r.id.slice(0, 6)}</Link>;

  return (
    <>
      <div className="row between"><div><h1 style={{ fontSize: '1.6rem', margin: 0 }}>{p.name}</h1><p className="muted small" style={{ margin: 0 }}>{[f.patient.code, p.phone, p.birthDate && `${t('ميلاد', 'Born')} ${p.birthDate}`, p.gender && ev('patient', 'gender', p.gender)].filter(Boolean).join(' · ')}</p></div>
        <div className="row">{app.can('patients.update') && <Link className="btn" href={`/app/e/patient/${id}`}>{t('تعديل البيانات', 'Edit details')}</Link>}{app.can('appointments.create') && <Link className="btn primary" href="/app/book">{t('+ موعد', '+ Appointment')}</Link>}</div></div>
      <div className="tabs" role="tablist" aria-label={t('أقسام الملف', 'File sections')}>{visible.map((x) => <button key={x} role="tab" aria-selected={tab === x} className={tab === x ? 'active' : ''} onClick={() => go(x)}>{t(...labels[x])}</button>)}</div>
      <MsgBox msg={msg} />

      {tab === 'overview' && (
        <div className="grid g3">
          <section className="card stack"><h3 style={{ margin: 0 }}>{t('الموعد القادم', 'Next appointment')}</h3>{f.overview.nextAppointment ? <p style={{ margin: 0 }}><b className="mono">{f.overview.nextAppointment.data.date} {f.overview.nextAppointment.data.startTime}</b><br /><span className="muted small">{app.refTitle('doctor', f.overview.nextAppointment.data.doctorId)}</span></p> : <p className="muted">—</p>}{app.can('appointments.create') && <Link className="btn sm" style={{ alignSelf: 'start' }} href={`/app/calendar?recurring=1&patientId=${f.patient.id}`}><Icon name="refresh" size={16} /> {t('مواعيد متكررة', 'Repeating appointments')}</Link>}</section>
          <section className="card stack"><h3 style={{ margin: 0 }}>{t('آخر زيارة', 'Last visit')}</h3>{f.overview.lastVisit ? <p style={{ margin: 0 }} className="mono">{f.overview.lastVisit.data.date}</p> : <p className="muted">—</p>}</section>
          <section className="card stack"><h3 style={{ margin: 0 }}>{t('حالات مفتوحة', 'Open cases')}</h3><p style={{ margin: 0 }}><b>{f.overview.openCases}</b></p></section>
          {f.overview.outstanding !== null && <section className="card stack"><h3 style={{ margin: 0 }}>{t('المستحق', 'Outstanding')}</h3><p style={{ margin: 0 }}><b>{money(f.overview.outstanding)}</b></p></section>}
          {f.overview.insuranceCompany && <section className="card stack"><h3 style={{ margin: 0 }}>{t('التأمين', 'Insurance')}</h3><p style={{ margin: 0 }}>{f.overview.insuranceCompany}<br /><span className="muted small mono">{f.overview.policyNo}</span></p></section>}
          {p.notes && <section className="card stack"><h3 style={{ margin: 0 }}>{t('ملاحظات', 'Notes')}</h3><p style={{ margin: 0 }}>{p.notes}</p></section>}
        </div>
      )}

      {tab === 'visit' && f.notes && <VisitPanel file={f} apptId={apptId} done={file.reload} />}

      {tab === 'history' && f.history && (<>
        <Table rows={f.history} empty={t('لا يوجد تاريخ مرضي.', 'No medical history yet.')} cols={[[t('النوع', 'Type'), (r) => ev('medicalHistory', 'type', r.data.type)], [t('الوصف', 'Description'), (r) => r.data.description], [t('منذ', 'Since'), (r) => <Cell field={undefined} value={r.data.since} />]]} />
        {app.can('records.create') && <HistoryForm patientId={id} onSaved={() => file.reload()} />}
      </>)}

      {tab === 'visits' && f.visits && <Table rows={f.visits} empty={t('لا توجد زيارات.', 'No visits yet.')} cols={[[t('الكود', 'Code'), (r) => link('appointment', r)], [t('التاريخ', 'Date'), (r) => <span className="mono">{r.data.date} {r.data.startTime}</span>], [t('الطبيب', 'Doctor'), (r) => app.refTitle('doctor', r.data.doctorId)],
        [t('الحالة', 'Status'), (r) => <span className={`badge ${toneOf(r.data.status)}`}>{ev('appointment', 'status', r.data.status)}</span>],
        [t('إجراءات', 'Actions'), (r) => app.can('invoices.create') && !['cancelled', 'no_show'].includes(r.data.status) ? <button className="btn sm" onClick={() => run(() => api(`/tenant/medical/appointments/${r.id}/invoice`, { method: 'POST' }), t('تم تجهيز الفاتورة.', 'Invoice ready.'))}>{t('فاتورة', 'Invoice')}</button> : null]]} />}

      {tab === 'notes' && f.notes && <Table rows={f.notes} empty={t('لا توجد ملاحظات.', 'No notes yet.')} cols={[[t('التاريخ', 'Date'), (r) => <span className="mono">{r.data.visitDate}</span>], [t('الشكوى', 'Complaint'), (r) => r.data.complaint], [t('التشخيص', 'Diagnosis'), (r) => r.data.diagnosis ?? '—'],
        [t('الحالة', 'Status'), (r) => <span className={`badge ${r.data.status === 'final' ? 'ok' : 'warn'}`}>{ev('medicalRecord', 'status', r.data.status ?? 'final')}</span>], ['', (r) => link('medicalRecord', r)]]} />}

      {tab === 'cases' && f.cases && (<>
        <Table rows={f.cases} empty={t('لا توجد حالات علاجية.', 'No treatment cases.')} cols={[[t('الكود', 'Code'), (r) => link('treatmentCase', r)], [t('العنوان', 'Title'), (r) => r.data.title], [t('الحالة', 'Status'), (r) => <span className={`badge ${r.data.status === 'open' ? 'info' : ''}`}>{ev('treatmentCase', 'status', r.data.status)}</span>],
          [t('إجراءات', 'Actions'), (r) => app.can('cases.update') ? <button className="btn sm" onClick={() => run(() => api(`/tenant/p/treatmentCase/${r.id}`, { method: 'PATCH', body: { status: r.data.status === 'open' ? 'closed' : 'open' } }), r.data.status === 'open' ? t('تم إغلاق الحالة.', 'Case closed.') : t('تمت إعادة فتح الحالة.', 'Case reopened.'))}>{r.data.status === 'open' ? t('إغلاق', 'Close') : t('إعادة فتح', 'Reopen')}</button> : null]]} />
        {app.can('cases.create') && <CaseForm patientId={id} onSaved={() => file.reload()} />}
      </>)}

      {tab === 'invoices' && f.invoices && <Table rows={f.invoices} empty={t('لا توجد فواتير.', 'No invoices.')} cols={[[t('الكود', 'Code'), (r) => link('invoice', r)], [t('الإجمالي', 'Total'), (r) => money(r.data.total)], [t('المدفوع', 'Paid'), (r) => money(r.data.paidAmount)], [t('الحالة', 'Status'), (r) => <span className={`badge ${toneOf(r.data.status)}`}>{ev('invoice', 'status', r.data.status)}</span>],
        [t('إجراءات', 'Actions'), (r) => <InvoiceActions inv={r} patient={f.patient} run={run} />]]} />}

      {tab === 'payments' && f.payments && <Table rows={f.payments} empty={t('لا توجد مدفوعات.', 'No payments.')} cols={[[t('الكود', 'Code'), (r) => r.code], [t('المبلغ', 'Amount'), (r) => money(r.data.amount)], [t('الطريقة', 'Method'), (r) => ev('payment', 'method', r.data.method)], [t('التاريخ', 'Date'), (r) => <Cell value={r.data.paidAt} />]]} />}

      {tab === 'documents' && <section className="card"><Attachments entity="patient" id={id} /></section>}

      {tab === 'messages' && <Table rows={(f.messages ?? []).map((m) => ({ id: m.id, code: null, createdAt: m.createdAt, data: m }))} empty={t('لا توجد رسائل مرسلة لهذا المريض.', 'No messages sent to this patient.')} cols={[[t('القناة', 'Channel'), (r) => r.data.channel], [t('النوع', 'Template'), (r) => r.data.template], [t('الحالة', 'Status'), (r) => r.data.status], [t('الوقت', 'Time'), (r) => <Cell value={r.createdAt} />]]} />}

      {tab === 'dental' && <section className="card stack"><p>{t('رسم الأسنان وخطة العلاج لهذا المريض:', 'Dental chart and treatment plan for this patient:')}</p><Link className="btn primary" href={`/app/dental?patient=${id}`}>{t('فتح وحدة الأسنان', 'Open the dental unit')}</Link>
        {f.dental.plans && <Table rows={f.dental.plans} empty={t('لا توجد خطط أسنان.', 'No dental plans.')} cols={[[t('الكود', 'Code'), (r) => link('dentalPlan', r)], [t('العنوان', 'Title'), (r) => r.data.title], [t('الحالة', 'Status'), (r) => <span className={`badge ${toneOf(r.data.status)}`}>{ev('dentalPlan', 'status', r.data.status)}</span>], [t('التكلفة', 'Cost'), (r) => money(r.data.estimate)]]} />}</section>}
    </>
  );
}

function HistoryForm({ patientId, onSaved }: { patientId: string; onSaved: () => void }) {
  const { t, ev, app } = useMed(); const { msg, ok, fail, clear } = useMsg(); const [type, setType] = useState('allergy'); const [description, setDescription] = useState('');
  const values: string[] = app.entity('medicalHistory')?.fields.type?.values ?? ['allergy', 'chronic', 'surgery', 'medication', 'family'];
  async function save() { clear(); try { await api('/tenant/p/medicalHistory', { method: 'POST', body: { patientId, type, description: description.trim() } }); setDescription(''); ok(t('تمت الإضافة.', 'Added.')); onSaved(); } catch (e) { fail(e); } }
  return <section className="card stack"><h3 style={{ margin: 0 }}>{t('إضافة للتاريخ المرضي', 'Add to history')}</h3><MsgBox msg={msg} /><div className="grid g2"><label className="stack small">{t('النوع', 'Type')}<select value={type} onChange={(e) => setType(e.target.value)}>{values.map((v) => <option key={v} value={v}>{ev('medicalHistory', 'type', v)}</option>)}</select></label>
    <label className="stack small">{t('الوصف', 'Description')}<input value={description} onChange={(e) => setDescription(e.target.value)} /></label></div><div><button className="btn primary" disabled={!description.trim()} onClick={save}>{t('إضافة', 'Add')}</button></div></section>;
}
function CaseForm({ patientId, onSaved }: { patientId: string; onSaved: () => void }) {
  const { t } = useMed(); const { msg, ok, fail, clear } = useMsg(); const [title, setTitle] = useState('');
  async function save() { clear(); try { await api('/tenant/p/treatmentCase', { method: 'POST', body: { patientId, title: title.trim() } }); setTitle(''); ok(t('تم فتح الحالة.', 'Case opened.')); onSaved(); } catch (e) { fail(e); } }
  return <section className="card stack"><h3 style={{ margin: 0 }}>{t('فتح حالة علاجية', 'Open a treatment case')}</h3><MsgBox msg={msg} /><div className="row"><input style={{ flex: 1, minWidth: 200 }} value={title} onChange={(e) => setTitle(e.target.value)} placeholder={t('مثال: ألم أسفل الظهر', 'e.g. Lower back pain')} aria-label={t('عنوان الحالة', 'Case title')} /><button className="btn primary" disabled={!title.trim()} onClick={save}>{t('فتح', 'Open')}</button></div></section>;
}
function InvoiceActions({ inv, patient, run }: { inv: Row; patient: Row; run: (fn: () => Promise<unknown>, done: string) => void }) {
  const { app, t } = useMed(); const [pay, setPay] = useState(''); const [method, setMethod] = useState('cash'); const open = ['issued', 'partially_paid'].includes(inv.data.status); const due = Number(inv.data.total) - Number(inv.data.paidAmount ?? 0);
  return <div className="row" style={{ gap: 6 }}>
    {inv.data.status === 'draft' && app.can('invoices.update') && <button className="btn sm primary" onClick={() => run(() => api(`/tenant/p/invoice/${inv.id}`, { method: 'PATCH', body: { status: 'issued' } }), t('تم إصدار الفاتورة.', 'Invoice issued.'))}>{t('إصدار', 'Issue')}</button>}
    {open && app.can('payments.create') && <><input type="number" min={0} step={amountStep(app.currency)} value={pay} onChange={(e) => setPay(e.target.value)} placeholder={app.money(due)} aria-label={t('مبلغ الدفع', 'Payment amount')} style={{ width: 110 }} />
      <select value={method} onChange={(e) => setMethod(e.target.value)} style={{ width: 'auto' }} aria-label={t('طريقة الدفع', 'Method')}>{['cash', 'card', 'transfer'].map((m) => <option key={m} value={m}>{t({ cash: 'نقدًا', card: 'بطاقة', transfer: 'تحويل' }[m]!, m)}</option>)}</select>
      <button className="btn sm" disabled={!(Number(pay) > 0)} onClick={() => run(() => api('/tenant/p/payment', { method: 'POST', body: { invoiceId: inv.id, amount: parseAmount(pay, app.currency), method } }), t('تم تسجيل الدفعة.', 'Payment recorded.'))}>{t('دفع', 'Pay')}</button></>}
    {open && patient.data.insuranceCompanyId && app.can('insuranceClaims.create') && <button className="btn sm" onClick={() => run(() => api('/tenant/p/insuranceClaim', { method: 'POST', body: { invoiceId: inv.id, companyId: patient.data.insuranceCompanyId, ...(patient.data.policyNo ? { policyNo: patient.data.policyNo } : {}) } }), t('تم رفع مطالبة التأمين.', 'Insurance claim filed.'))}>{t('مطالبة تأمين', 'Insurance claim')}</button>}
  </div>;
}

/** The visit in progress: the doctor's note (draft -> final, from a template) and the orders of this visit (prescription, lab, imaging). */
function VisitPanel({ file, apptId, done }: { file: File; apptId: string; done: () => void }) {
  const { app, t } = useMed(); const { msg, ok, fail, clear } = useMsg(); const pid = file.patient.id;
  const appts = (file.visits ?? []).filter((v) => ['arrived', 'in_progress'].includes(v.data.status) || v.id === apptId); const appt = appts.find((v) => v.id === apptId) ?? appts[0];
  const existing = appt ? (file.notes ?? []).find((n) => n.data.appointmentId === appt.id) : undefined;
  const tplId = useAsync(async () => { const ty = appt?.data.appointmentTypeId && app.can('appointmentTypes.read') ? (await api<Rec>(`/tenant/p/appointmentType/${appt.data.appointmentTypeId}`)).data : null; return ty?.data.noteTemplateId as string | undefined; }, [appt?.id]);
  const templates = useAsync(() => (app.can('noteTemplates.read') ? api<Rec[]>('/tenant/p/noteTemplate?pageSize=100&active=true').then((r) => r.data) : Promise.resolve([] as Rec[])), []);
  const [tpl, setTpl] = useState(''); const [complaint, setComplaint] = useState(existing?.data.complaint ?? ''); const [diagnosis, setDiagnosis] = useState(existing?.data.diagnosis ?? ''); const [treatment, setTreatment] = useState(existing?.data.treatment ?? '');
  const [secs, setSecs] = useState<Record<string, string>>(Object.fromEntries(((existing?.data.sections as { title: string; text: string }[]) ?? []).map((s) => [s.title, s.text])));
  const chosen = templates.data?.find((x) => x.id === (tpl || existing?.data.templateId || tplId.data)); // The note already has fixed boxes for complaint, diagnosis and treatment; a template section with the same name would show the same box twice, so it is left out.
  const FIXED = new Set(['الشكوى', 'التشخيص', 'العلاج', 'complaint', 'diagnosis', 'treatment']);
  const sections: string[] = chosen ? (chosen.data.sections as { title: string }[]).map((s) => s.title).filter((x) => !FIXED.has(x.trim().toLowerCase())) : [];
  const locked = existing?.data.status === 'final';
  if (!appt) return <div className="alert info" role="status">{t('لا يوجد موعد جارٍ لهذا المريض. ابدأ الكشف من شاشة «اليوم».', 'There is no visit in progress for this patient. Start it from the "Today" screen.')} <Link href="/app/today">{t('اليوم', 'Today')}</Link></div>;

  async function save(final: boolean) {
    clear();
    try {
      const body = { complaint: complaint.trim(), diagnosis: diagnosis.trim() || undefined, treatment: treatment.trim() || undefined, ...(chosen ? { templateId: chosen.id } : {}), sections: sections.map((s) => ({ title: s, text: secs[s] ?? '' })).filter((s) => s.text.trim()), ...(final ? { status: 'final' } : {}) };
      if (existing) await api(`/tenant/p/medicalRecord/${existing.id}`, { method: 'PATCH', body });
      else await api('/tenant/p/medicalRecord', { method: 'POST', body: { ...body, patientId: pid, doctorId: appt!.data.doctorId, appointmentId: appt!.id, visitDate: appt!.data.date, ...(appt!.data.caseId ? { caseId: appt!.data.caseId } : {}), status: final ? 'final' : 'draft' } });
      ok(final ? t('تم اعتماد الملاحظة نهائيًا.', 'Note finalised.') : t('تم حفظ المسودة.', 'Draft saved.')); done();
    } catch (e) { fail(e); }
  }
  return (
    <div className="stack">
      <MsgBox msg={msg} />
      <section className="card stack">
        <div className="row between"><h3 style={{ margin: 0 }}>{t('ملاحظة الكشف', 'Visit note')} <span className="badge">{appt.code}</span></h3>{existing && <span className={`badge ${locked ? 'ok' : 'warn'}`}>{locked ? t('نهائية', 'Final') : t('مسودة', 'Draft')}</span>}</div>
        {!!templates.data?.length && !locked && <label className="stack small">{t('قالب الملاحظات', 'Note template')}<select value={tpl || existing?.data.templateId || tplId.data || ''} onChange={(e) => setTpl(e.target.value)}><option value="">{t('بدون قالب', 'No template')}</option>{templates.data.map((x) => <option key={x.id} value={x.id}>{x.data.name}</option>)}</select></label>}
        <label className="stack small">{t('الشكوى', 'Complaint')}<textarea rows={2} value={complaint} disabled={locked} onChange={(e) => setComplaint(e.target.value)} /></label>
        {sections.map((s) => <label key={s} className="stack small">{s}<textarea rows={2} value={secs[s] ?? ''} disabled={locked} onChange={(e) => setSecs({ ...secs, [s]: e.target.value })} /></label>)}
        <div className="grid g2"><label className="stack small">{t('التشخيص', 'Diagnosis')}<textarea rows={2} value={diagnosis} disabled={locked} onChange={(e) => setDiagnosis(e.target.value)} /></label><label className="stack small">{t('العلاج', 'Treatment')}<textarea rows={2} value={treatment} disabled={locked} onChange={(e) => setTreatment(e.target.value)} /></label></div>
        {!locked && <div className="row"><button className="btn" disabled={!complaint.trim()} onClick={() => save(false)}>{t('حفظ مسودة', 'Save draft')}</button><button className="btn primary" disabled={!complaint.trim()} onClick={() => save(true)}>{t('اعتماد نهائي', 'Finalise')}</button></div>}
        {locked && <p className="small muted">{t('الملاحظة النهائية مقفولة ولا تُعدَّل.', 'A finalised note is locked and cannot be edited.')}</p>}
      </section>
      <Orders file={file} doctorId={appt.data.doctorId} done={done} />
    </div>
  );
}

/** Orders of the visit: prescription, lab request, imaging request — created for this patient and doctor without leaving the visit. */
function Orders({ file, doctorId, done }: { file: File; doctorId: string; done: () => void }) {
  const { app, t, ev } = useMed(); const { msg, ok, fail, clear } = useMsg(); const pid = file.patient.id;
  const [rx, setRx] = useState([{ drug: '', dose: '', frequency: '', days: '' }]); const [lab, setLab] = useState(''); const [img, setImg] = useState({ modality: 'xray', bodyPart: '' });
  const tests = useAsync(() => (app.can('labTests.read') ? api<Rec[]>('/tenant/p/labTest?pageSize=100').then((r) => r.data) : Promise.resolve([] as Rec[])), []);
  const modalities: string[] = app.entity('imagingRequest')?.fields.modality?.values ?? ['xray', 'ct', 'mri', 'ultrasound', 'other'];
  async function go(fn: () => Promise<unknown>, text: string) { clear(); try { await fn(); ok(text); done(); } catch (e) { fail(e); } }
  const rows = (list: Row[] | undefined, e: string, f: string) => list?.length ? <ul className="small" style={{ margin: 0, paddingInlineStart: 18 }}>{list.slice(0, 5).map((r) => <li key={r.id}>{r.code} · {r.data[f] ?? ''} {r.data.status ? <span className="badge">{ev(e, 'status', r.data.status)}</span> : null}</li>)}</ul> : null;
  return (
    <section className="card stack"><h3 style={{ margin: 0 }}>{t('أوامر الزيارة', 'Visit orders')}</h3><MsgBox msg={msg} />
      <div className="grid g3" style={{ alignItems: 'start' }}>
        {app.can('prescriptions.create') && <div className="stack card flat"><b>{t('روشتة', 'Prescription')}</b>
          {rx.map((r, i) => <div key={i} className="stack"><input placeholder={t('الدواء', 'Drug')} aria-label={t('الدواء', 'Drug')} value={r.drug} onChange={(e) => setRx(rx.map((x, k) => (k === i ? { ...x, drug: e.target.value } : x)))} />
            <div className="row" style={{ gap: 6 }}><input placeholder={t('الجرعة', 'Dose')} aria-label={t('الجرعة', 'Dose')} style={{ flex: 1, minWidth: 70 }} value={r.dose} onChange={(e) => setRx(rx.map((x, k) => (k === i ? { ...x, dose: e.target.value } : x)))} /><input placeholder={t('أيام', 'Days')} aria-label={t('أيام', 'Days')} type="number" min={1} style={{ width: 70 }} value={r.days} onChange={(e) => setRx(rx.map((x, k) => (k === i ? { ...x, days: e.target.value } : x)))} /></div></div>)}
          <div className="row"><button className="btn sm" onClick={() => setRx([...rx, { drug: '', dose: '', frequency: '', days: '' }])}>{t('+ دواء', '+ Drug')}</button>
            <button className="btn primary sm" disabled={!rx.some((r) => r.drug.trim())} onClick={() => go(async () => { await api('/tenant/p/prescription', { method: 'POST', body: { patientId: pid, doctorId, items: rx.filter((r) => r.drug.trim()).map((r) => ({ drug: r.drug.trim(), ...(r.dose.trim() ? { dose: r.dose.trim() } : {}), ...(r.days ? { days: Number(r.days) } : {}) })) } }); setRx([{ drug: '', dose: '', frequency: '', days: '' }]); }, t('تم إنشاء الروشتة.', 'Prescription created.'))}>{t('إنشاء', 'Create')}</button></div>{rows(file.orders.prescriptions, 'prescription', 'notes')}</div>}
        {app.can('labs.create') && <div className="stack card flat"><b>{t('طلب تحليل', 'Lab request')}</b>
          {tests.data?.length ? <select value={lab} onChange={(e) => setLab(e.target.value)} aria-label={t('التحليل', 'Test')}><option value="">{t('اختر…', 'Select…')}</option>{tests.data.map((x) => <option key={x.id} value={x.id}>{x.data.name}</option>)}</select> : <p className="muted small">{t('أضف تحاليل إلى الكتالوج أولًا.', 'Add tests to the catalogue first.')}</p>}
          <button className="btn primary sm" disabled={!lab} onClick={() => go(async () => { const x = tests.data!.find((z) => z.id === lab)!; await api('/tenant/p/labRequest', { method: 'POST', body: { patientId: pid, doctorId, test: x.data.name, testId: x.id } }); setLab(''); }, t('تم طلب التحليل.', 'Lab test requested.'))}>{t('طلب', 'Request')}</button>{rows(file.orders.labs, 'labRequest', 'test')}</div>}
        {app.can('imaging.create') && <div className="stack card flat"><b>{t('طلب أشعة', 'Imaging request')}</b>
          <select value={img.modality} onChange={(e) => setImg({ ...img, modality: e.target.value })} aria-label={t('نوع الأشعة', 'Modality')}>{modalities.map((m) => <option key={m} value={m}>{ev('imagingRequest', 'modality', m)}</option>)}</select>
          <input placeholder={t('المنطقة المفحوصة', 'Body part')} aria-label={t('المنطقة المفحوصة', 'Body part')} value={img.bodyPart} onChange={(e) => setImg({ ...img, bodyPart: e.target.value })} />
          <button className="btn primary sm" disabled={!img.bodyPart.trim()} onClick={() => go(async () => { await api('/tenant/p/imagingRequest', { method: 'POST', body: { patientId: pid, doctorId, modality: img.modality, bodyPart: img.bodyPart.trim() } }); setImg({ ...img, bodyPart: '' }); }, t('تم طلب الأشعة.', 'Imaging requested.'))}>{t('طلب', 'Request')}</button>{rows(file.orders.imaging, 'imagingRequest', 'bodyPart')}</div>}
      </div>
    </section>
  );
}
