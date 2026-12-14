'use client';
import Link from 'next/link';
import { useState } from 'react';
import { ApiError, api } from '@/lib/api';
import { fmtMoney } from '@/lib/i18n';
import { Loading, useApp, useAsync, type Rec } from '@/components/app/AppShell';
import { useI18n } from '@/components/Providers';

const today = () => new Date().toLocaleDateString('en-CA');
interface Slots { staffId: string; staffName: string; slots: string[] }

/** Staff booking in four short steps: 1) the customer  2) the services  3) the day, the specialist and a free time  4) confirm (coupon, package, repeat). The server re-checks everything, so a taken slot is refused even if two people book at once. */
export default function SalonBook() {
  const app = useApp(); const { locale } = useI18n(); const t = (a: string, e: string) => (locale === 'ar' ? a : e);
  const [step, setStep] = useState(1); const [q, setQ] = useState(''); const [cust, setCust] = useState<Rec | null>(null); const [fresh, setFresh] = useState({ name: '', phone: '' });
  const [ids, setIds] = useState<string[]>([]); const [date, setDate] = useState(today()); const [pick, setPick] = useState<{ staffId: string; time: string } | null>(null);
  const [coupon, setCoupon] = useState(''); const [pkg, setPkg] = useState(''); const [repeat, setRepeat] = useState({ every: 7, count: 0 }); const [busy, setBusy] = useState(false); const [err, setErr] = useState(''); const [done, setDone] = useState<Rec | null>(null);
  const found = useAsync(() => (q.trim().length >= 2 ? api<Rec[]>(`/tenant/p/customer?q=${encodeURIComponent(q.trim())}&pageSize=8`).then((r) => r.data) : Promise.resolve([] as Rec[])), [q]);
  const services = useAsync(() => api<Rec[]>('/tenant/p/service?pageSize=100&active=true').then((r) => r.data), []);
  const pkgs = useAsync(() => (cust && app.can('customerPackages.read') ? api<Rec[]>(`/tenant/p/customerPackage?customerId=${cust.id}&status=active&pageSize=20`).then((r) => r.data) : Promise.resolve([] as Rec[])), [cust?.id]);
  const slots = useAsync(() => (step === 3 && ids.length ? api<Slots[]>(`/tenant/booking/availability?serviceIds=${ids.join(',')}&date=${date}`).then((r) => r.data) : Promise.resolve([] as Slots[])), [step, ids.join(','), date]);
  if (!app.can('appointments.create')) return <div className="alert warn" role="alert">{t('ليس لديك صلاحية إنشاء حجوزات.', 'You cannot create bookings.')}</div>;
  if (!services.data) return <Loading />;
  const chosen = services.data.filter((s) => ids.includes(s.id)); const mins = chosen.reduce((n, s) => n + Number(s.data.durationMin ?? 0), 0); const gross = chosen.reduce((n, s) => n + Number(s.data.price ?? 0), 0);
  const money = (n: number) => fmtMoney(n, app.currency, locale); const fail = (e: unknown) => setErr(e instanceof ApiError ? e.message : (e as Error).message);
  const toggle = (id: string) => { setIds((l) => (l.includes(id) ? l.filter((x) => x !== id) : [...l, id])); setPick(null); };
  async function createCustomer() { setBusy(true); setErr(''); try { const r = await api<Rec>('/tenant/p/customer', { method: 'POST', body: { name: fresh.name.trim(), phone: fresh.phone.trim() } }); setCust(r.data); setStep(2); } catch (e) { fail(e); } finally { setBusy(false); } }
  async function confirm() {
    setBusy(true); setErr('');
    try {
      const body: Record<string, unknown> = { customerId: cust!.id, serviceId: ids[0], staffId: pick!.staffId, date, startTime: pick!.time, ...(ids.length > 1 ? { extraServices: ids.slice(1).map((serviceId) => ({ serviceId })) } : {}),
        ...(coupon.trim() ? { couponCode: coupon.trim() } : {}), ...(pkg ? { customerPackageId: pkg } : {}), ...(repeat.count > 0 ? { repeatEveryDays: repeat.every, repeatCount: repeat.count } : {}) };
      setDone((await api<Rec>('/tenant/p/appointment', { method: 'POST', body })).data);
    } catch (e) { fail(e); } finally { setBusy(false); }
  }
  if (done) return (
    <div className="stack" style={{ maxWidth: 560 }}><section className="card alert ok" role="status"><b>{t('تم الحجز', 'Booked')}</b> — {String(done.code)} · {String(done.data.date)} {String(done.data.startTime)}
      {Number(done.data.price) > 0 ? <> · {money(Number(done.data.price))}</> : null}{Number(done.data.depositDue) > 0 ? <> · {t('العربون المطلوب', 'Deposit due')}: {money(Number(done.data.depositDue))}</> : null}</section>
      <div className="row"><Link className="btn primary" href={`/app/e/appointment/${done.id}`}>{t('فتح الحجز', 'Open booking')}</Link><button className="btn" onClick={() => { setDone(null); setStep(1); setCust(null); setIds([]); setPick(null); setCoupon(''); setPkg(''); setRepeat({ every: 7, count: 0 }); }}>{t('حجز آخر', 'Book another')}</button></div></div>);
  const titles = [t('العميل', 'Customer'), t('الخدمات', 'Services'), t('الوقت والأخصائي', 'Time and specialist'), t('تأكيد', 'Confirm')];
  return (
    <div className="stack" style={{ maxWidth: 720 }}>
      <div className="row between"><h1 style={{ fontSize: '1.6rem', margin: 0 }}>{t('حجز جديد', 'New booking')}</h1><Link className="btn" href="/app/calendar">{t('التقويم', 'Calendar')}</Link></div>
      <ol className="row" style={{ listStyle: 'none', padding: 0, margin: 0 }} aria-label={t('الخطوات', 'Steps')}>{titles.map((s, i) => <li key={s} className={`badge ${i + 1 === step ? 'info' : ''}`} aria-current={i + 1 === step ? 'step' : undefined}>{i + 1}. {s}</li>)}</ol>
      {err && <div className="alert error" role="alert">{err}</div>}
      {step === 1 && <section className="card stack">
        <label>{t('ابحث عن عميل بالاسم أو الهاتف', 'Find a customer by name or phone')}<input value={q} onChange={(e) => setQ(e.target.value)} autoFocus /></label>
        {(found.data ?? []).map((c) => <button key={c.id} className="btn" onClick={() => { setCust(c); setStep(2); }}>{String(c.data.name)} · {String(c.data.phone ?? '')}</button>)}
        {q.trim().length >= 2 && found.data && !found.data.length && <p className="muted" style={{ margin: 0 }}>{t('لا يوجد عميل بهذا الاسم — أضفه هنا:', 'No match — add them here:')}</p>}
        <div className="row"><input placeholder={t('الاسم', 'Name')} value={fresh.name} onChange={(e) => setFresh({ ...fresh, name: e.target.value })} /><input placeholder={t('الهاتف', 'Phone')} inputMode="tel" value={fresh.phone} onChange={(e) => setFresh({ ...fresh, phone: e.target.value })} />
          <button className="btn primary" disabled={busy || !fresh.name.trim() || !fresh.phone.trim()} onClick={createCustomer}>{t('إضافة ومتابعة', 'Add and continue')}</button></div></section>}
      {step === 2 && <section className="card stack"><b>{cust ? String(cust.data.name) : ''}</b>
        <p className="muted" style={{ margin: 0 }}>{t('اختر خدمة أو أكثر', 'Pick one or more services')}</p>
        {services.data.map((s) => <label key={s.id} className="row"><input type="checkbox" checked={ids.includes(s.id)} onChange={() => toggle(s.id)} />{String(s.data.name)} · {String(s.data.durationMin)} {t('د', 'min')} · {money(Number(s.data.price))}</label>)}
        <div className="row between"><span>{mins} {t('دقيقة', 'min')} · {money(gross)}</span><div className="row"><button className="btn" onClick={() => setStep(1)}>{t('رجوع', 'Back')}</button><button className="btn primary" disabled={!ids.length} onClick={() => setStep(3)}>{t('التالي', 'Next')}</button></div></div></section>}
      {step === 3 && <section className="card stack">
        <label>{t('اليوم', 'Day')}<input type="date" min={today()} value={date} onChange={(e) => { setDate(e.target.value); setPick(null); }} /></label>
        {!slots.data ? <Loading /> : !slots.data.length ? <p className="alert warn" role="status">{t('لا توجد أوقات متاحة في هذا اليوم. جرّب يومًا آخر.', 'No free times on this day. Try another day.')}</p>
          : slots.data.map((s) => <div key={s.staffId} className="stack" style={{ gap: 4 }}><b>{s.staffName}</b><div className="row" style={{ flexWrap: 'wrap' }}>{s.slots.map((tm) => <button key={tm} className={`btn sm ${pick?.staffId === s.staffId && pick.time === tm ? 'primary' : ''}`} aria-pressed={pick?.staffId === s.staffId && pick.time === tm} onClick={() => setPick({ staffId: s.staffId, time: tm })}>{tm}</button>)}</div></div>)}
        <div className="row"><button className="btn" onClick={() => setStep(2)}>{t('رجوع', 'Back')}</button><button className="btn primary" disabled={!pick} onClick={() => setStep(4)}>{t('التالي', 'Next')}</button></div></section>}
      {step === 4 && pick && <section className="card stack">
        <p style={{ margin: 0 }}><b>{cust ? String(cust.data.name) : ''}</b> — {chosen.map((s) => String(s.data.name)).join(' + ')}<br />{date} {pick.time} · {mins} {t('دقيقة', 'min')} · {money(gross)}</p>
        <details><summary>{t('خيارات إضافية', 'More options')}</summary><div className="stack">
          <label>{t('كود الكوبون', 'Coupon code')}<input value={coupon} onChange={(e) => setCoupon(e.target.value)} /></label>
          {!!pkgs.data?.length && <label>{t('استخدام باقة', 'Use a package')}<select value={pkg} onChange={(e) => setPkg(e.target.value)}><option value="">—</option>{pkgs.data.map((p) => <option key={p.id} value={p.id}>{String(p.code)} · {String(p.data.remaining)} {t('جلسة متبقية', 'sessions left')}</option>)}</select></label>}
          <div className="row"><label>{t('تكرار كل (يوم)', 'Repeat every (days)')}<input type="number" min={1} max={60} value={repeat.every} onChange={(e) => setRepeat({ ...repeat, every: Number(e.target.value) })} /></label><label>{t('عدد المرات الإضافية', 'Extra times')}<input type="number" min={0} max={12} value={repeat.count} onChange={(e) => setRepeat({ ...repeat, count: Number(e.target.value) })} /></label></div></div></details>
        <div className="row"><button className="btn" onClick={() => setStep(3)}>{t('رجوع', 'Back')}</button><button className="btn primary" disabled={busy} onClick={confirm}>{t('تأكيد الحجز', 'Confirm booking')}</button></div></section>}
    </div>
  );
}
