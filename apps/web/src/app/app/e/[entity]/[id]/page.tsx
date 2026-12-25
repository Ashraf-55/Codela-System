'use client';
import { Icon } from '@/components/site2/Icon';
import { intlTag } from '@codela/shared/src/locales';
import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { ApiError, api } from '@/lib/api';
import { enumLabel, fieldLabel } from '@/lib/i18n';
import { Cell } from '@/components/app/Cells';
import { EntityForm } from '@/components/app/EntityForm';
import { Attachments } from '@/components/app/Attachments';
import { EmployeeRecord } from '@/components/app/EmployeeRecord';
import { RouteStrip, type RouteRow } from '@/components/app/RouteStrip';
import { ConvertRequest } from '@/components/app/ConvertRequest';
import { Settlement } from '@/components/app/Settlement';
import { InvoicePay } from '@/components/app/InvoicePay';
import { VisitInvoice } from '@/components/app/VisitInvoice';
import { SegmentAudience } from '@/components/app/SegmentAudience';
import { Steps, orderSteps } from '@/components/Steps';
import { ErrorBox, Loading, useApp, useAsync, type Rec } from '@/components/app/AppShell';
import { useI18n } from '@/components/Providers';

/** Status changes that do something beyond the label (send, receive, cancel) read as the action, with a confirmation where it cannot be undone: [ar, en, primary, confirm]. */
const ACTIONS: Record<string, [string, string, boolean, [string, string]?]> = {
  'campaign:sent': ['أرسل الحملة الآن', 'Send the campaign now', true, ['ستُرسل الرسالة لكل عملاء الشريحة الذين يقبلون العروض، ولا يمكن التراجع. هل تريد المتابعة؟', 'The message goes to every customer in the segment who accepts offers, and cannot be undone. Continue?']],
  'purchaseOrder:ordered': ['أُرسل الطلب للمورد', 'Mark as ordered', true],
  'purchaseOrder:received': ['استلم البضاعة وأضفها للمخزون', 'Receive into stock', true, ['ستُضاف كل البنود إلى مخزون الفرع وتتحدث التكلفة. هل تريد المتابعة؟', 'Every line is added to the branch stock and the cost is updated. Continue?']],
  'purchaseOrder:cancelled': ['إلغاء أمر الشراء', 'Cancel the order', false],
  'membership:cancelled': ['إلغاء العضوية', 'Cancel the membership', false, ['إلغاء العضوية يوقف خصمها على الحجوزات القادمة. هل تريد المتابعة؟', 'Cancelling stops its discount on future bookings. Continue?']],
};

/** Business records with a printable page (invoice, payment receipt, contract). */
const ROUTE_SHOWS = ['currentHubId', 'nextLineId', 'destBranchId'];
const STORE_ORDER_HIDES = ['status', 'manualPay', 'placedDay']; // the status is on top with the steps; placedDay repeats placedAt
const SETTLEMENT_SHOWS = ['codTotal', 'feesTotal', 'returnsTotal', 'payable', 'preparedBy', 'reviewedBy', 'approvedBy', 'paidBy']; // the settlement panel shows the sum and who did each step
const PRINTABLE: Record<string, string> = { invoice: 'invoice', payment: 'receipt', contract: 'contract' };

export default function RecordPage() {
  const { entity, id } = useParams<{ entity: string; id: string }>(); const router = useRouter(); const app = useApp(); const { t, locale } = useI18n(); const def = app.entity(entity);
  const [editing, setEditing] = useState(false); const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const res = useAsync(() => api<Rec>(`/tenant/p/${entity}/${id}`), [entity, id]);
  const who = useAsync(() => (def?.partyRole ? api<{ roles: string[]; links: { entityType: string; recordId: string }[] } | null>(`/tenant/parties/of/${entity}/${id}`) : Promise.resolve({ data: null })), [entity, id]);
  useEffect(() => { app.ensureRefs(Object.values(def?.fields ?? {}).flatMap((f) => [f.entity, ...Object.values(f.fields ?? {}).map((sf) => sf.entity)])); }, [def, app]); // line items name their refs too (payroll employees, invoice products)
  if (!def) return <div className="alert error">404</div>;
  if (res.error) return <ErrorBox error={res.error} retry={res.reload} />;
  if (!res.data) return <Loading />;
  const rec = res.data.data; const stateKey = ['status', 'stage'].find((k) => def.fields[k]?.type === 'enum'); const stateField = stateKey ? def.fields[stateKey] : undefined;
  const related = app.entities.filter((o) => o.key !== entity && o.inMenu !== false && Object.values(o.fields).some((f) => f.type === 'ref' && f.entity === entity)); // screens kept only for older records are not offered
  async function move(value: string) { setMsg(null); try { await api(`/tenant/p/${entity}/${id}`, { method: 'PATCH', body: { [stateKey!]: value } }); setMsg({ ok: true, text: t('saved') }); res.reload(); } catch (e) { setMsg({ ok: false, text: (e as ApiError).message }); } }
  async function remove() { if (!window.confirm(t('confirmDelete'))) return; try { await api(`/tenant/p/${entity}/${id}`, { method: 'DELETE' }); router.push(`/app/e/${entity}`); } catch (e) { setMsg({ ok: false, text: (e as ApiError).message }); } }
  const readOnlyKeys = Object.entries(def.fields).filter(([, f]) => f.readonly);
  // the priced lines the server works out (names, line totals) replace the lines as typed, instead of showing the same items twice
  // a finished record (a paid invoice, a final payroll) is locked by the server: no edit or status buttons that could only fail
  const locked = !!def.lockedWhen && def.lockedWhen.values.includes(String(rec.data[def.lockedWhen.field]));
  const inRoute = entity === 'shipment' && Array.isArray(rec.data.route) && (rec.data.route as unknown[]).length > 0; // the route strip already shows the hub, next line and delivery branch
  const refShown = new Set(Object.entries(def.fields).filter(([k, f]) => f.type === 'ref' && rec.data[k]).map(([k, f]) => app.refTitle(f.entity, rec.data[k]))); // a text copy of a linked record's name (a city filled from its area) is not shown twice
  const visitBill = entity === 'appointment' && app.me.tenant.productSlug === 'booking' && (['arrived', 'in_progress', 'completed', 'no_show'].includes(String(rec.data.status)) || Number(rec.data.cancelFee ?? 0) > 0); // the visit's invoice shows the prices and payments
  const payPanel = entity === 'invoice' && !!app.entity('payment')?.fields.invoiceId && app.can('payments.read'); // the pay panel shows the total, what is paid and what is left
  const priced = Object.entries(def.fields).find(([k, f]) => f.type === 'lines' && f.readonly && Array.isArray(rec.data[k]) && (rec.data[k] as unknown[]).length)?.[0];
  return (
    <>
      <div className="row between"><div><Link href={`/app/e/${entity}`} className="small">← {app.label(def)}</Link><h1 style={{ fontSize: '1.6rem', margin: 0 }}>{app.recTitle(def, rec)}</h1></div>
        <div className="row">{app.me.tenant.productSlug === 'business' && PRINTABLE[entity] && <a className="btn" href={`/api/v1/tenant/business/${PRINTABLE[entity]}/${id}?lang=${locale}`} target="_blank" rel="noreferrer"><Icon name="printer" size={16} /> {locale === 'ar' ? 'طباعة' : 'Print'}</a>}{def.canUpdate && !def.noUpdate && !locked && <button className="btn" onClick={() => setEditing((e) => !e)}>{editing ? t('cancel') : t('edit')}</button>}{def.canDelete && !def.noDelete && <button className="btn danger" onClick={remove}>{t('delete')}</button>}</div></div>
      {msg && <div className={`alert ${msg.ok ? 'ok' : 'error'}`} role="alert">{msg.text}</div>}
      {who.data?.data && who.data.data.links.length > 1 && <div className="alert info" role="status">{locale === 'ar' ? 'هذا الشخص مسجّل أيضًا كـ: ' : 'This person is also registered as: '}{who.data.data.links.filter((l) => !(l.entityType === entity && l.recordId === id) && app.entity(l.entityType)).map((l) => <Link key={l.recordId} className="badge" style={{ marginInlineEnd: 6 }} href={`/app/e/${l.entityType}/${l.recordId}`}>{app.label(app.entity(l.entityType)!)}</Link>)}</div>}
      {stateKey && stateField && def.canUpdate && !def.noUpdate && (
        <div className="card flat"><div className="row"><b>{fieldLabel(stateKey, locale, stateField)}:</b><Cell field={stateField} value={rec.data[stateKey]} /><span className="grow" />{locked && <span className="muted small"><Icon name="lock" size={16} /> {locale === 'ar' ? 'مُقفل — لا يمكن تعديله بعد الآن' : 'Locked — it can no longer be changed'}</span>}
          {!locked && (def.flow ? def.flow[String(rec.data[stateKey])] ?? [] : stateField.values!).filter((v) => v !== rec.data[stateKey] && (def.canApprove || !def.approvalValues?.includes(v))).map((v) => { const act = ACTIONS[`${entity}:${v}`]; return <button key={v} className={`btn sm${act?.[2] ? ' primary' : ''}`} onClick={() => { if (!act?.[3] || confirm(locale === 'ar' ? act[3][0] : act[3][1])) void move(v); }}>{act ? (locale === 'ar' ? act[0] : act[1]) : enumLabel(v, locale, stateField)}</button>; })}</div></div>)}
      {entity === 'merchantSettlement' && !editing && <Settlement id={String(id)} data={rec.data} />}
      {app.me.tenant.productSlug === 'ecommerce' && entity === 'order' && !editing && !['cancelled', 'returned'].includes(String(rec.data.status)) && <div className="card"><Steps label={locale === 'ar' ? 'مراحل الطلب' : 'Order stages'} steps={orderSteps(String(rec.data.status), !!rec.data.manualPay, locale === 'ar')} /></div>}
      {editing ? <div className="card"><EntityForm def={def} record={rec} onSaved={() => { setEditing(false); setMsg({ ok: true, text: t('saved') }); res.reload(); }} /></div> : (
        <div className="card"><dl className="dl">
          {rec.code && <><dt>{t('code')}</dt><dd className="mono">{rec.code}</dd></>}
          {Object.entries(def.fields).filter(([k, f]) => !f.hidden || (!!rec.data[k] && !rec.data[`${k}Id`])).filter(([k, f]) => !(f.type === 'string' && typeof rec.data[k] === 'string' && refShown.has(rec.data[k] as string))).filter(([k]) => !(inRoute && ROUTE_SHOWS.includes(k)) && !(entity === 'merchantSettlement' && SETTLEMENT_SHOWS.includes(k)) && !(k === stateKey && def.canUpdate && !def.noUpdate) && !(payPanel && ['total', 'paidAmount'].includes(k)) && !(visitBill && (['items', 'grossPrice', 'discount', 'memberDiscount', 'price', 'paidAmount', 'refundedAmount', 'cancelFee', 'depositDue'].includes(k) || rec.data[k] === undefined || rec.data[k] === null || rec.data[k] === '' || rec.data[k] === false)) && !(entity === 'order' && app.me.tenant.productSlug === 'ecommerce' && (STORE_ORDER_HIDES.includes(k) || (k === 'reservedUntil' && !rec.data[k])))).filter(([k, f]) => !(priced && f.type === 'lines' && k !== priced)).map(([k, f]) => /* an older field still shows while its replacement is empty */ <div key={k} style={{ display: 'contents' }}><dt>{fieldLabel(k, locale, f)}</dt><dd>{entity === 'shipment' && k === 'route' ? <RouteStrip rows={(rec.data.route as RouteRow[] | undefined) ?? []} currentHubId={rec.data.currentHubId as string | undefined} destBranchId={rec.data.destBranchId as string | undefined} moving={rec.data.status === 'in_transit'} /> : <Cell field={f} value={rec.data[k]} name={k} />}</dd></div>)}
          <dt>{t('createdAt')}</dt><dd className="mono">{new Date(rec.createdAt).toLocaleString(intlTag(locale, 'date'))}</dd></dl>
          {readOnlyKeys.length > 0 && <p className="muted small">{locale === 'ar' ? 'الحقول المحسوبة تُدار بواسطة النظام.' : 'Computed fields are managed by the system.'}</p>}</div>)}
      {entity === 'patient' && app.me.tenant.productSlug === 'medical' && !editing && <div className="card flat row between"><span>{locale === 'ar' ? 'الزيارات والملاحظات والروشتات والفواتير والمستندات والأسنان في ملف واحد.' : 'Visits, notes, prescriptions, invoices, documents and dental in one file.'}</span><Link className="btn primary" href={`/app/patient/${id}`}><Icon name="file" size={16} /> {locale === 'ar' ? 'ملف المريض' : 'Patient file'}</Link></div>}
      {payPanel && !editing && <InvoicePay invoice={rec} onChanged={res.reload} />}
      {visitBill && !editing && <VisitInvoice visit={rec} />}
      {entity === 'customerSegment' && app.can('campaigns.read') && !editing && <SegmentAudience segmentId={String(id)} />}
      {entity === 'campaign' && rec.data.status === 'draft' && rec.data.segmentId && !editing && <SegmentAudience segmentId={String(rec.data.segmentId)} message={String(rec.data.message ?? '')} />}
      {app.me.tenant.productSlug === 'business' && entity === 'employee' && !editing && <EmployeeRecord id={String(id)} />}
      {entity === 'shippingRequest' && rec.data.status === 'new' && app.entity('shipment')?.canCreate && !editing && <ConvertRequest id={String(id)} />}
      {entity === 'project' && app.me.tenant.productSlug === 'construction' && !editing && <div className="card flat row between"><span>{locale === 'ar' ? 'الإنجاز والميزانية والعقد والمستخلصات ومقاولو الباطن وصور الموقع في شاشة واحدة.' : 'Progress, budget, contract, claims, subcontractors and site photos on one screen.'}</span><Link className="btn primary" href={`/app/projects?id=${id}`}><Icon name="hammer" size={16} /> {locale === 'ar' ? 'لوحة المشروع' : 'Project cockpit'}</Link></div>}
      {entity === 'property' && rec.data.status === 'held' && app.can('holds.read') && !editing && <HoldNote propertyId={String(id)} />}
      {entity === 'quoteRequest' && !rec.data.quotationId && ['new', 'contacted'].includes(String(rec.data.status)) && app.entity('quotation')?.canCreate && !editing && <ConvertRequest id={String(id)} to="quotation" />}
      {related.length > 0 && <div className="card flat"><h3>{locale === 'ar' ? 'سجلات مرتبطة' : 'Related'}</h3><div className="row">{related.map((o) => { const k = Object.entries(o.fields).find(([, f]) => f.type === 'ref' && f.entity === entity)![0]; return (
        <span key={o.key} className="row" style={{ gap: 6 }}>{o.filterable.includes(k) && <Link className="btn sm" href={`/app/e/${o.key}?${k}=${id}`}>{app.label(o)}</Link>}{o.canCreate && !o.noCreate && <Link className="btn sm primary" href={`/app/e/${o.key}/new?${k}=${id}`}>+ {app.label(o)}</Link>}</span>); })}</div></div>}
      <Attachments entity={entity} id={id} />
    </>
  );
}

/** Estate: on a held unit, who holds it and until when (the hold ends by itself at that time). */
function HoldNote({ propertyId }: { propertyId: string }) {
  const app = useApp(); const t = (ar: string, en: string) => (app.locale === 'ar' ? ar : en);
  const res = useAsync(() => api<Rec[]>(`/tenant/p/unitHold?propertyId=${propertyId}&status=active&pageSize=1`).then((r) => r.data[0] ?? null), [propertyId]);
  useEffect(() => { app.ensureRefs(['client']); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const h = res.data; if (!h) return null;
  return <div className="alert info row between" role="status" data-testid="hold-note"><span><Icon name="lock" size={16} /> {t('محجوز مؤقتًا للعميل ', 'Held for ')}<b>{app.refTitle('client', h.data.clientId)}</b> {t('حتى ', 'until ')}<b className="mono">{String(h.data.expiresAt).slice(0, 16).replace('T', ' ')}</b></span><Link className="btn sm" href={`/app/e/unitHold/${h.id}`}>{h.code ?? t('الحجز', 'Hold')}</Link></div>;
}
