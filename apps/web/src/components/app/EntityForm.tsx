'use client';
import { LocationRefField } from './LocationCascade';
import { IconPicker } from '@/components/site2/IconPicker';
import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { fromMinor, toMinor } from '@codela/shared/src/money';
import { ApiError, api, uploadFile } from '@/lib/api';
import { enumLabel, fieldLabel } from '@/lib/i18n';
import { useI18n } from '../Providers';
import { useApp, type EntityMeta, type FieldMeta, type Rec } from './AppShell';
import { AddressField } from './AddressField';
import { MapPickerField, osmEmbed, osmLink } from './MapPickerField';

// the four map fields describe one place: the form shows one map and fills all four from the clicked point (plan 3.2)
const MAP_KEYS = ['lat', 'lng', 'mapUrl', 'mapEmbedUrl'];
const BASIC_MAX = 6;

type Raw = any;
const toRaw = (f: FieldMeta, v: unknown, currency: string): Raw => {
  if (v === null || v === undefined) return f.type === 'bool' ? false : f.type === 'lines' ? [] : '';
  if (f.type === 'money') return fromMinor(Number(v), currency);
  if (f.type === 'datetime') return String(v).slice(0, 16);
  if (f.type === 'lines') return (v as Record<string, unknown>[]).map((r) => Object.fromEntries(Object.entries(f.fields ?? {}).map(([k, sf]) => [k, toRaw(sf, r[k], currency)])));
  return f.type === 'int' ? String(v) : v;
};
function fromRaw(f: FieldMeta, v: Raw, currency: string): unknown {
  if (f.type === 'bool') return !!v;
  if (f.type === 'lines') return (v as Record<string, Raw>[]).map((r) => Object.fromEntries(Object.entries(f.fields ?? {}).filter(([k]) => r[k] !== '' && r[k] !== undefined).map(([k, sf]) => [k, fromRaw(sf, r[k], currency)]))).filter((r) => Object.keys(r).length);
  if (v === '' || v === undefined || v === null) return undefined;
  if (f.type === 'int') { const n = Number(v); if (!Number.isFinite(n)) throw new Error('number'); return n; }
  if (f.type === 'money') return toMinor(String(v), currency);
  if (f.type === 'datetime') return new Date(String(v)).toISOString();
  return typeof v === 'string' ? v.trim() : v;
}
const inputType = (t: string) => ({ email: 'email', phone: 'tel', url: 'url', date: 'date', time: 'time', datetime: 'datetime-local', int: 'text', money: 'text' } as Record<string, string>)[t] ?? 'text';

/** Fields that hold a picture get an upload button: a photo, an image, a logo, or the url of a row in a photos / images list. */
const isImageField = (k: string, id: string) => /^(image|imageUrl|photoUrl|logoUrl|coverUrl)$/.test(k) || (k === 'url' && /^(images|photos|gallery)-/.test(id));
export function EntityForm({ def, record, prefill, onSaved }: { def: EntityMeta; record?: Rec; prefill?: Record<string, string>; onSaved: (r: Rec) => void }) {
  const { t, locale } = useI18n(); const app = useApp(); const fields = useMemo(() => Object.entries(def.fields).filter(([k, f]) => !f.readonly && !f.hidden && !f.auto && !(def.flow && !record && k === 'status')), [def, record]); // a record with a fixed flow always starts at its first step: no status to pick when adding
  const init = useMemo(() => Object.fromEntries(fields.map(([k, f]) => [k, record ? toRaw(f, record.data[k], app.currency) : prefill?.[k] ?? (f.default !== undefined ? toRaw(f, f.default, app.currency) : f.type === 'bool' ? false : f.type === 'lines' ? [] : '')])), [fields, record, prefill, app.currency]);
  const [dups, setDups] = useState<{ id: string; name: string; phone: string | null; roles: string[] }[]>([]); const [roleLabels, setRoleLabels] = useState<Record<string, [string, string]>>({}); const [confirmDup, setConfirmDup] = useState(false);
  const [vals, setVals] = useState<Record<string, Raw>>(init); const [errs, setErrs] = useState<Record<string, string[]>>({}); const [msg, setMsg] = useState(''); const [busy, setBusy] = useState(false);
  useEffect(() => { app.ensureRefs(fields.flatMap(([, f]) => [f.entity, ...Object.values(f.fields ?? {}).map((s) => s.entity)])); }, [fields, app]);
  const set = (k: string, v: Raw) => setVals((p) => ({ ...p, [k]: v }));
  const hasMap = !!def.fields.lat && !!def.fields.lng;
  const shown = fields.filter(([k]) => !(hasMap && MAP_KEYS.includes(k)));
  // plan 4.3: the essentials first (required fields, then the first few optional ones), everything else behind "more details"
  const { basic, more } = useMemo(() => { const b = shown.filter(([, f]) => f.required || f.essential); const rest: typeof shown = [];
    for (const e of shown) { if (b.includes(e)) continue; if (b.length < BASIC_MAX && e[1].type !== 'text' && e[1].type !== 'lines') b.push(e); else rest.push(e); }
    const order = new Map(shown.map(([k], i) => [k, i] as const)); b.sort((x, y) => order.get(x[0])! - order.get(y[0])!); return { basic: b, more: rest }; }, [shown]);
  const moreHasValue = more.some(([k, f]) => { const v = vals[k]; return f.type === 'bool' ? false : Array.isArray(v) ? v.length > 0 : v !== '' && v !== undefined && v !== null; }) && !!record;
  const moreHasError = more.some(([k]) => Object.keys(errs).some((e) => e === k || e.startsWith(k + '.')));
  async function checkDup() {
    if (!def.partyRole || record) return; const phone = String(vals.phone ?? '').trim(); const email = String(vals.email ?? '').trim();
    if (!phone && !email) { setDups([]); return; }
    try { const r = await api<{ id: string; name: string; phone: string | null; roles: string[] }[]>(`/tenant/parties/match?phone=${encodeURIComponent(phone)}&email=${encodeURIComponent(email)}`); setDups(r.data); setRoleLabels((r.meta as { roles?: Record<string, [string, string]> } | undefined)?.roles ?? {}); } catch { setDups([]); }
  }

  async function submit(e: FormEvent) {
    e.preventDefault(); setBusy(true); setErrs({}); setMsg('');
    try {
      const body: Record<string, unknown> = {};
      for (const [k, f] of fields) {
        let v: unknown; try { v = fromRaw(f, vals[k], app.currency); } catch { setErrs({ [k]: [fieldLabel(k, locale, f) + (locale === 'ar' ? ': قيمة غير صالحة' : ': invalid')] }); setBusy(false); return; }
        if (record) { const before = fromRaw(f, init[k], app.currency); if (JSON.stringify(v) === JSON.stringify(before)) continue; body[k] = v === undefined ? null : v; } else if (v !== undefined) body[k] = v;
      }
      // a hidden link handed over in the address (e.g. the shipping request a shipment comes from) is sent as is: the form does not show it, but it is part of what was asked
      if (!record) for (const [k, v] of Object.entries(prefill ?? {})) if (def.fields[k]?.hidden && v !== undefined && v !== '' && !(k in body)) body[k] = v;
      if (record && !Object.keys(body).length) { setMsg(t('saved')); setBusy(false); return; }
      const r = await api<Rec>(record ? `/tenant/p/${def.key}/${record.id}` : `/tenant/p/${def.key}?dupCheck=1${confirmDup ? '&force=1' : ''}`, { method: record ? 'PATCH' : 'POST', body }); onSaved(r.data);
    } catch (x) { const a = x as ApiError & { fieldMessages?: Record<string, { ar: string; en: string }> }; const fm = a.fieldMessages; if (a.code === 'DUPLICATE_CONTACT') { setConfirmDup(true); setMsg(a.message); setBusy(false); void checkDup(); return; } const fe: Record<string, string[]> = fm ? Object.fromEntries(Object.entries(fm).map(([k, m]) => [k, [m[locale]]])) : a.fields ?? {}; setErrs(fe);
      // "fix the highlighted fields" only when one of the form's own fields is marked; otherwise the rule's own message says what is wrong
      const marked = Object.keys(fe).some((e) => fields.some(([k]) => e === k || e.startsWith(`${k}.`))); setMsg(a.code === 'VALIDATION_ERROR' && marked ? (locale === 'ar' ? 'تأكد من الحقول المميّزة ثم أعد المحاولة' : 'Please fix the highlighted fields') : a.message); setBusy(false); }
  }
  const control = (k: string, f: FieldMeta, v: Raw, on: (v: Raw) => void, id: string) => {
    if (f.type === 'bool') return <input id={id} type="checkbox" checked={!!v} onChange={(e) => on(e.target.checked)} />;
    if (f.type === 'enum') return <select id={id} value={v ?? ''} onChange={(e) => on(e.target.value)}><option value="">{t('select')}</option>{f.values!.map((o) => <option key={o} value={o}>{enumLabel(o, locale, f)}</option>)}</select>;
    if (f.type === 'ref' && f.entity === 'location' && app.entity('location')?.fields.governorate) return <LocationRefField value={String(v ?? '')} onChange={(x) => on(x)} locale={locale} govField={app.entity('location')?.fields.governorate} idPrefix={id} />;
    if (f.type === 'ref') return <select id={id} value={v ?? ''} onChange={(e) => on(e.target.value)}><option value="">{t('select')}</option>{app.refOptions(f.entity!).map((o) => <option key={o.id} value={o.id}>{o.title}</option>)}</select>;
    if (f.type === 'text') return <textarea id={id} value={v ?? ''} onChange={(e) => on(e.target.value)} />;
    if (k === 'icon' && f.type === 'string') return <IconPicker value={String(v ?? '') || undefined} onChange={(key) => on(key)} locale={locale === 'ar' ? 'ar' : 'en'} label={fieldLabel(k, locale, f)} />;
    if (f.type === 'url' && isImageField(k, id)) return ( // image: paste an https URL or upload a file (stored as a public file path, so type=text rather than type=url)
      <span className="row"><input id={id} type="text" className="ltr" value={v ?? ''} onChange={(e) => on(e.target.value)} />
        <label className="btn sm">{locale === 'ar' ? 'رفع صورة' : 'Upload image'}<input type="file" hidden accept="image/png,image/jpeg,image/webp,image/gif" onChange={async (e) => { const file = e.target.files?.[0]; e.target.value = ''; if (!file) return; try { const r = await uploadFile('product', file); on(r.url); } catch (x) { setMsg((x as ApiError).message); } }} /></label></span>
    );
    return <input id={id} type={inputType(f.type)} inputMode={f.type === 'int' || f.type === 'money' ? 'decimal' : undefined} className={['email', 'phone', 'url', 'money', 'int', 'date', 'time', 'datetime'].includes(f.type) ? 'ltr' : undefined} value={v ?? ''} onChange={(e) => on(e.target.value)} onBlur={k === 'phone' || k === 'email' ? () => void checkDup() : undefined} />;
  };
  const renderField = ([k, f]: [string, FieldMeta]) => {
    if (k === 'address' && f.type === 'string' && !f.contactOf) return <AddressField key={k} value={String(vals[k] ?? '')} onChange={(v) => set(k, v)} error={errs[k]} />;
    if (f.type === 'lines') return (
          <fieldset key={k} className="card flat" style={{ gridColumn: '1 / -1' }}><legend>{fieldLabel(k, locale, f)}</legend>
            <div className="stack">{(vals[k] as Raw[]).map((row, i) => (
              <div key={i} className="row" style={{ alignItems: 'end' }}>{Object.entries(f.fields ?? {}).map(([sk, sf]) => (
                <label key={sk} className="field grow" style={{ minWidth: 120 }}>{fieldLabel(sk, locale, sf)}{control(sk, sf, row[sk], (nv) => set(k, (vals[k] as Raw[]).map((r, j) => (j === i ? { ...r, [sk]: nv } : r))), `${k}-${i}-${sk}`)}<span className="err">{errs[`${k}.${i}.${sk}`]?.join(', ')}</span></label>))}
                <button type="button" className="btn sm danger" onClick={() => set(k, (vals[k] as Raw[]).filter((_, j) => j !== i))}>{t('remove')}</button></div>))}
              <div><button type="button" className="btn sm" onClick={() => set(k, [...(vals[k] as Raw[]), Object.fromEntries(Object.entries(f.fields ?? {}).map(([sk, sf]) => [sk, sf.default !== undefined ? toRaw(sf, sf.default, app.currency) : sf.type === 'bool' ? false : '']))])}>{t('addRow')}</button></div>
              {errs[k] && <span className="err" role="alert">{errs[k].join(', ')}</span>}</div></fieldset>
    );
    if (f.contactOf) { // an e-mail or a mobile number, by the chosen channel: one plain input named for what it holds
      const mail = vals[f.contactOf] === 'email';
      return <label key={k} className="field" htmlFor={`f-${k}`}>{mail ? (locale === 'ar' ? 'البريد الإلكتروني' : 'E-mail') : (locale === 'ar' ? 'رقم الموبايل' : 'Mobile number')}{f.required && ' *'}
        <input id={`f-${k}`} type={mail ? 'email' : 'tel'} inputMode={mail ? 'email' : 'tel'} className="ltr" value={vals[k] ?? ''} onChange={(e) => set(k, e.target.value)} />{errs[k] && <span className="err" role="alert">{errs[k].join(', ')}</span>}</label>;
    }
    return (
          <label key={k} className="field" htmlFor={`f-${k}`}>{fieldLabel(k, locale, f)}{f.required && ' *'}{control(k, f, vals[k], (v) => set(k, v), `f-${k}`)}
            {f.type === 'money' && <span className="hint">{app.currency}</span>}{errs[k] && <span className="err" role="alert">{errs[k].join(', ')}</span>}</label>
    );
  };
  const moreLabel = locale === 'ar' ? 'تفاصيل إضافية (اختياري)' : 'More details (optional)';
  return (
    <form className="stack" onSubmit={submit} noValidate>
      {msg && <div className={`alert ${confirmDup ? 'warn' : Object.keys(errs).length || msg !== t('saved') ? 'error' : 'ok'}`} role="alert">{msg}{confirmDup && <> <button type="button" className="btn sm" onClick={() => { setMsg(''); }}>{locale === 'ar' ? 'مراجعة' : 'Review'}</button></>}</div>}
      {dups.length > 0 && <div className="alert warn" role="status"><b>{locale === 'ar' ? 'هذا الشخص مسجّل بالفعل:' : 'This person is already registered:'}</b> {dups.map((d) => <span key={d.id} className="badge" style={{ marginInlineEnd: 6 }}>{d.name}{d.phone ? ` · ${d.phone}` : ''} — {d.roles.map((r) => roleLabels[r]?.[locale === 'ar' ? 0 : 1] ?? r).join('، ')}</span>)}<div className="small">{locale === 'ar' ? 'يمكنك فتح السجل الموجود بدل تكرار التسجيل، أو المتابعة وتأكيد الإضافة.' : 'You can open the existing record instead of registering again, or continue and confirm.'}</div></div>}
      <div className="grid g2">{basic.map(renderField)}</div>
      {(more.length > 0 || hasMap) && <details className="more-details" open={moreHasValue || moreHasError || undefined}><summary>{moreLabel}</summary>
        <div className="grid g2" style={{ marginTop: 12 }}>{more.map(renderField)}{hasMap && <MapPickerField lat={String(vals.lat ?? '')} lng={String(vals.lng ?? '')} onPick={(la, ln) => setVals((p) => ({ ...p, lat: String(la), lng: String(ln), mapUrl: osmLink(la, ln), mapEmbedUrl: osmEmbed(la, ln) }))} />}</div></details>}
      <div className="row"><button className="btn primary" disabled={busy}>{confirmDup ? (locale === 'ar' ? 'تأكيد الإضافة رغم التطابق' : 'Confirm and add anyway') : t('save')}</button></div>
    </form>
  );
}
