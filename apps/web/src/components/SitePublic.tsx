'use client';
import { amountStep, parseAmount } from '@codela/shared/src/money';
import { intlTag } from '@codela/shared/src/locales';
import { useState, type FormEvent } from 'react';
import { ApiError, api } from '@/lib/api';
import { enumLabel, fieldLabel, fmtMoney, type Locale } from '@/lib/i18n';
import { TRACK } from '@/lib/track';

interface Spec { type: string; required: boolean; values?: string[]; entity?: string; labelAr?: string; labelEn?: string; valueLabels?: Record<string, [string, string]> }
export function PublicForm({ formKey, label, fields, refs, locale, currency, site }: { formKey: string; label: string; fields: Record<string, Spec>; refs: Record<string, { id: string; title: string }[]>; locale: Locale; currency: string; site?: string }) {
  const [state, setState] = useState<'idle' | 'busy' | 'done'>('idle'); const [err, setErr] = useState<ApiError | null>(null);
  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault(); const f = new FormData(e.currentTarget); const body: Record<string, unknown> = { website: f.get('website') }; setState('busy'); setErr(null);
    for (const [k, s] of Object.entries(fields)) { const v = f.get(k); if (v === null || v === '') continue; body[k] = s.type === 'int' ? Number(v) : s.type === 'money' ? parseAmount(String(v), currency) : v; }
    try { await api(`/public/forms/${formKey}`, { method: 'POST', body, site }); setState('done'); } catch (x) { setErr(x as ApiError); setState('idle'); }
  }
  if (state === 'done') return <div className="alert ok" role="status">{locale === 'ar' ? 'تم الإرسال بنجاح، شكرًا لك.' : 'Sent successfully — thank you.'}</div>;
  return (
    <form className="card stack" onSubmit={submit} noValidate aria-label={label}><h3>{label}</h3>
      {err && <div className="alert error" role="alert">{(err as ApiError & { fieldMessages?: Record<string, { ar: string; en: string }> }).fieldMessages ? (locale === 'ar' ? 'تأكد من الحقول التالية:' : 'Please check these fields:') : err.message}{err.fields && Object.entries(err.fields).map(([k, v]) => <div key={k}>{fieldLabel(k, locale, fields[k])}: {(err as ApiError & { fieldMessages?: Record<string, { ar: string; en: string }> }).fieldMessages?.[k]?.[locale] ?? v.join(', ')}</div>)}</div>}
      <div className="grid g2">{Object.entries(fields).map(([k, s]) => (
        <label key={k} className="field">{fieldLabel(k, locale, s)}{s.required && ' *'}
          {s.type === 'text' ? <textarea name={k} /> : s.type === 'enum' ? <select name={k}><option value="" />{s.values!.map((v) => <option key={v} value={v}>{enumLabel(v, locale, s)}</option>)}</select>
            : s.type === 'ref' ? <select name={k}><option value="" />{(refs[s.entity!] ?? []).map((o) => <option key={o.id} value={o.id}>{o.title}</option>)}</select>
            : <input name={k} className={['phone', 'email', 'date', 'time', 'int'].includes(s.type) ? 'ltr' : undefined} type={s.type === 'email' ? 'email' : s.type === 'phone' ? 'tel' : s.type === 'date' ? 'date' : s.type === 'time' ? 'time' : 'text'} />}</label>))}</div>
      <input name="website" tabIndex={-1} autoComplete="off" aria-hidden="true" className="hp-field" />
      <div><button className="btn primary" disabled={state === 'busy'}>{locale === 'ar' ? 'إرسال' : 'Send'}</button></div>
    </form>
  );
}

export function TrackWidget({ productSlug, locale, site }: { productSlug: string; locale: Locale; site?: string }) {
  const cfg = TRACK[productSlug]; const [res, setRes] = useState<Record<string, unknown> | null>(null); const [err, setErr] = useState(''); const [names, setNames] = useState<Record<string, [string, string]>>({});
  const nm = (k: string, fallback: string) => (names[k] ? names[k][locale === 'ar' ? 0 : 1] : fallback); // the server's own names for what it returned
  if (!cfg) return null;
  async function submit(e: FormEvent<HTMLFormElement>) { e.preventDefault(); const f = new FormData(e.currentTarget); const qs = new URLSearchParams(); for (const k of cfg.fields) qs.set(k, String(f.get(k) ?? '')); setErr(''); setRes(null);
    try { const r = await api<Record<string, unknown>>(`/public/actions/${cfg.action}?${qs}`, { site }); setNames(r.meta?.labels ?? {}); setRes(r.data); } catch (x) { setErr((x as ApiError).message); } }
  return (
    <form className="card stack" onSubmit={submit}><h3>{cfg.label[locale]}</h3><div className="row">{cfg.fields.map((k) => <label key={k} className="field grow">{fieldLabel(k, locale)}<input name={k} required className="ltr" /></label>)}<button className="btn primary" style={{ alignSelf: 'end' }}>{locale === 'ar' ? 'بحث' : 'Search'}</button></div>
      {err && <div className="alert error" role="alert">{err}</div>}
      {res && <dl className="dl">{Object.entries(res).filter(([, v]) => typeof v !== 'object').map(([k, v]) => <div key={k} style={{ display: 'contents' }}><dt>{nm(k, fieldLabel(k, locale))}</dt><dd>{nm(String(v), String(v))}</dd></div>)}</dl>}
      {res && Array.isArray((res as any).timeline) && <ol>{((res as any).timeline as { status: string; at: string }[]).map((e, i) => <li key={i}>{nm(e.status, enumLabel(e.status, locale))} — <span className="mono small">{new Date(e.at).toLocaleString(intlTag(locale, 'date'))}</span></li>)}</ol>}</form>
  );
}

/** Fleet: the price before shipping, from the company's own active rates (the same server calculation the shipment uses). */
export function QuoteWidget({ services, currency, locale, site }: { services: { serviceType: string; name: string }[]; currency: string; locale: Locale; site?: string }) {
  const t = (ar: string, en: string) => (locale === 'ar' ? ar : en); const [res, setRes] = useState<{ fee: number; codFee: number; total: number } | null>(null); const [err, setErr] = useState('');
  if (!services.length) return null;
  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault(); const f = new FormData(e.currentTarget); setErr(''); setRes(null);
    const body = { serviceType: f.get('serviceType'), weightGrams: Math.max(1, Math.round(Number(f.get('kg')) * 1000)), codAmount: parseAmount(String(f.get('cod') || 0), currency) };
    try { setRes((await api<{ fee: number; codFee: number; total: number }>('/public/actions/quote', { method: 'POST', body, site })).data); } catch (x) { setErr((x as ApiError).message); }
  }
  const m = (n: number) => fmtMoney(n, currency, locale);
  return (
    <form className="card stack" onSubmit={submit}><h3>{t('احسب تكلفة الشحن', 'Price a shipment')}</h3>
      <div className="row">
        <label className="field grow">{t('الخدمة', 'Service')}<select name="serviceType" required>{services.map((x) => <option key={x.serviceType} value={x.serviceType}>{x.name}</option>)}</select></label>
        <label className="field grow">{t('الوزن (كجم)', 'Weight (kg)')}<input name="kg" type="number" min={0.1} step="0.1" defaultValue={1} required className="ltr" /></label>
        <label className="field grow">{t('مبلغ التحصيل (اختياري)', 'Cash to collect (optional)')}<input name="cod" type="number" min={0} step={amountStep(currency)} className="ltr" /></label>
      </div>
      <div><button className="btn primary">{t('احسب', 'Calculate')}</button></div>
      {err && <div className="alert error" role="alert">{err}</div>}
      {res && <div className="alert ok" role="status">{res.codFee > 0 ? <>{t('رسوم الشحن', 'Shipping')} {m(res.fee)} + {t('عمولة التحصيل', 'COD fee')} {m(res.codFee)} = </> : <>{t('التكلفة:', 'Price:')} </>}<b>{m(res.total)}</b></div>}
    </form>
  );
}
