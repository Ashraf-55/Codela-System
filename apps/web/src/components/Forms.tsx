'use client';
import { useEffect, useState, type FormEvent } from 'react';
import { useRouter } from 'next/navigation';
import { api, ApiError } from '@/lib/api';
import { useI18n } from './Providers';

export function FieldErr({ errs, k }: { errs?: Record<string, string[]>; k: string }) { return errs?.[k] ? <span className="err" role="alert">{errs[k].join(', ')}</span> : null; }

export function ContactForm() {
  const { t } = useI18n(); const [state, setState] = useState<'idle' | 'busy' | 'done'>('idle'); const [err, setErr] = useState<ApiError | null>(null);
  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault(); const f = Object.fromEntries(new FormData(e.currentTarget)) as Record<string, string>; setState('busy'); setErr(null);
    try { await api('/public/leads', { method: 'POST', body: { kind: 'demo_request', name: f.name, email: f.email || undefined, phone: f.phone || undefined, company: f.company || undefined, message: f.message || undefined, website: f.website } }); setState('done'); }
    catch (x) { setErr(x as ApiError); setState('idle'); }
  }
  if (state === 'done') return <div className="alert ok" role="status">{t('sent')}</div>;
  return (
    <form className="stack" onSubmit={submit} noValidate>
      {err && <div className="alert error" role="alert">{err.message}{err.fields && Object.entries(err.fields).map(([k, v]) => <div key={k}>{k}: {v.join(', ')}</div>)}</div>}
      <label className="field">{t('name')}<input name="name" required autoComplete="name" /></label>
      <div className="grid g2"><label className="field">{t('email')}<input name="email" type="email" autoComplete="email" className="ltr" /></label><label className="field">{t('phone')}<input name="phone" type="tel" autoComplete="tel" className="ltr" /></label></div>
      <label className="field">{t('company')}<input name="company" autoComplete="organization" /></label>
      <label className="field">{t('message')}<textarea name="message" /></label>
      <input name="website" tabIndex={-1} autoComplete="off" aria-hidden="true" className="hp-field" />
      <button className="btn primary" disabled={state === 'busy'}>{t('send')}</button>
    </form>
  );
}

export function LoginForm({ platform = false }: { platform?: boolean }) {
  const { t, locale } = useI18n(); const router = useRouter(); const [err, setErr] = useState(''); const [busy, setBusy] = useState(false); const [needOtp, setNeedOtp] = useState(false);
  // P1-4: arriving here because the session ended after inactivity (?idle=1)
  const [idle, setIdle] = useState(false); useEffect(() => { setIdle(new URLSearchParams(window.location.search).get('idle') === '1'); }, []);
  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault(); const f = Object.fromEntries(new FormData(e.currentTarget)) as Record<string, string>; setBusy(true); setErr(''); setIdle(false);
    try { await api(platform ? '/platform/auth/login' : '/auth/login', { method: 'POST', body: { email: f.email, password: f.password, otp: f.otp || undefined }, scope: platform ? 'platform' : 'tenant' }); router.push(platform ? '/admin' : '/app'); router.refresh(); }
    catch (x) { const a = x as ApiError; if (a.code === 'OTP_REQUIRED') setNeedOtp(true); setErr(a.message); setBusy(false); }
  }
  return (
    <form className="stack" onSubmit={submit}>
      {idle && <div className="alert info" role="status">{locale === 'ar' ? 'انتهت جلستك بعد فترة من عدم النشاط. سجّل الدخول مرة أخرى.' : 'Your session ended after a period of inactivity. Please sign in again.'}</div>}
      {err && <div className="alert error" role="alert">{err}</div>}
      <label className="field">{t('email')}<input name="email" type="email" required autoComplete="username" className="ltr" /></label>
      <label className="field">{t('password')}<input name="password" type="password" required autoComplete="current-password" className="ltr" /></label>
      {needOtp && <label className="field">{locale === 'ar' ? 'رمز التحقق (6 أرقام)' : 'Verification code (6 digits)'}<input name="otp" inputMode="numeric" pattern="[0-9]{6}" maxLength={6} required autoComplete="one-time-code" autoFocus className="ltr" /></label>}
      <button className="btn primary" disabled={busy}>{t('login')}</button>
    </form>
  );
}

/** Company sign-in (SSO): the business address, then the company's own sign-in page; it comes back to /login/sso. Shown under the password form. */
export function SsoStart() {
  const { locale } = useI18n(); const t = (ar: string, en: string) => (locale === 'ar' ? ar : en); const [open, setOpen] = useState(false); const [err, setErr] = useState(''); const [busy, setBusy] = useState(false);
  async function go(e: FormEvent<HTMLFormElement>) {
    e.preventDefault(); const slug = String(new FormData(e.currentTarget).get('tenant') ?? '').trim().toLowerCase(); setBusy(true); setErr('');
    try { const r = await api<{ url: string }>('/auth/sso/start', { method: 'POST', body: { tenant: slug } }); window.location.assign(r.data.url); }
    catch (x) { setErr((x as ApiError).message); setBusy(false); }
  }
  if (!open) return <button type="button" className="btn" onClick={() => setOpen(true)}>{t('الدخول بحساب الشركة (SSO)', 'Sign in with your company account (SSO)')}</button>;
  return (
    <form className="stack" onSubmit={go} aria-label={t('الدخول بحساب الشركة', 'Company sign-in')}>
      {err && <div className="alert error" role="alert">{err}</div>}
      <label className="field">{t('عنوان النشاط', 'Business address')}<input name="tenant" required autoComplete="organization" className="ltr" placeholder="my-business" autoFocus /><span className="hint">{t('الجزء الأول من رابط نشاطك، مثل my-business.codela.tech', 'The first part of your business link, e.g. my-business.codela.tech')}</span></label>
      <button className="btn primary" disabled={busy}>{t('متابعة لصفحة دخول الشركة', 'Continue to your company sign-in')}</button>
    </form>
  );
}

/** Back from the company's sign-in page: finish the sign-in, asking for the authenticator code when the account uses one. */
export function SsoReturn() {
  const { locale } = useI18n(); const t = (ar: string, en: string) => (locale === 'ar' ? ar : en); const router = useRouter();
  const [step, setStep] = useState<'busy' | 'otp' | 'error'>('busy'); const [err, setErr] = useState(''); const [sending, setSending] = useState(false);
  useEffect(() => {
    const q = new URLSearchParams(window.location.search); const state = q.get('state') ?? ''; const code = q.get('code') ?? undefined; const error = q.get('error') ?? undefined;
    window.history.replaceState(null, '', '/login/sso'); // the one-time code never stays in the address bar or history
    api<{ status: 'ok' | 'otp' }>('/auth/sso/callback', { method: 'POST', body: { state, code, error } })
      .then((r) => { if (r.data.status === 'otp') setStep('otp'); else { router.push('/app'); router.refresh(); } })
      .catch((x) => { setErr((x as ApiError).message); setStep('error'); });
  }, [router]);
  async function otp(e: FormEvent<HTMLFormElement>) {
    e.preventDefault(); setSending(true); setErr('');
    try { await api('/auth/sso/complete', { method: 'POST', body: { otp: String(new FormData(e.currentTarget).get('otp') ?? '') } }); router.push('/app'); router.refresh(); }
    catch (x) { const a = x as ApiError; setErr(a.message); setSending(false); if (a.code === 'ACCOUNT_LOCKED' || a.code === 'SSO_FAILED') setStep('error'); }
  }
  if (step === 'busy') return <p role="status" aria-live="polite">{t('جارٍ إكمال الدخول…', 'Finishing sign-in…')}</p>;
  if (step === 'error') return <div className="stack"><div className="alert error" role="alert">{err}</div><a className="btn" href="/login">{t('العودة لتسجيل الدخول', 'Back to sign-in')}</a></div>;
  return (
    <form className="stack" onSubmit={otp}>
      {err && <div className="alert error" role="alert">{err}</div>}
      <label className="field">{t('رمز التحقق (6 أرقام)', 'Verification code (6 digits)')}<input name="otp" inputMode="numeric" pattern="[0-9]{6}" maxLength={6} required autoComplete="one-time-code" autoFocus className="ltr" /></label>
      <button className="btn primary" disabled={sending}>{t('دخول', 'Sign in')}</button>
    </form>
  );
}

const slugify = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 38);
export function RegisterForm({ products, initialProduct }: { products: { slug: string; name: string }[]; initialProduct: string }) {
  const { t, locale } = useI18n(); const router = useRouter(); const [errs, setErrs] = useState<Record<string, string[]>>({}); const [msg, setMsg] = useState(''); const [busy, setBusy] = useState(false); const [slug, setSlug] = useState('');
  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault(); const f = Object.fromEntries(new FormData(e.currentTarget)) as Record<string, string>; setBusy(true); setErrs({}); setMsg('');
    try { await api('/auth/register-business', { method: 'POST', body: { businessName: f.businessName, slug: f.slug, productSlug: f.productSlug, name: f.name, email: f.email, password: f.password, locale } }); router.push('/app'); router.refresh(); }
    catch (x) { const a = x as ApiError; setErrs(a.fields ?? {}); setMsg(a.message); setBusy(false); }
  }
  return (
    <form className="stack" onSubmit={submit} noValidate>
      {msg && <div className="alert error" role="alert">{msg}</div>}
      <label className="field">{t('chooseProduct')}<select name="productSlug" defaultValue={initialProduct}>{products.map((p) => <option key={p.slug} value={p.slug}>{p.name}</option>)}</select><FieldErr errs={errs} k="productSlug" /></label>
      <label className="field">{t('businessName')}<input name="businessName" required onChange={(e) => setSlug(slugify(e.target.value))} /><FieldErr errs={errs} k="businessName" /></label>
      <label className="field">{t('businessSlug')}<input name="slug" className="ltr" value={slug} onChange={(e) => setSlug(slugify(e.target.value))} required /><span className="hint">{slug || 'my-business'}.codela.tech</span><FieldErr errs={errs} k="slug" /></label>
      <label className="field">{t('yourName')}<input name="name" required autoComplete="name" /><FieldErr errs={errs} k="name" /></label>
      <label className="field">{t('email')}<input name="email" type="email" required autoComplete="email" className="ltr" /><FieldErr errs={errs} k="email" /></label>
      <label className="field">{t('password')}<input name="password" type="password" required autoComplete="new-password" className="ltr" /><span className="hint">{t('passwordHint')}</span><FieldErr errs={errs} k="password" /></label>
      <button className="btn primary" disabled={busy}>{t('register')}</button>
    </form>
  );
}
