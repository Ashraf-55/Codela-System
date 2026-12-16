'use client';
import { useEffect, useMemo, useState } from 'react';
import { ApiError, api } from '@/lib/api';
import { fmtMoney, type Locale } from '@/lib/i18n';
import { PayPanel } from '@/components/PayPanel';

interface Svc { id: string; name: string; durationMin: number; price: number; description?: string; categoryId?: string }
interface Group { staffId: string; staffName: string; slots: string[] }
interface Done { code: string; status: string; date: string; startTime: string; endTime: string; staffName: string; price: number; depositDue?: number; phone?: string }
const today = () => new Date().toISOString().slice(0, 10);
const L = (locale: Locale) => (ar: string, en: string) => (locale === 'ar' ? ar : en);
const NO_FIELDSET = { border: 0, padding: 0, margin: 0 } as const;

/** Public online booking: one or more services -> day and specialist -> free slot (held for a few minutes) -> details. Slots come from the server's scheduling engine; the server re-validates on submit. */
export function BookingWizard({ locale, currency, site }: { locale: Locale; currency: string; site?: string }) {
  const t = L(locale); const [svcs, setSvcs] = useState<Svc[]>([]); const [sel, setSel] = useState<Svc[]>([]); const [date, setDate] = useState(today());
  const [groups, setGroups] = useState<Group[]>([]); const [loading, setLoading] = useState(false); const [staffId, setStaffId] = useState(''); const [slot, setSlot] = useState<{ staffId: string; time: string } | null>(null);
  const [hold, setHold] = useState<{ code: string; expiresAt: string } | null>(null); const [left, setLeft] = useState(0); const [reload, setReload] = useState(0);
  const [busy, setBusy] = useState(false); const [err, setErr] = useState(''); const [done, setDone] = useState<Done | null>(null); const [waitMsg, setWaitMsg] = useState('');
  const key = sel.map((x) => x.id).join(','); const totalMin = sel.reduce((n, x) => n + x.durationMin, 0); const totalPrice = sel.reduce((n, x) => n + x.price, 0);
  useEffect(() => { api<Svc[]>('/public/catalog/service?pageSize=100', { site }).then((r) => setSvcs(r.data)).catch(() => setErr(t('تعذر تحميل الخدمات', 'Could not load services'))); }, [site]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!key) { setGroups([]); return; } let live = true; setLoading(true); setSlot(null); setHold(null); setWaitMsg('');
    api<Group[]>(`/public/actions/availability?serviceIds=${key}&date=${date}`, { site }).then((r) => live && setGroups(r.data)).catch((e: ApiError) => { if (live) { setGroups([]); setErr(e.message); } }).finally(() => live && setLoading(false));
    return () => { live = false; };
  }, [key, date, site, reload]);
  useEffect(() => { // countdown for the held slot; when it runs out the slot goes back to the pool and the person picks again
    if (!hold) return; const tick = () => { const ms = Date.parse(hold.expiresAt) - Date.now(); setLeft(Math.max(0, Math.floor(ms / 1000))); if (ms <= 0) { setHold(null); setSlot(null); setErr(t('انتهت مهلة حجز الموعد، اختر الوقت مرة أخرى.', 'Your hold ran out — please pick a time again.')); setReload((n) => n + 1); } };
    tick(); const id = setInterval(tick, 1000); return () => clearInterval(id);
  }, [hold]); // eslint-disable-line react-hooks/exhaustive-deps
  const staffOptions = groups.map((g) => ({ id: g.staffId, name: g.staffName }));
  const visible = useMemo(() => (staffId ? groups.filter((g) => g.staffId === staffId) : groups), [groups, staffId]);
  const anyTimes = useMemo(() => [...new Set(groups.flatMap((g) => g.slots))].sort(), [groups]);
  const toggle = (s: Svc) => { setSel((cur) => (cur.some((x) => x.id === s.id) ? cur.filter((x) => x.id !== s.id) : [...cur, s])); setStaffId(''); setErr(''); };
  async function pick(staff: string, time: string) {
    setErr(''); setSlot({ staffId: staff, time }); setHold(null);
    try { const r = await api<{ holdCode: string; expiresAt: string }>('/public/actions/hold', { method: 'POST', site, body: { serviceIds: sel.map((x) => x.id), date, startTime: time, staffId: staff || staffId || undefined } }); setHold({ code: r.data.holdCode, expiresAt: r.data.expiresAt }); }
    catch (x) { setSlot(null); setErr((x as ApiError).message); setReload((n) => n + 1); }
  }
  async function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault(); if (!sel.length || !slot || !hold) return; const f = new FormData(e.currentTarget); setBusy(true); setErr('');
    try {
      const r = await api<Done>('/public/actions/book', { method: 'POST', site, body: { holdCode: hold.code, website: f.get('website'), customer: { name: f.get('name'), phone: f.get('phone'), email: f.get('email') || undefined } } });
      setDone({ ...r.data, phone: String(f.get('phone') ?? '') }); setHold(null);
    } catch (x) { setErr((x as ApiError).message); if (['SLOT_TAKEN', 'NO_AVAILABILITY', 'HOLD_EXPIRED'].includes((x as ApiError).code ?? '')) { setSlot(null); setHold(null); setReload((n) => n + 1); } } finally { setBusy(false); }
  }
  async function joinWaitlist(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault(); const f = new FormData(e.currentTarget); setErr(''); setWaitMsg('');
    try { await api('/public/actions/waitlist', { method: 'POST', site, body: { serviceId: sel[0].id, date, customer: { name: f.get('wname'), phone: f.get('wphone') } } }); setWaitMsg(t('تم تسجيلك. سنخبرك لو توفر موعد في هذا اليوم.', 'You are on the list. We will tell you if a place opens that day.')); }
    catch (x) { setErr((x as ApiError).message); }
  }
  if (done) return (
    <section className="card stack" role="status" aria-live="polite"><h3>{t('تم استلام حجزك ✔', 'Your booking is received ✔')}</h3>
      <p>{t('احتفظ برقم الحجز، ستحتاجه مع رقم هاتفك لمتابعة الحجز أو تعديله.', 'Keep this code — you need it with your phone number to track, change or cancel.')}</p>
      <dl className="dl"><dt>{t('رقم الحجز', 'Booking code')}</dt><dd className="mono"><b>{done.code}</b></dd><dt>{t('الموعد', 'When')}</dt><dd className="mono">{done.date} · {done.startTime}–{done.endTime}</dd><dt>{t('مقدم الخدمة', 'With')}</dt><dd>{done.staffName}</dd><dt>{t('السعر', 'Price')}</dt><dd>{fmtMoney(done.price, currency, locale)}</dd>
        {!!done.depositDue && <><dt>{t('العربون المطلوب', 'Deposit due')}</dt><dd><b>{fmtMoney(done.depositDue, currency, locale)}</b></dd></>}<dt>{t('الحالة', 'Status')}</dt><dd>{done.depositDue ? t('بانتظار دفع العربون', 'Awaiting deposit') : t('بانتظار تأكيد النشاط', 'Awaiting confirmation')}</dd></dl>
      {!!done.depositDue && done.phone && <div className="stack" data-testid="deposit-pay"><h4 style={{ margin: 0 }}>{t('ادفع العربون الآن', 'Pay the deposit now')}</h4>
        <p className="small muted" style={{ margin: 0 }}>{t('حوّل العربون بإنستا باي أو فودافون كاش وأرسل رقم العملية؛ يُؤكَّد حجزك تلقائيًا بمجرد مراجعة الدفعة.', 'Send the deposit by InstaPay or Vodafone Cash and submit the reference; your booking is confirmed as soon as the payment is reviewed.')}</p>
        <PayPanel productSlug="booking" locale={locale} currency={currency} site={site} lookup={{ code: done.code, phone: done.phone }} suggest={done.depositDue} /></div>}
      <div><button className="btn" onClick={() => { setDone(null); setSlot(null); setSel([]); }}>{t('حجز آخر', 'Book another')}</button></div></section>
  );
  return (
    <section className="card stack" aria-label={t('احجز موعدًا', 'Book an appointment')}><h3>{t('احجز موعدك أونلاين', 'Book online')}</h3>
      <fieldset className="stack" style={NO_FIELDSET}><legend><b>1. {t('اختر خدمة أو أكثر', 'Choose one or more services')}</b></legend>
        <div className="grid g2">{svcs.map((s) => { const on = sel.some((x) => x.id === s.id); return (
          <button type="button" key={s.id} className={`card${on ? ' primary' : ''}`} aria-pressed={on} onClick={() => toggle(s)} style={{ textAlign: 'start', cursor: 'pointer', outline: on ? '2px solid var(--color-primary)' : undefined }}>
            <b>{on ? '✓ ' : ''}{s.name}</b><div className="small muted">{s.durationMin} {t('دقيقة', 'min')} · {fmtMoney(s.price, currency, locale)}</div>{s.description && <div className="small muted">{s.description.slice(0, 100)}</div>}</button>); })}
          {!svcs.length && <p className="muted">{t('لا توجد خدمات متاحة للحجز حاليًا.', 'No services are open for booking yet.')}</p>}</div>
        {sel.length > 1 && <p className="small muted">{t('الإجمالي', 'Total')}: {totalMin} {t('دقيقة', 'min')} · {fmtMoney(totalPrice, currency, locale)}</p>}</fieldset>
      {!!sel.length && <fieldset className="stack" style={NO_FIELDSET}><legend><b>2. {t('اختر اليوم ومقدم الخدمة', 'Pick a day and a specialist')}</b></legend>
        <div className="row"><label className="field">{t('التاريخ', 'Date')}<input type="date" className="ltr" min={today()} value={date} onChange={(e) => e.target.value && setDate(e.target.value)} /></label>
          <label className="field">{t('مقدم الخدمة', 'Specialist')}<select value={staffId} onChange={(e) => { setStaffId(e.target.value); setSlot(null); setHold(null); }}><option value="">{t('أي متاح', 'Anyone available')}</option>{staffOptions.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}</select></label></div></fieldset>}
      {!!sel.length && <fieldset className="stack" style={NO_FIELDSET}><legend><b>3. {t('اختر الوقت', 'Pick a time')}</b></legend>
        {loading ? <p className="muted" aria-busy="true">{t('جارٍ تحميل المواعيد…', 'Loading times…')}</p> : !groups.length ? <div className="stack"><p className="muted">{t('لا مواعيد متاحة في هذا اليوم، جرّب يومًا آخر أو انضم لقائمة الانتظار.', 'Nothing free on this day — try another date or join the waitlist.')}</p>
          {waitMsg ? <div className="alert ok" role="status">{waitMsg}</div> : <form className="row" onSubmit={joinWaitlist}><label className="field grow">{t('الاسم', 'Name')}<input name="wname" required minLength={2} /></label><label className="field grow">{t('الهاتف', 'Phone')}<input name="wphone" required type="tel" className="ltr" /></label><button className="btn">{t('أخبروني', 'Notify me')}</button></form>}</div> : staffId || groups.length === 1 ?
          visible.map((g) => <div key={g.staffId} className="stack"><b className="small">{g.staffName}</b><div className="row" style={{ flexWrap: 'wrap' }}>{g.slots.map((tm) => <button type="button" key={tm} className={`btn sm${slot?.time === tm ? ' primary' : ''}`} aria-pressed={slot?.time === tm} onClick={() => pick(g.staffId, tm)}>{tm}</button>)}</div></div>) :
          <div className="row" style={{ flexWrap: 'wrap' }}>{anyTimes.map((tm) => <button type="button" key={tm} className={`btn sm${slot?.time === tm ? ' primary' : ''}`} aria-pressed={slot?.time === tm} onClick={() => pick('', tm)}>{tm}</button>)}</div>}</fieldset>}
      {!!sel.length && slot && hold && <form className="stack" onSubmit={submit}><b>4. {t('بياناتك', 'Your details')}</b>
        <p className="small" role="timer" aria-live="off">⏳ {t('الموعد محجوز لك لمدة', 'This time is held for you for')} <b className="mono">{Math.floor(left / 60)}:{String(left % 60).padStart(2, '0')}</b></p>
        <div className="grid g2"><label className="field">{t('الاسم', 'Name')} *<input name="name" required minLength={2} autoComplete="name" /></label><label className="field">{t('الهاتف', 'Phone')} *<input name="phone" required type="tel" className="ltr" autoComplete="tel" /></label><label className="field">{t('البريد (اختياري)', 'Email (optional)')}<input name="email" type="email" className="ltr" /></label></div>
        <input name="website" tabIndex={-1} autoComplete="off" aria-hidden="true" className="hp-field" />
        <p className="small muted">{sel.map((x) => x.name).join(' + ')} · {date} · {slot.time} · {fmtMoney(totalPrice, currency, locale)}</p>
        <div><button className="btn primary" disabled={busy}>{busy ? '…' : t('تأكيد الحجز', 'Confirm booking')}</button></div></form>}
      {err && <div className="alert error" role="alert">{err}</div>}
    </section>
  );
}

/** Look up a booking with code + phone, then cancel it or move it to another free slot. */
interface History { points: number; packages: { name: string; remaining: number; expiresOn: string }[]; bookings: { code: string; date: string; startTime: string; status: string; price: number; services: string[] }[] }
export function ManageBooking({ locale, currency, site }: { locale: Locale; currency: string; site?: string }) {
  const t = L(locale); const [auth, setAuth] = useState<{ code: string; phone: string } | null>(null); const [b, setB] = useState<any>(null); const [err, setErr] = useState(''); const [msg, setMsg] = useState(''); const [hist, setHist] = useState<History | null>(null);
  const [date, setDate] = useState(today()); const [groups, setGroups] = useState<Group[]>([]); const [serviceId, setServiceId] = useState('');
  async function lookup(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault(); const f = new FormData(e.currentTarget); const a = { code: String(f.get('code')).trim().toUpperCase(), phone: String(f.get('phone')).trim() }; setErr(''); setMsg(''); setB(null); setHist(null);
    try { const r = await api<any>(`/public/actions/status?code=${encodeURIComponent(a.code)}&phone=${encodeURIComponent(a.phone)}`, { site }); setB(r.data); setAuth(a); setDate(r.data.date >= today() ? r.data.date : today());
      api<History>(`/public/actions/history?code=${encodeURIComponent(a.code)}&phone=${encodeURIComponent(a.phone)}`, { site }).then((h) => setHist(h.data)).catch(() => setHist(null)); }
    catch (x) { setErr((x as ApiError).message); }
  }
  useEffect(() => { if (b) setServiceId((b.serviceIds as string[] | undefined)?.join(',') ?? ''); }, [b]); // every service of the booking, so a multi-service visit is re-checked as a whole
  useEffect(() => {
    if (!b || !auth || !serviceId || !['pending', 'confirmed'].includes(b.status)) return; let live = true;
    api<Group[]>(`/public/actions/availability?serviceIds=${serviceId}&date=${date}&code=${auth.code}&phone=${encodeURIComponent(auth.phone)}`, { site }).then((r) => live && setGroups(r.data)).catch(() => live && setGroups([]));
    return () => { live = false; };
  }, [b, auth, serviceId, date, site]);
  const refresh = async () => { if (auth) setB((await api<any>(`/public/actions/status?code=${auth.code}&phone=${encodeURIComponent(auth.phone)}`, { site })).data); };
  async function act(kind: 'cancel' | 'reschedule', extra: object = {}) {
    if (!auth) return; setErr(''); setMsg('');
    try { await api(`/public/actions/${kind}`, { method: 'POST', site, body: { ...auth, ...extra } }); await refresh(); setMsg(kind === 'cancel' ? t('تم إلغاء الحجز.', 'Booking cancelled.') : t('تم تغيير الموعد.', 'Booking rescheduled.')); }
    catch (x) { setErr((x as ApiError).message); }
  }
  const active = b && ['pending', 'confirmed'].includes(b.status);
  return (
    <section className="card stack" aria-label={t('إدارة الحجز', 'Manage booking')}><h3>{t('متابعة حجزك أو تعديله', 'Track, change or cancel a booking')}</h3>
      <form className="row" onSubmit={lookup}><label className="field grow">{t('رقم الحجز', 'Booking code')}<input name="code" required className="ltr" placeholder="BK-0001" /></label><label className="field grow">{t('الهاتف', 'Phone')}<input name="phone" required type="tel" className="ltr" /></label><button className="btn">{t('بحث', 'Find')}</button></form>
      {err && <div className="alert error" role="alert">{err}</div>}{msg && <div className="alert ok" role="status">{msg}</div>}
      {b && <div className="stack"><dl className="dl"><dt>{t('الخدمة', 'Service')}</dt><dd>{b.service}</dd><dt>{t('الموعد', 'When')}</dt><dd className="mono">{b.date} · {b.startTime}–{b.endTime}</dd><dt>{t('الحالة', 'Status')}</dt><dd><b>{b.status}</b></dd><dt>{t('السعر', 'Price')}</dt><dd>{fmtMoney(b.price, currency, locale)}</dd>{b.cancelFee > 0 && <><dt>{t('رسوم الإلغاء', 'Cancellation fee')}</dt><dd>{fmtMoney(b.cancelFee, currency, locale)}</dd></>}</dl>
        {active && <><label className="field">{t('موعد جديد', 'New date')}<input type="date" className="ltr" min={today()} value={date} onChange={(e) => e.target.value && setDate(e.target.value)} /></label>
          {groups.map((g) => <div key={g.staffId} className="stack"><b className="small">{g.staffName}</b><div className="row" style={{ flexWrap: 'wrap' }}>{g.slots.map((tm) => <button type="button" key={tm} className="btn sm" onClick={() => act('reschedule', { date, startTime: tm, staffId: g.staffId })}>{tm}</button>)}</div></div>)}
          {!groups.length && <p className="muted small">{t('لا مواعيد متاحة في هذا اليوم.', 'No free times on this day.')}</p>}
          <div><button className="btn danger" onClick={() => confirm(t('هل تريد إلغاء الحجز؟ قد تُطبَّق رسوم حسب سياسة الإلغاء.', 'Cancel this booking? A fee may apply under the cancellation policy.')) && act('cancel')}>{t('إلغاء الحجز', 'Cancel booking')}</button></div></>}</div>}
      {hist && <div className="stack"><h4 style={{ margin: 0 }}>{t('سجل حجوزاتك', 'Your bookings')}</h4>
        {(hist.points > 0 || hist.packages.length > 0) && <p className="small muted" style={{ margin: 0 }}>{hist.points > 0 && <>{t('نقاطك', 'Your points')}: <b>{hist.points}</b> </>}{hist.packages.map((p) => <span key={p.name + p.expiresOn}> · {p.name}: {p.remaining} {t('جلسة متبقية حتى', 'sessions left until')} {p.expiresOn}</span>)}</p>}
        <ul className="stack" style={{ listStyle: 'none', padding: 0, margin: 0 }}>{hist.bookings.map((h) => <li key={h.code} className="small row between"><span className="mono">{h.date} {h.startTime}</span><span>{h.services.join(' + ')}</span><span className="muted">{h.status}</span></li>)}</ul></div>}
    </section>
  );
}
