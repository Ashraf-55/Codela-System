'use client';
import { useEffect, useState, type FormEvent } from 'react';
import { ApiError, api } from '@/lib/api';
import Link from 'next/link';
import { ErrorBox, Loading, useApp, useAsync } from '@/components/app/AppShell';
import { useI18n } from '@/components/Providers';
import { TwoFactor } from '@/components/TwoFactor';
import { StaffAvatar } from '@/components/StaffAvatar';
import { Automations } from '@/components/app/Automations';
import { CustomFields } from '@/components/app/CustomFields';

type Prefs = { email?: boolean; sms?: boolean; whatsapp?: boolean; reminders?: boolean; orders?: boolean };
type Def = { labelAr: string; labelEn: string; hintAr?: string; hintEn?: string; min: number; max: number; default: number; groupAr: string; groupEn: string };
interface S { name: string; currency: string; locale: string; timezone: string; taxBp: number; slug: string; notifyPrefs?: Prefs; productSettings?: Record<string, number>; productSettingDefs?: Record<string, Def>; requireMfa?: boolean; idleMinutes?: number }
const PREF_LABELS: [keyof Prefs, string, string][] = [['email', 'رسائل البريد', 'E-mail messages'], ['sms', 'رسائل SMS', 'SMS messages'], ['whatsapp', 'رسائل واتساب', 'WhatsApp messages'], ['reminders', 'تأكيدات وتذكيرات المواعيد', 'Appointment confirmations & reminders'], ['orders', 'تحديثات حالة الطلبات', 'Order status updates']];
const CURRENCIES = ['EGP', 'SAR', 'AED', 'KWD', 'QAR', 'BHD', 'OMR', 'USD', 'EUR'];
const ZONES = ['Africa/Cairo', 'Asia/Riyadh', 'Asia/Dubai', 'Asia/Kuwait', 'Asia/Qatar', 'Asia/Bahrain', 'Asia/Muscat', 'Europe/London', 'UTC'];
export default function Settings() {
  const { t, locale } = useI18n(); const app = useApp(); const res = useAsync(() => api<S>('/tenant/settings'), []); const [v, setV] = useState<S | null>(null); const [tax, setTax] = useState('0'); const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  useEffect(() => { if (res.data) { setV(res.data.data); setTax(String(res.data.data.taxBp / 100)); } }, [res.data]);
  if (res.error) return <ErrorBox error={res.error} retry={res.reload} />; if (!v) return <Loading />;
  async function save(e: FormEvent) { e.preventDefault(); setMsg(null); const taxBp = Math.round(Number(tax) * 100); if (!Number.isFinite(taxBp)) return setMsg({ ok: false, text: 'tax' });
    try { await api('/tenant/settings', { method: 'PATCH', body: { name: v!.name, currency: v!.currency, locale: v!.locale, timezone: v!.timezone, taxBp, notifyPrefs: v!.notifyPrefs ?? {}, ...(Object.keys(v!.productSettingDefs ?? {}).length ? { productSettings: v!.productSettings } : {}) } }); setMsg({ ok: true, text: t('saved') }); res.reload(); } catch (x) { setMsg({ ok: false, text: (x as ApiError).message }); } }
  return (
    <><h1 style={{ fontSize: '1.6rem', margin: 0 }}>{t('settings')}</h1>{msg && <div className={`alert ${msg.ok ? 'ok' : 'error'}`} role="alert">{msg.text}</div>}
      <form className="card stack" onSubmit={save}><div className="grid g2">
        <label className="field">{t('businessName')}<input value={v.name} onChange={(e) => setV({ ...v, name: e.target.value })} /></label>
        <label className="field">{locale === 'ar' ? 'العملة' : 'Currency'}<select value={v.currency} onChange={(e) => setV({ ...v, currency: e.target.value })}>{CURRENCIES.map((c) => <option key={c}>{c}</option>)}</select><span className="hint">{locale === 'ar' ? 'لا يمكن تغييرها بعد وجود بيانات مالية.' : 'Cannot be changed once financial data exists.'}</span></label>
        <label className="field">{locale === 'ar' ? 'لغة الموقع' : 'Website language'}<select value={v.locale} onChange={(e) => setV({ ...v, locale: e.target.value })}><option value="ar">العربية</option><option value="en">English</option></select></label>
        <label className="field">{locale === 'ar' ? 'المنطقة الزمنية' : 'Time zone'}<select value={v.timezone} onChange={(e) => setV({ ...v, timezone: e.target.value })}>{[...new Set([v.timezone, ...ZONES])].map((z) => <option key={z}>{z}</option>)}</select></label>
        <label className="field">{locale === 'ar' ? 'الضريبة الافتراضية للطلبات أونلاين (%)' : 'Default tax for online orders (%)'}<input className="ltr" inputMode="decimal" value={tax} onChange={(e) => setTax(e.target.value)} /></label></div>
        <fieldset className="stack" style={{ gridColumn: '1 / -1', border: 0, padding: 0 }}><legend><b>{locale === 'ar' ? 'الإشعارات الصادرة للعملاء' : 'Outgoing customer notifications'}</b></legend>
          {PREF_LABELS.map(([k, ar, en]) => <label key={k} className="row"><input type="checkbox" checked={v.notifyPrefs?.[k] !== false} onChange={(e) => setV({ ...v, notifyPrefs: { ...(v.notifyPrefs ?? {}), [k]: e.target.checked } })} />{locale === 'ar' ? ar : en}</label>)}
          <span className="muted small">{locale === 'ar' ? 'رسائل الحساب (تأكيد البريد، إعادة تعيين كلمة المرور، الفواتير) لا يمكن إيقافها.' : 'Account messages (e-mail verification, password reset, billing) cannot be switched off.'}</span></fieldset>
        {Object.entries(Object.entries(v.productSettingDefs ?? {}).reduce<Record<string, [string, Def][]>>((g, e) => { const k = locale === 'ar' ? e[1].groupAr : e[1].groupEn; (g[k] ??= []).push(e); return g; }, {})).map(([group, defs]) => (
          <fieldset key={group} className="stack" style={{ border: 0, padding: 0 }}><legend><b>{group}</b></legend><div className="grid g2">
            {(defs ?? []).map(([k, d]) => <label key={k} className="field">{locale === 'ar' ? d.labelAr : d.labelEn}
              <input className="ltr" type="number" min={d.min} max={d.max} step={1} value={v.productSettings?.[k] ?? d.default} onChange={(e) => setV({ ...v, productSettings: { ...(v.productSettings ?? {}), [k]: Math.round(Number(e.target.value)) } })} />
              <span className="hint">{(locale === 'ar' ? d.hintAr : d.hintEn) ?? ''} ({d.min}–{d.max})</span></label>)}</div></fieldset>))}
        <div><button className="btn primary">{t('save')}</button></div></form>
      {app.can('developers.manage') && <Link href="/app/settings/developers" className="card row between" style={{ textDecoration: 'none', color: 'inherit' }} data-testid="developers-link">
        <span className="stack" style={{ gap: 2 }}><b>{locale === 'ar' ? 'المطورين' : 'Developers'}</b><span className="small muted">{locale === 'ar' ? 'مفاتيح API وروابط Webhook لربط نظامك ببرامج أخرى' : 'API keys and webhooks to connect your system to other software'}</span></span>
        <span aria-hidden="true">{locale === 'ar' ? '←' : '→'}</span></Link>}
      <CustomFields />
      <Automations />
      <StaffAvatar locale={locale} />
      <TeamSecurity locale={locale} value={{ requireMfa: !!v.requireMfa, idleMinutes: v.idleMinutes ?? 720 }} onSaved={res.reload} />
      <TwoFactor scope="tenant" locale={locale} required={!!v.requireMfa} /></>
  );
}

/** P1-3 / P1-4: the owner can require two-step sign-in from the whole team and shorten the idle timeout. */
const IDLE_CHOICES = [15, 30, 60, 120, 240, 480, 720, 1440];
function TeamSecurity({ locale, value, onSaved }: { locale: 'ar' | 'en'; value: { requireMfa: boolean; idleMinutes: number }; onSaved: () => void }) {
  const t = (ar: string, en: string) => (locale === 'ar' ? ar : en); const [v, setV] = useState(value); const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const label = (m: number) => { const h = m / 60; return m < 60 ? t(`${m} دقيقة`, `${m} minutes`) : h === 1 ? t('ساعة', '1 hour') : h === 2 ? t('ساعتان', '2 hours') : t(`${h} ${h <= 10 ? 'ساعات' : 'ساعة'}`, `${h} hours`); };
  async function save(e: FormEvent) { e.preventDefault(); setMsg(null);
    try { await api('/tenant/settings', { method: 'PATCH', body: v }); setMsg({ ok: true, text: t('تم الحفظ', 'Saved') }); onSaved(); } catch (x) { setMsg({ ok: false, text: (x as ApiError).message }); } }
  return (
    <form className="card stack" onSubmit={save} aria-labelledby="team-sec"><h3 id="team-sec">{t('أمان الفريق', 'Team security')}</h3>
      {msg && <div className={`alert ${msg.ok ? 'ok' : 'error'}`} role={msg.ok ? 'status' : 'alert'}>{msg.text}</div>}
      <label className="row"><input type="checkbox" checked={v.requireMfa} onChange={(e) => setV({ ...v, requireMfa: e.target.checked })} />{t('إلزام كل الفريق بالتحقق بخطوتين', 'Require two-step sign-in from the whole team')}</label>
      <span className="hint">{t('فعّل التحقق بخطوتين لحسابك أولًا (بالأسفل). أي موظف لم يفعّله سيُطلب منه ذلك عند دخوله قبل أي شيء آخر.', 'Turn on your own two-step sign-in first (below). Anyone who has not turned it on is asked to do so at sign-in, before anything else.')}</span>
      <label className="field">{t('تسجيل الخروج تلقائيًا بعد عدم النشاط', 'Sign out automatically after inactivity')}<select value={v.idleMinutes} onChange={(e) => setV({ ...v, idleMinutes: Number(e.target.value) })}>{[...new Set([...IDLE_CHOICES, v.idleMinutes])].sort((a, b) => a - b).map((m) => <option key={m} value={m}>{label(m)}</option>)}</select></label>
      <div><button className="btn primary">{t('حفظ', 'Save')}</button></div></form>
  );
}
