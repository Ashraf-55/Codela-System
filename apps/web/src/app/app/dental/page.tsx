'use client';
import { Icon } from '@/components/site2/Icon';
import { amountStep, parseAmount } from '@codela/shared/src/money';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { useState } from 'react';
import { api } from '@/lib/api';
import { enumLabel } from '@/lib/i18n';
import { ErrorBox, Loading, useAsync, type Rec } from '@/components/app/AppShell';
import { Attachments } from '@/components/app/Attachments';
import { MsgBox, todayLocal, toneOf, useMed, useMsg } from '@/components/app/medical-ui';

interface Tooth { id: string; tooth: string; condition: string; surfaces?: { surface: string }[]; changedOn?: string; note?: string; createdAt: string }
interface Chart { teeth: Record<string, Tooth>; history: Tooth[] }
const ARCHES = {
  adult: { upper: [[18, 17, 16, 15, 14, 13, 12, 11], [21, 22, 23, 24, 25, 26, 27, 28]], lower: [[48, 47, 46, 45, 44, 43, 42, 41], [31, 32, 33, 34, 35, 36, 37, 38]] },
  child: { upper: [[55, 54, 53, 52, 51], [61, 62, 63, 64, 65]], lower: [[85, 84, 83, 82, 81], [71, 72, 73, 74, 75]] },
};
const COLOR: Record<string, string> = { healthy: 'var(--surface)', caries: '#f8c9c4', filling: '#bcd9f5', crown: '#f5e3a6', root_canal: '#e3c9f0', extracted: '#d8d8d8', implant: '#c4ecd4', missing: '#efefef' };
const NEXT_PROC: Record<string, [string, string, string][]> = { proposed: [['approved', 'اعتماد', 'Approve']], approved: [['in_progress', 'بدء', 'Start'], ['completed', 'اكتمل', 'Done']], in_progress: [['completed', 'اكتمل', 'Done']] };
const NEXT_LAB: Record<string, [string, string, string]> = { draft: ['sent', 'إرسال للمعمل', 'Send to lab'], sent: ['received', 'تم الاستلام', 'Received'], received: ['fitted', 'تم التركيب', 'Fitted'] };

/** Dental unit: tooth chart (adult / child), treatment plan with procedures and sessions, lab orders. */
export default function DentalPage() {
  const { app, t, ev } = useMed(); const { msg, ok, fail, clear } = useMsg(); const sp = useSearchParams();
  const [pid, setPid] = useState(sp.get('patient') ?? ''); const [q, setQ] = useState(''); const [kids, setKids] = useState(false); const [sel, setSel] = useState('');
  const patient = useAsync(() => (pid ? api<Rec>(`/tenant/p/patient/${pid}`).then((r) => r.data) : Promise.resolve(null)), [pid]);
  const found = useAsync(() => (q.trim().length >= 2 ? api<Rec[]>(`/tenant/p/patient?q=${encodeURIComponent(q.trim())}&pageSize=6`).then((r) => r.data) : Promise.resolve([] as Rec[])), [q]);
  const chart = useAsync(() => (pid && app.can('dentalChart.read') ? api<Chart>(`/tenant/medical/dental/chart/${pid}`).then((r) => r.data) : Promise.resolve(null)), [pid]);
  const plans = useAsync(() => (pid && app.can('dentalPlans.read') ? api<Rec[]>(`/tenant/p/dentalPlan?patientId=${pid}&pageSize=50`).then((r) => r.data) : Promise.resolve([] as Rec[])), [pid]);
  const labs = useAsync(() => (pid && app.can('dentalLab.read') ? api<Rec[]>(`/tenant/p/dentalLabOrder?patientId=${pid}&pageSize=50`).then((r) => r.data) : Promise.resolve([] as Rec[])), [pid]);
  const doctors = useAsync(() => (app.can('doctors.read') ? api<Rec[]>('/tenant/p/doctor?pageSize=100&active=true').then((r) => r.data) : Promise.resolve([] as Rec[])), []);
  const services = useAsync(() => (app.can('services.read') ? api<Rec[]>('/tenant/p/service?pageSize=100&active=true').then((r) => r.data) : Promise.resolve([] as Rec[])), []);
  if (!app.can('dentalChart.read') && !app.can('dentalPlans.read')) return <div className="alert warn" role="alert">{t('هذه الشاشة لوحدة الأسنان.', 'This screen is for the dental unit.')}</div>;
  const reloadAll = () => { chart.reload(); plans.reload(); labs.reload(); };
  async function run(fn: () => Promise<unknown>, done: string) { clear(); try { await fn(); ok(done); reloadAll(); } catch (e) { fail(e); } }

  return (
    <>
      <div className="row between"><h1 style={{ fontSize: '1.6rem', margin: 0 }}>{t('وحدة الأسنان', 'Dental unit')}</h1>
        {app.can('services.create') && app.can('specialties.create') && <button className="btn sm" onClick={() => run(async () => { const r = await api<{ services: number }>('/tenant/medical/dental/enable', { method: 'POST' }); void r; services.reload(); }, t('تم تجهيز تخصص الأسنان وخدماته (بأسعار صفر وغير مفعّلة حتى تحدد أسعارك).', 'Dentistry specialty and services prepared (price 0 and switched off until you set your prices).'))}>{t('تجهيز خدمات الأسنان', 'Set up dental services')}</button>}</div>
      <MsgBox msg={msg} />
      <section className="card stack">
        {patient.data ? <div className="row between"><span>{t('المريض:', 'Patient:')} <b>{patient.data.data.name}</b> <span className="muted small">{patient.data.code}</span></span><span className="row"><Link className="btn sm" href={`/app/patient/${pid}`}>{t('ملف المريض', 'Patient file')}</Link><button className="btn sm" onClick={() => { setPid(''); setSel(''); }}>{t('تغيير', 'Change')}</button></span></div> : (
          <><label className="stack small">{t('ابحث عن المريض', 'Find the patient')}<input value={q} onChange={(e) => setQ(e.target.value)} placeholder={t('الاسم أو الهاتف', 'Name or phone')} autoFocus /></label>
            {found.data?.map((p) => <button key={p.id} className="btn" style={{ justifyContent: 'space-between' }} onClick={() => setPid(p.id)}><b>{p.data.name}</b><span className="mono small">{p.data.phone ?? ''}</span></button>)}</>)}
      </section>
      {pid && patient.error && <ErrorBox error={patient.error} retry={patient.reload} />}
      {pid && patient.data && (chart.loading || plans.loading) && <Loading />}

      {pid && chart.data && (
        <section className="card stack">
          <div className="row between"><h3 style={{ margin: 0 }}>{t('رسم الأسنان', 'Tooth chart')}</h3><div className="row"><button className={`btn sm${!kids ? ' primary' : ''}`} aria-pressed={!kids} onClick={() => setKids(false)}>{t('بالغ', 'Adult')}</button><button className={`btn sm${kids ? ' primary' : ''}`} aria-pressed={kids} onClick={() => setKids(true)}>{t('أطفال', 'Child')}</button></div></div>
          <div dir="ltr" className="stack" style={{ alignItems: 'center', overflowX: 'auto' }}>
            {(['upper', 'lower'] as const).map((row) => <div key={row} className="row" style={{ gap: 16, flexWrap: 'nowrap' }}>{ARCHES[kids ? 'child' : 'adult'][row].map((side, i) => <div key={i} className="row" style={{ gap: 4, flexWrap: 'nowrap' }}>{side.map((n) => { const s = chart.data!.teeth[String(n)]; return (
              <button key={n} onClick={() => setSel(String(n))} aria-pressed={sel === String(n)} aria-label={`${t('سن', 'Tooth')} ${n}${s ? ` — ${ev('toothRecord', 'condition', s.condition)}` : ''}`} style={{ width: 38, height: 46, borderRadius: 10, border: sel === String(n) ? '2px solid var(--color-primary)' : '1px solid var(--border)', background: COLOR[s?.condition ?? 'healthy'], color: 'var(--ink, #111)', fontSize: '.75rem', cursor: 'pointer' }}>{n}</button>); })}</div>)}</div>)}
          </div>
          <div className="row small" style={{ gap: 8 }}>{Object.keys(COLOR).map((c) => <span key={c} className="row" style={{ gap: 4 }}><span aria-hidden="true" style={{ width: 12, height: 12, borderRadius: 3, background: COLOR[c], border: '1px solid var(--border)', display: 'inline-block' }} />{ev('toothRecord', 'condition', c)}</span>)}</div>
          {sel && <ToothEditor key={sel} pid={pid} tooth={sel} chart={chart.data} canEdit={app.can('dentalChart.create')} onSaved={() => { ok(t('تم تسجيل حالة السن.', 'Tooth status recorded.')); chart.reload(); }} onError={fail} />}
        </section>
      )}

      {pid && plans.data && app.can('dentalPlans.read') && (
        <section className="stack"><h3 style={{ margin: 0 }}>{t('خطط العلاج', 'Treatment plans')}</h3>
          {app.can('dentalPlans.create') && <NewPlan pid={pid} doctors={doctors.data ?? []} onDone={(m) => { ok(m); plans.reload(); }} onError={fail} />}
          {!plans.data.length ? <p className="muted">{t('لا توجد خطط لهذا المريض.', 'No plans for this patient.')}</p> : plans.data.map((p) => <Plan key={p.id} plan={p} tooth={sel} services={services.data ?? []} run={run} />)}
        </section>
      )}

      {pid && labs.data && app.can('dentalLab.read') && <LabOrders pid={pid} rows={labs.data} doctors={doctors.data ?? []} run={run} tooth={sel} />}
    </>
  );
}

function ToothEditor({ pid, tooth, chart, canEdit, onSaved, onError }: { pid: string; tooth: string; chart: Chart; canEdit: boolean; onSaved: () => void; onError: (e: unknown) => void }) {
  const { app, t, ev } = useMed(); const cur = chart.teeth[tooth]; const [condition, setCondition] = useState(cur?.condition ?? 'healthy'); const [surfaces, setSurfaces] = useState<string[]>(cur?.surfaces?.map((s) => s.surface) ?? []); const [note, setNote] = useState('');
  const conds: string[] = app.entity('toothRecord')?.fields.condition?.values ?? Object.keys(COLOR); const surfs: string[] = app.entity('toothRecord')?.fields.surfaces?.fields?.surface?.values ?? ['occlusal', 'mesial', 'distal', 'buccal', 'lingual'];
  const hist = chart.history.filter((h) => h.tooth === tooth); const latest = [...hist].sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0]; // new images go on the latest entry; all entries' images show together
  async function save() { try { await api('/tenant/p/toothRecord', { method: 'POST', body: { patientId: pid, tooth, condition, surfaces: surfaces.map((surface) => ({ surface })), ...(note.trim() ? { note: note.trim() } : {}) } }); setNote(''); onSaved(); } catch (e) { onError(e); } }
  return (
    <div className="card flat stack"><b>{t('السن', 'Tooth')} {tooth}</b>
      {canEdit && <><div className="grid g2"><label className="stack small">{t('الحالة', 'Condition')}<select value={condition} onChange={(e) => setCondition(e.target.value)}>{conds.map((c) => <option key={c} value={c}>{ev('toothRecord', 'condition', c)}</option>)}</select></label>
        <fieldset className="stack small" style={{ border: 0, padding: 0, margin: 0 }}><legend>{t('الأسطح', 'Surfaces')}</legend><div className="row" style={{ gap: 8 }}>{surfs.map((s) => <label key={s} className="row small" style={{ gap: 4 }}><input type="checkbox" checked={surfaces.includes(s)} onChange={(e) => setSurfaces(e.target.checked ? [...surfaces, s] : surfaces.filter((x) => x !== s))} />{enumLabel(s, app.locale, app.entity('toothRecord')?.fields.surfaces?.fields?.surface as never)}</label>)}</div></fieldset></div>
        <label className="stack small">{t('ملاحظة', 'Note')}<input value={note} onChange={(e) => setNote(e.target.value)} /></label><div><button className="btn primary sm" onClick={save}>{t('تسجيل الحالة الجديدة', 'Record new status')}</button></div></>}
      {hist.length ? <ul className="small" style={{ margin: 0, paddingInlineStart: 18 }}>{hist.map((h) => <li key={h.id}><span className="mono">{h.changedOn ?? h.createdAt.slice(0, 10)}</span> — {ev('toothRecord', 'condition', h.condition)}{h.note ? ` · ${h.note}` : ''}</li>)}</ul> : <p className="muted small">{t('لا يوجد سجل لهذا السن (سليم).', 'No entries for this tooth (healthy).')}</p>}
      {hist.length > 0 && app.can('dentalChart.read') && <Attachments entity="toothRecord" id={latest!.id} ids={hist.map((h) => h.id)} title={`${t('صور وأشعة السن', 'Tooth images & X-rays')} ${tooth}`} />}
    </div>
  );
}

function NewPlan({ pid, doctors, onDone, onError }: { pid: string; doctors: Rec[]; onDone: (m: string) => void; onError: (e: unknown) => void }) {
  const { t } = useMed(); const [title, setTitle] = useState(''); const [doctorId, setDoctorId] = useState('');
  return <div className="row card flat"><input style={{ flex: 1, minWidth: 180 }} value={title} onChange={(e) => setTitle(e.target.value)} placeholder={t('عنوان الخطة الجديدة', 'New plan title')} aria-label={t('عنوان الخطة', 'Plan title')} />
    <select value={doctorId} onChange={(e) => setDoctorId(e.target.value)} style={{ width: 'auto' }} aria-label={t('الطبيب', 'Doctor')}><option value="">{t('الطبيب…', 'Doctor…')}</option>{doctors.map((d) => <option key={d.id} value={d.id}>{d.data.name}</option>)}</select>
    <button className="btn primary" disabled={!title.trim() || !doctorId} onClick={async () => { try { await api('/tenant/p/dentalPlan', { method: 'POST', body: { patientId: pid, doctorId, title: title.trim() } }); setTitle(''); onDone(t('تم إنشاء الخطة.', 'Plan created.')); } catch (e) { onError(e); } }}>{t('إنشاء خطة', 'Create plan')}</button></div>;
}

function Plan({ plan, tooth, services, run }: { plan: Rec; tooth: string; services: Rec[]; run: (fn: () => Promise<unknown>, done: string) => void }) {
  const { app, t, ev } = useMed(); const [open, setOpen] = useState(false); const [svc, setSvc] = useState(''); const [name, setName] = useState(''); const [price, setPrice] = useState(''); const [sessionNo, setSessionNo] = useState('1');
  const [sch, setSch] = useState({ startDate: todayLocal(), startTime: '10:00', everyDays: '7' });
  const procs = useAsync(() => (open ? api<Rec[]>(`/tenant/p/dentalProcedure?planId=${plan.id}&pageSize=100`).then((r) => r.data) : Promise.resolve([] as Rec[])), [open, plan.id, plan.updatedAt]);
  const sess = useAsync(() => (open ? api<Rec[]>(`/tenant/p/dentalSession?planId=${plan.id}&pageSize=100`).then((r) => r.data) : Promise.resolve([] as Rec[])), [open, plan.id, plan.updatedAt]);
  const editable = !['completed', 'cancelled'].includes(plan.data.status);
  const after = (fn: () => Promise<unknown>, done: string) => run(async () => { await fn(); procs.reload(); sess.reload(); }, done);
  return (
    <article className="card stack">
      <div className="row between"><div><b>{plan.code} · {plan.data.title}</b> <span className={`badge ${toneOf(plan.data.status)}`}>{ev('dentalPlan', 'status', plan.data.status)}</span><div className="small muted">{t('التقدير', 'Estimate')}: {app.money(plan.data.estimate ?? 0)} · {t('المنفّذ', 'Done')}: {app.money(plan.data.doneAmount ?? 0)}</div></div>
        <div className="row">{plan.data.status === 'proposed' && app.can('dentalPlans.update') && <button className="btn primary sm" onClick={() => run(() => api(`/tenant/p/dentalPlan/${plan.id}`, { method: 'PATCH', body: { status: 'approved' } }), t('تم اعتماد الخطة.', 'Plan approved.'))}>{t('اعتماد الخطة', 'Approve plan')}</button>}
          {editable && app.can('dentalPlans.update') && plan.data.status !== 'proposed' && <button className="btn sm" onClick={() => { if (window.confirm(t('إلغاء الخطة وإجراءاتها المفتوحة؟', 'Cancel the plan and its open procedures?'))) run(() => api(`/tenant/p/dentalPlan/${plan.id}`, { method: 'PATCH', body: { status: 'cancelled' } }), t('تم إلغاء الخطة.', 'Plan cancelled.')); }}>{t('إلغاء', 'Cancel')}</button>}
          <button className="btn sm" aria-expanded={open} onClick={() => setOpen(!open)}>{open ? t('إخفاء', 'Hide') : t('التفاصيل', 'Details')}</button></div></div>
      {open && <>
        {!procs.data ? <Loading /> : <div className="table-wrap"><table><thead><tr><th scope="col">{t('الإجراء', 'Procedure')}</th><th scope="col">{t('السن', 'Tooth')}</th><th scope="col">{t('الجلسة', 'Session')}</th><th scope="col">{t('السعر', 'Price')}</th><th scope="col">{t('الحالة', 'Status')}</th><th scope="col" /></tr></thead>
          <tbody>{procs.data.map((p) => <tr key={p.id}><td>{p.data.name}</td><td className="mono">{p.data.tooth ?? '—'}</td><td>{p.data.sessionNo}</td><td>{app.money(p.data.price)}</td><td><span className={`badge ${toneOf(p.data.status)}`}>{ev('dentalProcedure', 'status', p.data.status)}</span></td>
            <td><div className="row" style={{ gap: 4 }}>{app.can('dentalPlans.update') && (NEXT_PROC[p.data.status] ?? []).map(([to, ar, en]) => <button key={to} className="btn sm" onClick={() => after(() => api(`/tenant/p/dentalProcedure/${p.id}`, { method: 'PATCH', body: { status: to } }), to === 'completed' ? t('تم الإنجاز وإضافته للفاتورة.', 'Done and added to the invoice.') : t('تم.', 'Done.'))}>{t(ar, en)}</button>)}
              {app.can('dentalPlans.update') && ['proposed', 'approved', 'in_progress'].includes(p.data.status) && <button className="btn sm" onClick={() => after(() => api(`/tenant/p/dentalProcedure/${p.id}`, { method: 'PATCH', body: { status: 'cancelled' } }), t('تم إلغاء الإجراء.', 'Procedure cancelled.'))}>{t('إلغاء', 'Cancel')}</button>}</div></td></tr>)}</tbody></table></div>}
        {editable && app.can('dentalPlans.create') && <div className="card flat stack"><b className="small">{t('إضافة إجراء', 'Add a procedure')}{tooth ? ` — ${t('السن', 'tooth')} ${tooth}` : ''}</b>
          <div className="grid g3"><label className="stack small">{t('الخدمة', 'Service')}<select value={svc} onChange={(e) => setSvc(e.target.value)}><option value="">{t('اسم يدوي', 'Custom name')}</option>{services.map((s) => <option key={s.id} value={s.id}>{s.data.name}</option>)}</select></label>
            {!svc && <><label className="stack small">{t('الاسم', 'Name')}<input value={name} onChange={(e) => setName(e.target.value)} /></label><label className="stack small">{t('السعر', 'Price')}<input type="number" min={0} step={amountStep(app.currency)} value={price} onChange={(e) => setPrice(e.target.value)} /></label></>}
            <label className="stack small">{t('رقم الجلسة', 'Session no.')}<input type="number" min={1} value={sessionNo} onChange={(e) => setSessionNo(e.target.value)} /></label></div>
          <div><button className="btn primary sm" disabled={!svc && !(name.trim() && price !== '')} onClick={() => after(async () => { await api('/tenant/p/dentalProcedure', { method: 'POST', body: { planId: plan.id, ...(tooth ? { tooth } : {}), sessionNo: Number(sessionNo) || 1, ...(svc ? { serviceId: svc } : { name: name.trim(), price: parseAmount(price, app.currency) }) } }); setName(''); setPrice(''); }, t('تمت إضافة الإجراء.', 'Procedure added.'))}>{t('إضافة', 'Add')}</button></div></div>}
        {['approved', 'in_progress'].includes(plan.data.status) && app.can('appointments.create') && app.can('dentalPlans.update') && <div className="card flat stack"><b className="small">{t('حجز جلسات الخطة', 'Book the plan sessions')}</b>
          <div className="grid g3"><label className="stack small">{t('أول جلسة', 'First session')}<input type="date" value={sch.startDate} onChange={(e) => setSch({ ...sch, startDate: e.target.value })} /></label><label className="stack small">{t('الوقت', 'Time')}<input type="time" value={sch.startTime} onChange={(e) => setSch({ ...sch, startTime: e.target.value })} /></label><label className="stack small">{t('كل (يوم)', 'Every (days)')}<input type="number" min={1} max={90} value={sch.everyDays} onChange={(e) => setSch({ ...sch, everyDays: e.target.value })} /></label></div>
          <div><button className="btn primary sm" onClick={() => after(() => api(`/tenant/medical/dental/plans/${plan.id}/schedule-sessions`, { method: 'POST', body: { startDate: sch.startDate, startTime: sch.startTime, everyDays: Number(sch.everyDays) || 7 } }), t('تم حجز الجلسات.', 'Sessions booked.'))}>{t('احجز الجلسات', 'Book sessions')}</button></div></div>}
        {!!sess.data?.length && <p className="small" style={{ margin: 0 }}><b>{t('الجلسات:', 'Sessions:')}</b> {sess.data.map((s) => <Link key={s.id} href={`/app/e/dentalSession/${s.id}`} className="badge" style={{ marginInlineEnd: 4 }} title={t('افتح الجلسة لإضافة صورها وملاحظاتها', 'Open the session to add its images and notes')}>#{s.data.sessionNo} · {s.data.date ?? '—'} · {ev('dentalSession', 'status', s.data.status)} <Icon name="link" size={14} /></Link>)}</p>}
      </>}
    </article>
  );
}

function LabOrders({ pid, rows, doctors, run, tooth }: { pid: string; rows: Rec[]; doctors: Rec[]; run: (fn: () => Promise<unknown>, done: string) => void; tooth: string }) {
  const { app, t, ev } = useMed(); const [f, setF] = useState({ doctorId: '', workType: 'crown', labName: '', dueDate: '' }); const types: string[] = app.entity('dentalLabOrder')?.fields.workType?.values ?? ['crown'];
  return (
    <section className="card stack"><h3 style={{ margin: 0 }}>{t('طلبات معمل الأسنان', 'Dental lab orders')}</h3>
      {rows.length ? <div className="table-wrap"><table><thead><tr><th scope="col">{t('الكود', 'Code')}</th><th scope="col">{t('التركيبة', 'Work')}</th><th scope="col">{t('السن', 'Tooth')}</th><th scope="col">{t('المعمل', 'Lab')}</th><th scope="col">{t('التسليم', 'Due')}</th><th scope="col">{t('الحالة', 'Status')}</th><th scope="col" /></tr></thead>
        <tbody>{rows.map((r) => { const nx = NEXT_LAB[r.data.status]; return <tr key={r.id}><td>{r.code}</td><td>{ev('dentalLabOrder', 'workType', r.data.workType)}</td><td className="mono">{r.data.tooth ?? '—'}</td><td>{r.data.labName}</td><td className="mono">{r.data.dueDate}</td><td><span className={`badge ${toneOf(r.data.status)}`}>{ev('dentalLabOrder', 'status', r.data.status)}</span></td>
          <td>{nx && app.can('dentalLab.update') && <button className="btn sm" onClick={() => run(() => api(`/tenant/p/dentalLabOrder/${r.id}`, { method: 'PATCH', body: { status: nx[0] } }), t('تم التحديث.', 'Updated.'))}>{t(nx[1], nx[2])}</button>}</td></tr>; })}</tbody></table></div> : <p className="muted">{t('لا توجد طلبات معمل.', 'No lab orders.')}</p>}
      {app.can('dentalLab.create') && <div className="card flat stack"><b className="small">{t('طلب تركيبة جديد', 'New lab order')}{tooth ? ` — ${t('السن', 'tooth')} ${tooth}` : ''}</b>
        <div className="grid g2"><label className="stack small">{t('الطبيب', 'Doctor')}<select value={f.doctorId} onChange={(e) => setF({ ...f, doctorId: e.target.value })}><option value="">{t('اختر…', 'Select…')}</option>{doctors.map((d) => <option key={d.id} value={d.id}>{d.data.name}</option>)}</select></label>
          <label className="stack small">{t('نوع التركيبة', 'Work type')}<select value={f.workType} onChange={(e) => setF({ ...f, workType: e.target.value })}>{types.map((x) => <option key={x} value={x}>{ev('dentalLabOrder', 'workType', x)}</option>)}</select></label>
          <label className="stack small">{t('اسم المعمل', 'Lab name')}<input value={f.labName} onChange={(e) => setF({ ...f, labName: e.target.value })} /></label><label className="stack small">{t('تاريخ التسليم', 'Due date')}<input type="date" value={f.dueDate} onChange={(e) => setF({ ...f, dueDate: e.target.value })} /></label></div>
        <div><button className="btn primary sm" disabled={!f.doctorId || !f.labName.trim() || !f.dueDate} onClick={() => run(async () => { await api('/tenant/p/dentalLabOrder', { method: 'POST', body: { patientId: pid, doctorId: f.doctorId, workType: f.workType, labName: f.labName.trim(), dueDate: f.dueDate, ...(tooth ? { tooth } : {}) } }); setF({ ...f, labName: '', dueDate: '' }); }, t('تم إنشاء الطلب.', 'Order created.'))}>{t('إنشاء', 'Create')}</button></div></div>}
    </section>
  );
}
