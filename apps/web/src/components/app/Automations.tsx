'use client';
import { amountStep, minorToNumber, parseAmount } from '@codela/shared/src/money';
import { useEffect, useState, type FormEvent } from 'react';
import { ApiError, api } from '@/lib/api';
import { dateFmt, enumLabel, fieldLabel } from '@/lib/i18n';
import { useApp, useAsync, type EntityMeta, type FieldMeta } from './AppShell';

/* Settings -> Automations (CODELA 2.0 phase 4): the business writes its own "when ... do ..." rules in plain words.
 * The server checks every rule against the product and runs it with the permissions of the person who saved it. */
type Op = 'eq' | 'neq' | 'gt' | 'gte' | 'lt' | 'lte' | 'contains' | 'empty' | 'not_empty';
type Cond = { field: string; op: Op; value?: unknown };
type Val = { value: unknown } | { from: string };
type Action = ({ type: 'delay'; days: number } | { type: 'approval' } | { type: 'ai_note'; prompt: string } | { type: 'notify_team'; title: string; body?: string } | { type: 'notify_customer'; via?: string } | { type: 'set_field'; field: string; value: unknown } | { type: 'create_record'; entity: string; data: Record<string, Val> } | { type: 'send_webhook'; endpointId: string }) & { otherwise?: boolean };
type Hook = { id: string; label: string };
type Trigger = { on: 'created' | 'status_changed' | 'field_matches'; field?: string; from?: string; to?: string };
interface Rule { id: string; name: string; entity: string; trigger: Trigger; conditions: Cond[]; actions: Action[]; enabled: boolean; updatedAt: string }
interface Run { id: string; ruleId: string; entity: string; recordId: string; status: string; depth: number; detail: { error?: { message: string }; missing?: string; actions?: { type: string; code?: string }[] }; createdAt: string }
type Draft = Omit<Rule, 'id' | 'updatedAt'> & { id?: string };

const isStep = (a: Action) => a.type === 'approval' || a.type === 'delay';
const RUN_STATUS: Record<string, [string, string, string]> = { waiting: ['مؤجلة', 'Scheduled', 'warn'], cancelled: ['أُلغيت', 'Cancelled', 'warn'], pending: ['بانتظار الموافقة', 'Waiting for approval', 'warn'], rejected: ['مرفوض', 'Rejected', 'bad'], ok: ['تم', 'Done', 'ok'], failed: ['فشل', 'Failed', 'bad'], skipped_loop: ['تُخطّي (تكرار)', 'Skipped (loop)', 'warn'], skipped_depth: ['تُخطّي (سلسلة طويلة)', 'Skipped (chain too long)', 'warn'], rate_limited: ['تُخطّي (الحد بالساعة)', 'Skipped (hourly limit)', 'warn'], no_permission: ['بلا صلاحية', 'No permission', 'bad'] };
const ACTION_DONE: Record<string, [string, string]> = { notify_team: ['إشعار للفريق', 'Team notified'], notify_customer: ['رسالة للعميل', 'Customer messaged'], set_field: ['تغيير حقل', 'Field set'], create_record: ['سجل جديد', 'Record created'], send_webhook: ['Webhook اتبعت', 'Webhook sent'] };
const OPS: [Op, string, string][] = [['eq', 'يساوي', 'is'], ['neq', 'لا يساوي', 'is not'], ['gt', 'أكبر من', 'is more than'], ['gte', 'أكبر من أو يساوي', 'is at least'], ['lt', 'أصغر من', 'is less than'], ['lte', 'أصغر من أو يساوي', 'is at most'], ['contains', 'يحتوي على', 'contains'], ['empty', 'فاضي', 'is empty'], ['not_empty', 'مش فاضي', 'is not empty']];
const usable = (f: FieldMeta) => f.type !== 'lines' && !f.hidden;
/** Controls inside a sentence row take their own width and wrap on a phone, instead of one full-width box per line. */
const IN = { width: 'auto', flex: '1 1 140px', maxWidth: 320, minWidth: 0 } as const;
const statusFields = (e?: EntityMeta) => Object.entries(e?.fields ?? {}).filter(([, f]) => f.type === 'enum' && !f.hidden);
const mainStatus = (e?: EntityMeta) => { const s = statusFields(e); return (s.find(([k]) => k === 'status') ?? s.find(([k]) => /status|stage/i.test(k)) ?? s[0])?.[0]; };

export function Automations() {
  const app = useApp(); const { locale } = app; const t = (ar: string, en: string) => (locale === 'ar' ? ar : en);
  const rules = useAsync(() => api<Rule[]>('/tenant/automations'), []); const hooks = ((rules.data?.meta as { webhooks?: Hook[] } | undefined)?.webhooks) ?? []; const [draft, setDraft] = useState<Draft | null>(null);
  const [history, setHistory] = useState<string | null>(null); const [vers, setVers] = useState<string | null>(null); const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const entities = app.entities.filter((e) => Object.values(e.fields).some(usable));
  const ent = (k: string) => app.entity(k); const eName = (k: string) => { const e = ent(k); return e ? app.label(e) : k; };
  const fName = (e: EntityMeta | undefined, k: string) => (k === '$code' ? t('الكود', 'Code') : k === '$id' ? t('هذا السجل', 'This record') : fieldLabel(k, locale, e?.fields[k]));
  const vName = (e: EntityMeta | undefined, k: string, v: unknown) => { const f = e?.fields[k]; if (v === undefined || v === null || v === '') return '—'; if (f?.type === 'enum') return enumLabel(String(v), locale, f); if (f?.type === 'bool') return v ? t('نعم', 'Yes') : t('لا', 'No'); if (f?.type === 'money') return app.money(Number(v)); if (f?.type === 'ref') return app.refTitle(f.entity, v); return String(v); };

  /** The rule as one sentence, the way the builder reads. */
  const sentence = (r: Draft) => {
    const e = ent(r.entity); const tr = r.trigger;
    const when = tr.on === 'created' ? t(`لما يتسجّل ${eName(r.entity)} جديد`, `When a new ${eName(r.entity)} is added`)
      : tr.on === 'status_changed' ? t(`لما ${fName(e, tr.field ?? 'status')} في ${eName(r.entity)} يتغيّر${tr.from ? ` من «${vName(e, tr.field ?? 'status', tr.from)}»` : ''}${tr.to ? ` إلى «${vName(e, tr.field ?? 'status', tr.to)}»` : ''}`, `When the ${fName(e, tr.field ?? 'status')} of a ${eName(r.entity)} changes${tr.from ? ` from "${vName(e, tr.field ?? 'status', tr.from)}"` : ''}${tr.to ? ` to "${vName(e, tr.field ?? 'status', tr.to)}"` : ''}`)
      : t(`لما ${eName(r.entity)} يبقى`, `When a ${eName(r.entity)} becomes`);
    const conds = r.conditions.map((c) => `${fName(e, c.field)} ${OPS.find((o) => o[0] === c.op)?.[locale === 'ar' ? 1 : 2] ?? c.op}${c.op === 'empty' || c.op === 'not_empty' ? '' : ` ${vName(e, c.field, c.value)}`}`).join(t(' و', ' and '));
    const say = (list: Action[]) => list.filter((a) => !isStep(a)).map((a) => a.type === 'notify_team' ? t(`ابعت إشعار للفريق «${a.title}»`, `notify the team "${a.title}"`) : a.type === 'notify_customer' ? t('ابعت رسالة للعميل', 'message the customer')
      : a.type === 'set_field' ? t(`خلّي ${fName(e, a.field)} = ${vName(e, a.field, a.value)}`, `set ${fName(e, a.field)} to ${vName(e, a.field, a.value)}`) : a.type === 'ai_note' ? t(`اكتب ملاحظة بالذكاء الاصطناعي «${a.prompt}»`, `write an AI note "${a.prompt}"`) : a.type === 'send_webhook' ? t(`ابعت السجل لـ «${hooks.find((h) => h.id === a.endpointId)?.label ?? 'Webhook'}»`, `send the record to "${hooks.find((h) => h.id === a.endpointId)?.label ?? 'webhook'}"`) : t(`أنشئ ${eName(a.entity)}`, `create a ${eName(a.entity)}`)).join(t('، و', ', and '));
    const acts = say(r.actions.filter((a) => !a.otherwise)); const other = say(r.actions.filter((a) => !!a.otherwise));
    return `${when}${conds ? (tr.on === 'field_matches' ? ` ${conds}` : t(` ولو ${conds}`, ` and ${conds}`)) : ''} ${t('←', '→')} ${acts}${other ? t(` — وإلا ${other}`, ` — otherwise ${other}`) : ''}`;
  };
  const fail = (x: unknown) => setMsg({ ok: false, text: x instanceof ApiError ? x.message : t('حدث خطأ', 'Something went wrong') });
  async function undo(r: Rule) { setMsg(null); try { await api(`/tenant/automations/${r.id}/restore`, { method: 'POST', body: {} }); rules.reload(); setMsg({ ok: true, text: t('رجعت القاعدة لشكلها قبل آخر تعديل.', 'The rule is back to how it was before the last edit.') }); } catch (e) { setMsg({ ok: false, text: (e as Error).message }); } }
  async function toggle(r: Rule) { setMsg(null); try { await api(`/tenant/automations/${r.id}`, { method: 'PATCH', body: { enabled: !r.enabled } }); rules.reload(); } catch (x) { fail(x); } }
  async function remove(r: Rule) { if (!window.confirm(t(`حذف القاعدة «${r.name}»؟ سجل تشغيلها سيبقى.`, `Delete the rule "${r.name}"? Its run history stays.`))) return; setMsg(null); try { await api(`/tenant/automations/${r.id}`, { method: 'DELETE' }); rules.reload(); } catch (x) { fail(x); } }
  const blank = (): Draft => { const e = entities[0]; return { name: '', entity: e?.key ?? '', trigger: { on: 'created' }, conditions: [], actions: [{ type: 'notify_team', title: '' }], enabled: true }; };

  return (
    <section className="card stack" aria-labelledby="auto-sec" id="automations">
      <div className="row between"><h3 id="auto-sec" style={{ margin: 0 }}>{t('الأتمتة: لما يحصل … اعمل …', 'Automations: when … happens, do …')}</h3>
        {!draft && <button type="button" className="btn primary" onClick={() => { setMsg(null); setDraft(blank()); }}>{t('+ قاعدة جديدة', '+ New rule')}</button>}</div>
      <span className="hint">{t('القاعدة بتشتغل لوحدها عند تسجيل سجل أو تغيير حالته، وبصلاحيات الشخص اللي حفظها. أي فشل بيتسجّل في السجل ومش بيلغي الحفظ الأصلي.', 'A rule runs by itself when a record is added or its status changes, with the permissions of the person who saved it. A failure is logged and never undoes the original save.')}</span>
      {msg && <div className={`alert ${msg.ok ? 'ok' : 'error'}`} role={msg.ok ? 'status' : 'alert'}>{msg.text}</div>}
      {draft && <Builder draft={draft} entities={entities} hooks={hooks} sentence={sentence} onCancel={() => setDraft(null)} onSaved={() => { setDraft(null); setMsg({ ok: true, text: t('تم حفظ القاعدة', 'Rule saved') }); rules.reload(); }} />}
      {rules.error ? <div className="alert error" role="alert">{rules.error.message}</div> : !rules.data ? <div className="skeleton" style={{ height: 60 }} />
        : !rules.data.data.length ? <p className="muted">{t('لا توجد قواعد بعد. مثال: لما حالة الطلب تبقى «جاهز» ← ابعت رسالة للعميل.', 'No rules yet. Example: when an order becomes "ready" → message the customer.')}</p>
          : <ul className="stack" style={{ listStyle: 'none', margin: 0, padding: 0 }}>{rules.data.data.map((r) => (
            <li key={r.id} className="card stack" style={{ padding: 12 }} data-testid="automation-rule">
              <div className="row between"><b>{r.name}</b><label className="row" style={{ gap: 6 }}><input type="checkbox" checked={r.enabled} onChange={() => toggle(r)} aria-label={t('تشغيل القاعدة', 'Rule on')} />{r.enabled ? t('شغّالة', 'On') : t('متوقفة', 'Off')}</label></div>
              <span>{sentence(r)}</span>
              <div className="row"><button type="button" className="btn sm" aria-expanded={vers === r.id} onClick={() => setVers(vers === r.id ? null : r.id)}>{t('النسخ السابقة', 'Versions')}</button>
              <button type="button" className="btn sm" onClick={() => undo(r)}>{t('تراجع عن آخر تعديل', 'Undo last edit')}</button>
              <button type="button" className="btn sm" onClick={() => { setMsg(null); setDraft({ ...r }); }}>{t('تعديل', 'Edit')}</button>
                <button type="button" className="btn sm" aria-expanded={history === r.id} onClick={() => setHistory(history === r.id ? null : r.id)}>{t('سجل التشغيل', 'Run history')}</button>
                <button type="button" className="btn sm danger" onClick={() => remove(r)}>{t('حذف', 'Delete')}</button></div>
              {vers === r.id && <Versions ruleId={r.id} sentence={sentence} onRestored={() => rules.reload()} />}
              {history === r.id && <Runs ruleId={r.id} />}
            </li>))}</ul>}
    </section>
  );
}

function Versions({ ruleId, sentence, onRestored }: { ruleId: string; sentence: (r: Draft) => string; onRestored: () => void }) {
  const { locale } = useApp(); const t = (ar: string, en: string) => (locale === 'ar' ? ar : en);
  const res = useAsync(() => api<{ id: string; createdAt: string; rule: Draft }[]>(`/tenant/automations/${ruleId}/versions`), [ruleId]);
  const [err, setErr] = useState('');
  const restore = async (versionId: string) => { setErr(''); try { await api(`/tenant/automations/${ruleId}/restore`, { method: 'POST', body: { versionId } }); res.reload(); onRestored(); } catch (e) { setErr((e as Error).message); } };
  if (res.error) return <div className="alert error" role="alert">{res.error.message}</div>; if (!res.data) return <div className="skeleton" style={{ height: 40 }} />;
  if (!res.data.data.length) return <p className="muted small">{t('لا توجد نسخ سابقة.', 'No earlier versions.')}</p>;
  return (<div className="stack">{err && <div className="alert error" role="alert">{err}</div>}{res.data.data.map((v) => <div key={v.id} className="row between"><span className="small">{dateFmt(v.createdAt, locale, { dateStyle: 'short', timeStyle: 'short' })} — {sentence(v.rule)}</span><button type="button" className="btn sm" onClick={() => restore(v.id)}>{t('استرجاع', 'Restore')}</button></div>)}</div>);
}

function Runs({ ruleId }: { ruleId: string }) {
  const { locale } = useApp(); const t = (ar: string, en: string) => (locale === 'ar' ? ar : en);
  const res = useAsync(() => api<Run[]>(`/tenant/automations/runs?ruleId=${ruleId}`), [ruleId]);
  const [err, setErr] = useState(''); const [busy, setBusy] = useState(false);
  const act = async (id: string, decision: 'retry' | 'approve' | 'reject') => {
    setBusy(true); setErr('');
    try { await api(`/tenant/automations/runs/${id}/${decision}`, { method: 'POST', body: {} }); res.reload(); } catch (e) { setErr((e as Error).message); } finally { setBusy(false); }
  };
  if (res.error) return <div className="alert error" role="alert">{res.error.message}</div>; if (!res.data) return <div className="skeleton" style={{ height: 40 }} />;
  if (!res.data.data.length) return <p className="muted small">{t('لم تشتغل بعد.', 'Has not run yet.')}</p>;
  return (
    <div className="table-wrap">{err && <div className="alert error" role="alert">{err}</div>}<table><thead><tr><th>{t('الوقت', 'Time')}</th><th>{t('النتيجة', 'Result')}</th><th>{t('التفاصيل', 'Details')}</th></tr></thead><tbody>{res.data.data.map((x, i) => { const s = RUN_STATUS[x.status] ?? [x.status, x.status, 'warn'];
      return <tr key={x.id}><td>{dateFmt(x.createdAt, locale, { dateStyle: 'short', timeStyle: 'short' })}</td><td><span className={`badge ${s[2]}`}>{locale === 'ar' ? s[0] : s[1]}</span>{['failed', 'pending'].includes(x.status) && res.data!.data.findIndex((y) => y.recordId === x.recordId) === i && (x.status === 'failed' ? ['retry'] as const : ['approve', 'reject'] as const).map((k) => <button key={k} type="button" className="btn sm" disabled={busy} onClick={() => act(x.id, k)}>{({ retry: t('إعادة المحاولة', 'Retry'), approve: t('موافقة', 'Approve'), reject: t('رفض', 'Reject') })[k]}</button>)}</td>
        <td className="small">{x.detail.error?.message ?? (x.detail.missing ? `${t('ناقص', 'Missing')}: ${x.detail.missing}` : (x.detail.actions ?? []).map((a) => `${(ACTION_DONE[a.type] ?? [a.type, a.type])[locale === 'ar' ? 0 : 1]}${a.code ? ` ${a.code}` : ''}`).join(' · '))}</td></tr>; })}</tbody></table></div>
  );
}

/** One field value input of the right kind (list, yes/no, number, money, date, linked record, text). */
function ValueInput({ field, value, onChange, label }: { field?: FieldMeta; value: unknown; onChange: (v: unknown) => void; label: string }) {
  const app = useApp(); const { locale } = app; const t = (ar: string, en: string) => (locale === 'ar' ? ar : en);
  useEffect(() => { if (field?.type === 'ref') app.ensureRefs([field.entity]); }, [app, field]);
  if (!field) return null;
  if (field.type === 'enum') return <select style={IN} aria-label={label} value={String(value ?? '')} onChange={(e) => onChange(e.target.value)}><option value="">—</option>{(field.values ?? []).map((v) => <option key={v} value={v}>{enumLabel(v, locale, field)}</option>)}</select>;
  if (field.type === 'bool') return <select style={IN} aria-label={label} value={value === true ? '1' : value === false ? '0' : ''} onChange={(e) => onChange(e.target.value === '' ? null : e.target.value === '1')}><option value="">—</option><option value="1">{t('نعم', 'Yes')}</option><option value="0">{t('لا', 'No')}</option></select>;
  if (field.type === 'ref' && field.entity) return <select style={IN} aria-label={label} value={String(value ?? '')} onChange={(e) => onChange(e.target.value)}><option value="">—</option>{app.refOptions(field.entity).map((o) => <option key={o.id} value={o.id}>{o.title}</option>)}</select>;
  if (field.type === 'int') return <input style={IN} aria-label={label} className="ltr" type="number" step={1} value={value === undefined || value === null ? '' : String(value)} onChange={(e) => onChange(e.target.value === '' ? null : Math.round(Number(e.target.value)))} />;
  if (field.type === 'money') return <input style={IN} aria-label={label} className="ltr" type="number" step={amountStep(app.currency)} value={value === undefined || value === null ? '' : String(minorToNumber(Number(value), app.currency))} onChange={(e) => onChange(e.target.value === '' ? null : parseAmount(e.target.value, app.currency))} />;
  const kind = field.type === 'date' ? 'date' : field.type === 'time' ? 'time' : field.type === 'email' ? 'email' : field.type === 'phone' ? 'tel' : 'text';
  return <input style={IN} aria-label={label} type={kind} className={['email', 'tel', 'date', 'time'].includes(kind) ? 'ltr' : undefined} value={String(value ?? '')} onChange={(e) => onChange(e.target.value)} />;
}

function Builder({ draft, entities, hooks, sentence, onCancel, onSaved }: { draft: Draft; entities: EntityMeta[]; hooks: Hook[]; sentence: (d: Draft) => string; onCancel: () => void; onSaved: () => void }) {
  const app = useApp(); const { locale } = app; const t = (ar: string, en: string) => (locale === 'ar' ? ar : en);
  const [d, setD] = useState<Draft>(draft); const [err, setErr] = useState<string | null>(null); const [busy, setBusy] = useState(false);
  const e = app.entity(d.entity); const fields = Object.entries(e?.fields ?? {}).filter(([, f]) => usable(f));
  const fl = (k: string, f?: FieldMeta) => fieldLabel(k, locale, f);
  const set = (p: Partial<Draft>) => setD({ ...d, ...p });
  const setAction = (i: number, a: Action) => set({ actions: d.actions.map((x, j) => (j === i ? a : x)) });
  const setCond = (i: number, c: Cond) => set({ conditions: d.conditions.map((x, j) => (j === i ? c : x)) });
  const sf = statusFields(e);
  async function save(ev: FormEvent) {
    ev.preventDefault(); setErr(null); setBusy(true);
    const body = { name: d.name.trim() || sentence(d).slice(0, 120), entity: d.entity, trigger: d.trigger, conditions: d.conditions, actions: d.actions, enabled: d.enabled };
    try { await api(d.id ? `/tenant/automations/${d.id}` : '/tenant/automations', { method: d.id ? 'PATCH' : 'POST', body }); onSaved(); }
    catch (x) { setErr(x instanceof ApiError ? x.message : t('حدث خطأ', 'Something went wrong')); } finally { setBusy(false); }
  }
  const required = (target?: EntityMeta) => Object.entries(target?.fields ?? {}).filter(([, f]) => f.required && f.default === undefined && !f.readonly && usable(f)).map(([k]) => k);
  return (
    <form className="card stack" onSubmit={save} aria-label={t('منشئ القاعدة', 'Rule builder')} style={{ borderStyle: 'dashed' }}>
      {err && <div className="alert error" role="alert">{err}</div>}
      <fieldset className="stack" style={{ border: 0, padding: 0 }}><legend><b>{t('لما …', 'When …')}</b></legend>
        <div className="row">
          <select style={IN} aria-label={t('نوع السجل', 'Record type')} value={d.entity} onChange={(x) => { const ne = app.entity(x.target.value); set({ entity: x.target.value, trigger: d.trigger.on === 'status_changed' ? { on: 'status_changed', field: mainStatus(ne) } : { on: d.trigger.on }, conditions: [], actions: d.actions.filter((a) => a.type !== 'set_field') }); }}>
            {entities.map((x) => <option key={x.key} value={x.key}>{app.label(x)}</option>)}</select>
          <select style={IN} aria-label={t('الحدث', 'Event')} value={d.trigger.on} onChange={(x) => { const on = x.target.value as Trigger['on']; set({ trigger: on === 'status_changed' ? { on, field: mainStatus(e) } : { on }, conditions: on === 'field_matches' && !d.conditions.length && fields[0] ? [{ field: fields[0][0], op: 'eq' }] : d.conditions }); }}>
            <option value="created">{t('يتسجّل جديد', 'is added')}</option>{sf.length > 0 && <option value="status_changed">{t('تتغيّر حالته', 'changes status')}</option>}<option value="field_matches">{t('يبقى فيه حقل بقيمة معيّنة', 'gets a field value')}</option></select>
          {d.trigger.on === 'status_changed' && <>
            {sf.length > 1 && <select style={IN} aria-label={t('الحقل', 'Field')} value={d.trigger.field} onChange={(x) => set({ trigger: { on: 'status_changed', field: x.target.value } })}>{sf.map(([k, f]) => <option key={k} value={k}>{fl(k, f)}</option>)}</select>}
            <span>{t('من', 'from')}</span><select style={IN} aria-label={t('من حالة', 'From status')} value={d.trigger.from ?? ''} onChange={(x) => set({ trigger: { ...d.trigger, from: x.target.value || undefined } })}><option value="">{t('أي حالة', 'any')}</option>{(e?.fields[d.trigger.field ?? 'status']?.values ?? []).map((v) => <option key={v} value={v}>{enumLabel(v, locale, e?.fields[d.trigger.field ?? 'status'])}</option>)}</select>
            <span>{t('إلى', 'to')}</span><select style={IN} aria-label={t('إلى حالة', 'To status')} value={d.trigger.to ?? ''} onChange={(x) => set({ trigger: { ...d.trigger, to: x.target.value || undefined } })}><option value="">{t('أي حالة', 'any')}</option>{(e?.fields[d.trigger.field ?? 'status']?.values ?? []).map((v) => <option key={v} value={v}>{enumLabel(v, locale, e?.fields[d.trigger.field ?? 'status'])}</option>)}</select></>}
        </div>
        {d.conditions.map((c, i) => (
          <div key={i} className="row" data-testid="automation-condition"><span>{i === 0 && d.trigger.on === 'field_matches' ? '' : t('ولو', 'and if')}</span>
            <select style={IN} aria-label={t('الحقل', 'Field')} value={c.field} onChange={(x) => setCond(i, { field: x.target.value, op: 'eq' })}>{fields.map(([k, f]) => <option key={k} value={k}>{fl(k, f)}</option>)}</select>
            <select style={IN} aria-label={t('المقارنة', 'Comparison')} value={c.op} onChange={(x) => setCond(i, { ...c, op: x.target.value as Op })}>{OPS.filter(([o]) => !['gt', 'gte', 'lt', 'lte'].includes(o) || ['int', 'money', 'date', 'time', 'datetime'].includes(e?.fields[c.field]?.type ?? '')).map(([o, ar, en]) => <option key={o} value={o}>{locale === 'ar' ? ar : en}</option>)}</select>
            {c.op !== 'empty' && c.op !== 'not_empty' && (c.op === 'contains' ? <input style={IN} aria-label={t('القيمة', 'Value')} value={String(c.value ?? '')} onChange={(x) => setCond(i, { ...c, value: x.target.value })} /> : <ValueInput label={t('القيمة', 'Value')} field={e?.fields[c.field]} value={c.value} onChange={(v) => setCond(i, { ...c, value: v })} />)}
            <button type="button" className="btn sm" aria-label={t('إزالة الشرط', 'Remove condition')} onClick={() => set({ conditions: d.conditions.filter((_, j) => j !== i) })}>✕</button></div>))}
        {d.conditions.length < 5 && fields[0] && <div><button type="button" className="btn sm" onClick={() => set({ conditions: [...d.conditions, { field: fields[0][0], op: 'eq' }] })}>{t('+ شرط', '+ Condition')}</button></div>}
      </fieldset>
      <fieldset className="stack" style={{ border: 0, padding: 0 }}><legend><b>{t('اعمل …', 'Do …')}</b></legend>
        {d.actions.map((a, i) => a.type === 'approval' || a.type === 'delay' ? null : (
          <div key={i} className="row" data-testid="automation-action" style={{ alignItems: 'flex-start' }}>
            <select style={IN} aria-label={t('الإجراء', 'Action')} value={a.type} onChange={(x) => { const type = x.target.value as Exclude<Action['type'], 'delay' | 'approval'>; const target = entities.find((y) => !y.noCreate && y.canCreate) ?? entities[0];
              setAction(i, type === 'notify_team' ? { type, title: '' } : type === 'notify_customer' ? { type } : type === 'ai_note' ? { type, prompt: '' } : type === 'set_field' ? { type, field: fields.find(([, f]) => !f.readonly)?.[0] ?? '', value: null } : type === 'send_webhook' ? { type, endpointId: hooks[0]?.id ?? '' } : { type, entity: target.key, data: Object.fromEntries(required(target).map((k) => [k, { value: null }])) }); }}>
              <option value="notify_team">{t('ابعت إشعار للفريق', 'Notify the team')}</option><option value="notify_customer">{t('ابعت رسالة للعميل', 'Message the customer')}</option>
              {!e?.noUpdate && <option value="set_field">{t('غيّر حقل في السجل', 'Set a field on the record')}</option>}<option value="ai_note">{t('اكتب ملاحظة بالذكاء الاصطناعي للفريق', 'AI note for the team')}</option><option value="create_record">{t('أنشئ سجل جديد', 'Create a record')}</option>
              {(hooks.length > 0 || a.type === 'send_webhook') && <option value="send_webhook">{t('ابعت السجل لنظام تاني (Webhook)', 'Send the record to another system (webhook)')}</option>}</select>
            {d.trigger.on !== 'field_matches' && d.conditions.length > 0 && <select style={IN} aria-label={t('متى يتنفذ', 'When')} value={a.otherwise ? 'else' : 'then'} onChange={(x) => setAction(i, { ...a, otherwise: x.target.value === 'else' ? true : undefined })}><option value="then">{t('لو الشرط اتحقق', 'If the condition holds')}</option><option value="else">{t('وإلا', 'Otherwise')}</option></select>}
            {a.type === 'notify_team' && <div className="stack grow" style={{ gap: 6, flex: "1 1 240px", minWidth: 0 }}><input aria-label={t('عنوان الإشعار', 'Notification title')} placeholder={t('مثال: طلب جديد {code}', 'e.g. New order {code}')} value={a.title} onChange={(x) => setAction(i, { ...a, title: x.target.value })} required maxLength={200} />
              <input aria-label={t('نص الإشعار', 'Notification text')} placeholder={t('نص اختياري', 'Optional text')} value={a.body ?? ''} onChange={(x) => setAction(i, { ...a, body: x.target.value })} maxLength={1000} />
              <span className="hint">{t('تقدر تكتب {code} و{title} و{status} وهتتبدل بقيم السجل.', 'You can write {code}, {title} and {status}; they are replaced with the record\'s values.')}</span></div>}
            {a.type === 'ai_note' && <input style={{ flex: '1 1 240px', minWidth: 0 }} aria-label={t('ماذا تريد من الذكاء الاصطناعي', 'What should the AI do')} placeholder={t('مثال: لخّص الطلب وانبّه لأي شيء غريب', 'e.g. Summarise this order and flag anything unusual')} value={a.prompt} onChange={(x) => setAction(i, { ...a, prompt: x.target.value })} required maxLength={500} />}
            {a.type === 'notify_customer' && <div className="stack grow" style={{ gap: 6, flex: "1 1 240px", minWidth: 0 }}><select style={IN} aria-label={t('العميل', 'Customer')} value={a.via ?? ''} onChange={(x) => setAction(i, { type: 'notify_customer', via: x.target.value || undefined })}><option value="">{t('تلقائي (بريد أو هاتف السجل أو العميل المرتبط)', 'Automatic (the record\'s or its linked customer\'s e-mail or phone)')}</option>
              {fields.filter(([, f]) => f.type === 'ref').map(([k, f]) => <option key={k} value={k}>{fl(k, f)}</option>)}</select><span className="hint">{t('رسالة «تحديث الحالة» بالقالب اللي تقدر تعدّله من القوالب، وبتحترم إعدادات الإشعارات فوق.', 'The "status update" message, using the template you can edit, and respecting the notification settings above.')}</span></div>}
            {a.type === 'set_field' && <><select style={IN} aria-label={t('الحقل', 'Field')} value={a.field} onChange={(x) => setAction(i, { ...a, field: x.target.value, value: null })}>{fields.filter(([, f]) => !f.readonly).map(([k, f]) => <option key={k} value={k}>{fl(k, f)}</option>)}</select><span>=</span>
              <ValueInput label={t('القيمة الجديدة', 'New value')} field={e?.fields[a.field]} value={a.value} onChange={(v) => setAction(i, { ...a, value: v })} /></>}
            {a.type === 'send_webhook' && <div className="stack grow" style={{ gap: 6, flex: "1 1 240px", minWidth: 0 }}><select style={IN} aria-label={t('رابط الـWebhook', 'Webhook endpoint')} value={a.endpointId} onChange={(x) => setAction(i, { type: 'send_webhook', endpointId: x.target.value })}>
              {!hooks.some((h) => h.id === a.endpointId) && <option value={a.endpointId}>{t('رابط متوقف أو محذوف', 'A switched-off or deleted endpoint')}</option>}{hooks.map((h) => <option key={h.id} value={h.id}>{h.label}</option>)}</select>
              <span className="hint">{t('بيتبعت حدث «automation.triggered» موقّع، بنفس شكل أحداث السجلات، لرابط من الإعدادات ← المطورين. محتاج صلاحية إدارة المطورين.', 'Sends a signed "automation.triggered" event, shaped like the record events, to an endpoint from Settings → Developers. Needs the developers permission.')}</span></div>}
            {a.type === 'create_record' && <CreateRecord action={a} source={e} entities={entities.filter((x) => !x.noCreate && x.canCreate)} onChange={(na) => setAction(i, na)} required={required} />}
            {d.actions.filter((x) => !isStep(x)).length > 1 && <button type="button" className="btn sm" aria-label={t('إزالة الإجراء', 'Remove action')} onClick={() => set({ actions: d.actions.filter((_, j) => j !== i) })}>✕</button>}
          </div>))}
        <label className="row" style={{ gap: 6 }}><input type="checkbox" checked={d.actions.some((a) => a.type === 'approval')} onChange={(e) => set({ actions: e.target.checked ? [{ type: 'approval' }, ...d.actions.filter((a) => !isStep(a))] : d.actions.filter((a) => !isStep(a)) })} />{t('محتاج موافقة قبل التنفيذ', 'Needs approval before running')}</label>
        <label className="row" style={{ gap: 6 }}>{t('نفّذ بعد (أيام، 0 = فورًا)', 'Run after (days, 0 = now)')}<input style={IN} className="ltr" type="number" min={0} max={365} step={1} value={d.actions.reduce((n, a) => (a.type === 'delay' ? a.days : n), 0)} onChange={(e) => { const days = Math.min(365, Math.max(0, Math.round(Number(e.target.value)))); set({ actions: days ? [{ type: 'delay', days }, ...d.actions.filter((a) => !isStep(a))] : d.actions.filter((a) => a.type !== 'delay') }); }} /></label>
        {d.actions.filter((a) => !isStep(a)).length < 5 && <div><button type="button" className="btn sm" onClick={() => set({ actions: [...d.actions, { type: 'notify_team', title: '' }] })}>{t('+ إجراء', '+ Action')}</button></div>}
      </fieldset>
      <div className="alert" aria-live="polite">{sentence(d)}</div>
      <label className="field">{t('اسم القاعدة (اختياري)', 'Rule name (optional)')}<input value={d.name} onChange={(x) => set({ name: x.target.value })} maxLength={120} /></label>
      <div className="row"><button className="btn primary" disabled={busy}>{t('حفظ القاعدة', 'Save rule')}</button><button type="button" className="btn" onClick={onCancel}>{t('إلغاء', 'Cancel')}</button></div>
    </form>
  );
}

/** "Create a record": the new record's fields, each either a fixed value or copied from the record that triggered the rule. */
function CreateRecord({ action, source, entities, onChange, required }: { action: Extract<Action, { type: 'create_record' }>; source?: EntityMeta; entities: EntityMeta[]; onChange: (a: Action) => void; required: (e?: EntityMeta) => string[] }) {
  const app = useApp(); const { locale } = app; const t = (ar: string, en: string) => (locale === 'ar' ? ar : en);
  const target = app.entity(action.entity); const tf = Object.entries(target?.fields ?? {}).filter(([, f]) => usable(f) && !f.readonly);
  const sources = (f: FieldMeta): [string, string][] => [
    ...(f.type === 'ref' && f.entity === source?.key ? [['$id', t('هذا السجل', 'This record')] as [string, string]] : []),
    ...(['string', 'text'].includes(f.type) ? [['$code', t('كود السجل', 'Record code')] as [string, string]] : []),
    ...Object.entries(source?.fields ?? {}).filter(([, s]) => usable(s) && (s.type === f.type || (['string', 'text'].includes(f.type) && ['string', 'text', 'email', 'phone'].includes(s.type))) && (f.type !== 'ref' || s.entity === f.entity)).map(([k, s]) => [k, fieldLabel(k, locale, s)] as [string, string]),
  ];
  const put = (k: string, v: Val | undefined) => { const data = { ...action.data }; if (v) data[k] = v; else delete data[k]; onChange({ ...action, data }); };
  const req = required(target); const extra = tf.filter(([k]) => !(k in action.data));
  return (
    <div className="stack grow" style={{ gap: 6, flex: "1 1 240px", minWidth: 0 }}>
      <select style={IN} aria-label={t('نوع السجل الجديد', 'New record type')} value={action.entity} onChange={(x) => { const ne = app.entity(x.target.value); onChange({ type: 'create_record', entity: x.target.value, data: Object.fromEntries(required(ne).map((k) => [k, { value: null }])) }); }}>
        {entities.map((x) => <option key={x.key} value={x.key}>{app.label(x)}</option>)}</select>
      {Object.entries(action.data).map(([k, v]) => { const f = target?.fields[k]; if (!f) return null; const src = sources(f);
        return <div key={k} className="row" style={{ gap: 6 }}><span style={{ minWidth: 90 }}>{fieldLabel(k, locale, f)}{req.includes(k) ? ' *' : ''}</span>
          <select style={IN} aria-label={`${fieldLabel(k, locale, f)}: ${t('المصدر', 'source')}`} value={'from' in v ? v.from : ''} onChange={(x) => put(k, x.target.value ? { from: x.target.value } : { value: null })}><option value="">{t('قيمة ثابتة', 'Fixed value')}</option>{src.map(([s, l]) => <option key={s} value={s}>{t('من: ', 'From: ')}{l}</option>)}</select>
          {!('from' in v) && <ValueInput label={fieldLabel(k, locale, f)} field={f} value={v.value} onChange={(nv) => put(k, { value: nv })} />}
          {!req.includes(k) && <button type="button" className="btn sm" aria-label={t('إزالة الحقل', 'Remove field')} onClick={() => put(k, undefined)}>✕</button>}</div>; })}
      {extra.length > 0 && <select style={IN} aria-label={t('إضافة حقل', 'Add a field')} value="" onChange={(x) => x.target.value && put(x.target.value, { value: null })}><option value="">{t('+ حقل آخر', '+ Another field')}</option>{extra.map(([k, f]) => <option key={k} value={k}>{fieldLabel(k, locale, f)}</option>)}</select>}
    </div>
  );
}
