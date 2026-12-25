'use client';
import { intlTag } from '@codela/shared/src/locales';
import { useState, type FormEvent } from 'react';
import Link from 'next/link';
import { ApiError, api } from '@/lib/api';
import { ErrorBox, Loading, useApp, useAsync } from '@/components/app/AppShell';
import { useI18n } from '@/components/Providers';
import { PermissionMatrix, type PermissionCatalog } from '@/components/app/PermissionMatrix';

/* Settings → Developers (Codela Connect): API keys with chosen permissions, outbound webhooks, and their delivery log.
 * Inside the existing settings area, not a new menu. A key or a signing secret is shown once, right after it is made. */
interface EventGroup { entity: string; module: string; labelAr: string; labelEn: string; events: string[] }
interface Recipe { id: string; ar: string; en: string; descAr: string; descEn: string; events: string[] }
interface Catalog { scopes: PermissionCatalog; events: EventGroup[]; recipes: Recipe[]; webhooksReady: boolean; limits: { keys: number; endpoints: number; attempts: number; disableAfter: number }; production: boolean }
interface Key { id: string; name: string; prefix: string; scopes: string[]; expiresAt: string | null; lastUsedAt: string | null; createdAt: string; createdByName: string | null; status: 'active' | 'revoked' | 'expired' }
interface Endpoint { id: string; url: string; description: string | null; events: string[]; status: 'active' | 'disabled'; failureCount: number; disabledReason: string | null; lastDeliveryAt: string | null; createdAt: string }
interface Delivery { id: string; endpointId: string; event: string; status: string; attempts: number; responseStatus: number | null; lastError: string | null; createdAt: string; sentAt: string | null }
const ACTION: Record<string, [string, string]> = { created: ['إضافة', 'Created'], updated: ['تعديل', 'Updated'], deleted: ['حذف', 'Deleted'], status_changed: ['تغيّر الحالة', 'Status changed'] };
const EXPIRY = [0, 30, 90, 365];

export default function DevelopersPage() {
  const app = useApp(); const { locale } = useI18n(); const t = (ar: string, en: string) => (locale === 'ar' ? ar : en);
  const cat = useAsync(() => api<Catalog>('/tenant/developers/catalog'), []);
  const keys = useAsync(() => api<Key[]>('/tenant/developers/keys'), []);
  const eps = useAsync(() => api<Endpoint[]>('/tenant/developers/webhooks'), []);
  const [filter, setFilter] = useState(''); const log = useAsync(() => api<Delivery[]>(`/tenant/developers/deliveries${filter ? `?endpointId=${encodeURIComponent(filter)}` : ''}`), [filter]);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [shown, setShown] = useState<{ title: string; value: string } | null>(null); // a key or secret, shown once
  if (!app.can('developers.manage')) return <div className="alert warn" role="alert">{t('هذه الصفحة لمالك النشاط ومن أعطاه صلاحية «المطورين».', 'This page is for the business owner and people given the "Developers" permission.')}</div>;
  const err = cat.error ?? keys.error ?? eps.error; if (err) return <ErrorBox error={err} retry={() => { cat.reload(); keys.reload(); eps.reload(); }} />;
  if (!cat.data || !keys.data || !eps.data) return <Loading />;
  const c = cat.data.data; const fail = (e: unknown) => setMsg({ ok: false, text: (e as ApiError).message });
  const host = (u: string) => { try { return new URL(u).host; } catch { return u; } };
  const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString(intlTag(locale, 'date'), { dateStyle: 'medium', timeStyle: 'short' }) : '—');
  const reloadAll = () => { keys.reload(); eps.reload(); log.reload(); };

  async function act(fn: () => Promise<unknown>, ok: string) { setMsg(null); try { await fn(); setMsg({ ok: true, text: ok }); reloadAll(); } catch (e) { fail(e); } }
  return (
    <>
      <nav className="small muted" aria-label={t('مسار الصفحة', 'Breadcrumb')}><Link href="/app/settings">{t('الإعدادات', 'Settings')}</Link> / {t('المطورين', 'Developers')}</nav>
      <h1 style={{ fontSize: '1.6rem', margin: 0 }}>{t('المطورين', 'Developers')}</h1>
      <p className="hint">{t('اربط نظامك ببرامج أخرى: مفاتيح API تسمح لبرنامج آخر بقراءة أو إضافة بيانات بصلاحيات تحددها أنت، وروابط Webhook ترسل إشعارًا فوريًا لبرنامجك عند إضافة أو تعديل سجل.', 'Connect your system to other software: API keys let another program read or add data with the permissions you choose, and webhooks notify your program the moment a record is added or changed.')}</p>
      {msg && <div className={`alert ${msg.ok ? 'ok' : 'error'}`} role={msg.ok ? 'status' : 'alert'}>{msg.text}</div>}
      {shown && <div className="alert ok stack" role="status" aria-live="polite">
        <b>{shown.title}</b>
        <span>{t('انسخه الآن واحفظه في مكان آمن: لن يظهر مرة أخرى.', 'Copy it now and keep it somewhere safe: it will not be shown again.')}</span>
        <div className="row" style={{ flexWrap: 'wrap' }}><code className="mono" style={{ wordBreak: 'break-all' }} data-testid="shown-once">{shown.value}</code>
          <button type="button" className="btn sm" onClick={() => { void navigator.clipboard?.writeText(shown.value).catch(() => {}); }}>{t('نسخ', 'Copy')}</button>
          <button type="button" className="btn sm" onClick={() => setShown(null)}>{t('تم، أخفِه', 'Done, hide it')}</button></div></div>}

      <Keys c={c} keys={keys.data.data} t={t} locale={locale} when={when} onMade={(k) => { setShown({ title: t(`مفتاح API «${k.name}»`, `API key "${k.name}"`), value: k.key }); setMsg(null); keys.reload(); }} fail={fail}
        revoke={(k) => { if (window.confirm(t(`إلغاء المفتاح «${k.name}»؟ أي برنامج يستخدمه سيتوقف فورًا.`, `Revoke "${k.name}"? Any program using it stops working at once.`))) void act(() => api(`/tenant/developers/keys/${k.id}/revoke`, { method: 'POST', body: {} }), t('تم إلغاء المفتاح', 'Key revoked')); }} />

      <section className="card stack" aria-labelledby="wh-h"><h3 id="wh-h">{t('روابط Webhook', 'Webhooks')}</h3>
        {!c.webhooksReady ? <div className="alert warn" role="alert">{t('الـWebhooks غير متاحة على هذا الخادم بعد: يلزم ضبط مفتاح التشفير SECRETS_KEY لحماية مفاتيح التوقيع. تواصل مع الدعم.', 'Webhooks are not available on this server yet: SECRETS_KEY must be set to protect signing secrets. Contact support.')}</div> : <>
          {!eps.data.data.length ? <p className="muted">{t('لا توجد روابط بعد.', 'No webhooks yet.')}</p> : <div className="stack">{eps.data.data.map((e) => (
            <div key={e.id} className="card flat stack" data-testid="endpoint">
              <div className="row between" style={{ flexWrap: 'wrap', gap: 8 }}><span className="mono" style={{ wordBreak: 'break-all' }}>{e.url}</span>
                <span className={`badge ${e.status === 'active' ? 'ok' : 'bad'}`}>{e.status === 'active' ? t('يعمل', 'On') : t('متوقف', 'Off')}</span></div>
              <span className="small muted">{e.description ? `${e.description} · ` : ''}{e.events.includes('*') ? t('كل الأحداث', 'All events') : t(`${e.events.length} حدث`, `${e.events.length} events`)} · {t('آخر إرسال ناجح: ', 'Last delivered: ')}{when(e.lastDeliveryAt)}</span>
              {e.status === 'disabled' && e.disabledReason && <span className="small" role="note">{t('سبب الإيقاف: ', 'Why it is off: ')}{e.disabledReason}</span>}
              <div className="row" style={{ flexWrap: 'wrap' }}>
                <button className="btn sm" disabled={e.status !== 'active'} onClick={() => void act(async () => { const r = await api<Delivery>(`/tenant/developers/webhooks/${e.id}/test`, { method: 'POST', body: {} }); if (r.data.status !== 'sent') throw new ApiError(400, 'TEST_FAILED', `${t('فشل الإرسال التجريبي', 'The test failed')}: ${r.data.lastError ?? r.data.status}`); }, t('وصل الحدث التجريبي بنجاح', 'Test event delivered'))}>{t('إرسال تجريبي', 'Send test')}</button>
                <button className="btn sm" onClick={() => void act(() => api(`/tenant/developers/webhooks/${e.id}`, { method: 'PATCH', body: { status: e.status === 'active' ? 'disabled' : 'active' } }), t('تم الحفظ', 'Saved'))}>{e.status === 'active' ? t('إيقاف', 'Switch off') : t('تشغيل', 'Switch on')}</button>
                <button className="btn sm" onClick={() => { if (window.confirm(t('إنشاء مفتاح توقيع جديد؟ المفتاح القديم يتوقف فورًا.', 'Make a new signing secret? The old one stops working at once.'))) void (async () => { setMsg(null); try { const r = await api<{ secret: string }>(`/tenant/developers/webhooks/${e.id}/rotate-secret`, { method: 'POST', body: {} }); setShown({ title: t(`مفتاح التوقيع الجديد لـ ${host(e.url)}`, `New signing secret for ${host(e.url)}`), value: r.data.secret }); } catch (x) { fail(x); } })(); }}>{t('مفتاح توقيع جديد', 'New signing secret')}</button>
                <button className="btn sm" onClick={() => setFilter(e.id)}>{t('سجل الإرسال', 'Delivery log')}</button>
                <button className="btn sm danger" onClick={() => { if (window.confirm(t(`حذف الرابط ${host(e.url)}؟`, `Delete ${host(e.url)}?`))) void act(() => api(`/tenant/developers/webhooks/${e.id}`, { method: 'DELETE' }), t('تم الحذف', 'Deleted')); }}>{t('حذف', 'Delete')}</button></div></div>))}</div>}
          {eps.data.data.length < c.limits.endpoints && <NewEndpoint c={c} t={t} locale={locale} fail={fail} onMade={(e) => { setShown({ title: t(`مفتاح التوقيع لـ ${host(e.url)}`, `Signing secret for ${host(e.url)}`), value: e.secret }); setMsg(null); eps.reload(); }} />}
          <details><summary className="small">{t('كيف يتحقق برنامجك من التوقيع؟', 'How does your program check the signature?')}</summary>
            <p className="small">{t(`كل إرسال هو POST بصيغة JSON مع الرؤوس Codela-Event وCodela-Delivery وCodela-Signature بالشكل t=<وقت>,v1=<توقيع>. التوقيع هو HMAC-SHA256 بمفتاح التوقيع على النص "<وقت>.<الجسم كما وصل>". ارفض أي توقيع أقدم من 5 دقائق. عند الفشل نعيد المحاولة حتى ${c.limits.attempts} مرات بفواصل تتضاعف، ويتوقف الرابط بعد ${c.limits.disableAfter} إرسالات فاشلة متتالية.`, `Each delivery is a JSON POST with the headers Codela-Event, Codela-Delivery and Codela-Signature: t=<time>,v1=<signature>. The signature is HMAC-SHA256 with your signing secret over "<time>.<raw body>". Reject signatures older than 5 minutes. Failed deliveries are retried up to ${c.limits.attempts} times with doubling waits; the webhook is switched off after ${c.limits.disableAfter} failed deliveries in a row.`)}</p></details>
        </>}
      </section>

      {c.webhooksReady && <section className="card stack" aria-labelledby="log-h"><div className="row between" style={{ flexWrap: 'wrap' }}><h3 id="log-h">{t('سجل الإرسال', 'Delivery log')}</h3>
        <label className="row small">{t('الرابط', 'Webhook')}<select value={filter} onChange={(e) => setFilter(e.target.value)}><option value="">{t('الكل', 'All')}</option>{eps.data.data.map((e) => <option key={e.id} value={e.id}>{host(e.url)}</option>)}</select></label></div>
        {log.error ? <ErrorBox error={log.error} retry={log.reload} /> : !log.data ? <Loading /> : !log.data.data.length ? <p className="muted">{t('لا يوجد إرسال بعد.', 'Nothing sent yet.')}</p> :
          <div className="table-wrap"><table><thead><tr><th scope="col">{t('الحدث', 'Event')}</th><th scope="col">{t('الحالة', 'Status')}</th><th scope="col">HTTP</th><th scope="col">{t('المحاولات', 'Attempts')}</th><th scope="col">{t('الوقت', 'Time')}</th><th scope="col">{t('الخطأ', 'Error')}</th><th /></tr></thead>
            <tbody>{log.data.data.map((d) => <tr key={d.id}><td className="mono">{d.event}</td>
              <td><span className={`badge ${d.status === 'sent' ? 'ok' : d.status === 'failed' ? 'bad' : 'warn'}`}>{d.status === 'sent' ? t('وصل', 'Delivered') : d.status === 'failed' ? t('فشل', 'Failed') : d.status === 'queued' ? t('في الانتظار', 'Waiting') : d.status}</span></td>
              <td className="mono">{d.responseStatus ?? '—'}</td><td>{d.attempts}</td><td className="small">{when(d.sentAt ?? d.createdAt)}</td><td className="small" style={{ maxWidth: 260, overflowWrap: 'anywhere' }}>{d.lastError ?? ''}</td>
              <td>{d.status === 'failed' && <button className="btn sm" onClick={() => void act(() => api(`/tenant/developers/deliveries/${d.id}/redeliver`, { method: 'POST', body: {} }), t('أُعيد الإرسال', 'Sent again'))}>{t('إعادة الإرسال', 'Send again')}</button>}</td></tr>)}</tbody></table></div>}
      </section>}
    </>
  );
}

type T = (ar: string, en: string) => string;
function Keys({ c, keys, t, locale, when, onMade, fail, revoke }: { c: Catalog; keys: Key[]; t: T; locale: 'ar' | 'en'; when: (s: string | null) => string; onMade: (k: { name: string; key: string }) => void; fail: (e: unknown) => void; revoke: (k: Key) => void }) {
  const [open, setOpen] = useState(false); const [name, setName] = useState(''); const [days, setDays] = useState(90); const [perms, setPerms] = useState<Set<string>>(new Set()); const [busy, setBusy] = useState(false);
  const toggle = (p: string) => setPerms((s) => { const n = new Set(s); if (n.has(p)) n.delete(p); else n.add(p); return n; });
  const readOnly = () => setPerms(new Set(c.scopes.modules.filter((m) => m.actions.includes('read')).map((m) => `${m.module}.read`)));
  const active = keys.filter((k) => k.status === 'active').length;
  async function make(e: FormEvent) { e.preventDefault(); setBusy(true);
    try { const r = await api<{ name: string; key: string }>('/tenant/developers/keys', { method: 'POST', body: { name, scopes: [...perms], expiresInDays: days || null } }); onMade(r.data); setOpen(false); setName(''); setPerms(new Set()); } catch (x) { fail(x); } finally { setBusy(false); } }
  return (
    <section className="card stack" aria-labelledby="keys-h"><div className="row between" style={{ flexWrap: 'wrap' }}><h3 id="keys-h">{t('مفاتيح API', 'API keys')}</h3>
      {!open && active < c.limits.keys && <button className="btn primary" onClick={() => setOpen(true)}>{t('مفتاح جديد', 'New key')}</button>}</div>
      {!keys.length ? <p className="muted">{t('لا توجد مفاتيح بعد.', 'No keys yet.')}</p> : <div className="table-wrap"><table><thead><tr><th scope="col">{t('الاسم', 'Name')}</th><th scope="col">{t('المفتاح', 'Key')}</th><th scope="col">{t('الصلاحيات', 'Permissions')}</th><th scope="col">{t('آخر استخدام', 'Last used')}</th><th scope="col">{t('ينتهي', 'Expires')}</th><th scope="col">{t('الحالة', 'Status')}</th><th /></tr></thead>
        <tbody>{keys.map((k) => <tr key={k.id} data-testid="api-key"><td><b>{k.name}</b>{k.createdByName && <div className="small muted">{k.createdByName}</div>}</td><td className="mono">{k.prefix}…</td><td>{k.scopes.length}</td><td className="small">{when(k.lastUsedAt)}</td><td className="small">{k.expiresAt ? when(k.expiresAt) : t('بدون', 'Never')}</td>
          <td><span className={`badge ${k.status === 'active' ? 'ok' : 'bad'}`}>{k.status === 'active' ? t('فعّال', 'Active') : k.status === 'revoked' ? t('ملغى', 'Revoked') : t('منتهي', 'Expired')}</span></td>
          <td>{k.status === 'active' && <button className="btn sm danger" onClick={() => revoke(k)}>{t('إلغاء', 'Revoke')}</button>}</td></tr>)}</tbody></table></div>}
      {open && <form className="stack" onSubmit={make} aria-label={t('مفتاح جديد', 'New key')}>
        <div className="grid g2"><label className="field">{t('اسم يدلّك على استخدامه', 'A name that tells you what it is for')}<input value={name} onChange={(e) => setName(e.target.value)} minLength={2} maxLength={60} required placeholder={t('مثال: ربط برنامج المحاسبة', 'e.g. Accounting sync')} /></label>
          <label className="field">{t('مدة الصلاحية', 'Expires after')}<select value={days} onChange={(e) => setDays(Number(e.target.value))}>{EXPIRY.map((d) => <option key={d} value={d}>{d ? t(`${d} يوم`, `${d} days`) : t('بدون انتهاء', 'Never')}</option>)}</select></label></div>
        <div className="row between" style={{ flexWrap: 'wrap' }}><b>{t('ماذا يستطيع هذا المفتاح أن يفعل؟', 'What may this key do?')}</b><button type="button" className="btn sm" onClick={readOnly}>{t('قراءة فقط لكل الأقسام', 'Read-only, every section')}</button></div>
        <span className="hint">{t('تظهر هنا فقط الصلاحيات التي تملكها أنت. المفتاح لا يستطيع أبدًا أن يفعل أكثر منك.', 'Only permissions you hold yourself are offered. A key can never do more than you.')}</span>
        <PermissionMatrix catalog={c.scopes} perms={perms} toggle={toggle} locale={locale} />
        <div className="row"><button className="btn primary" disabled={busy || !perms.size || name.trim().length < 2}>{busy ? '…' : t('إنشاء المفتاح', 'Create key')}</button><button type="button" className="btn" onClick={() => setOpen(false)}>{t('إلغاء', 'Cancel')}</button></div>
      </form>}
    </section>
  );
}

function NewEndpoint({ c, t, locale, fail, onMade }: { c: Catalog; t: T; locale: 'ar' | 'en'; fail: (e: unknown) => void; onMade: (e: Endpoint & { secret: string }) => void }) {
  const [open, setOpen] = useState(false); const [url, setUrl] = useState(''); const [description, setDescription] = useState(''); const [all, setAll] = useState(false); const [events, setEvents] = useState<Set<string>>(new Set()); const [busy, setBusy] = useState(false);
  const toggle = (x: string) => setEvents((s) => { const n = new Set(s); if (n.has(x)) n.delete(x); else n.add(x); return n; });
  async function make(e: FormEvent) { e.preventDefault(); setBusy(true);
    try { const r = await api<Endpoint & { secret: string }>('/tenant/developers/webhooks', { method: 'POST', body: { url: url.trim(), description: description.trim() || null, events: all ? ['*'] : [...events] } }); onMade(r.data); setOpen(false); setUrl(''); setDescription(''); setEvents(new Set()); setAll(false); } catch (x) { fail(x); } finally { setBusy(false); } }
  if (!open) return <div><button className="btn primary" onClick={() => setOpen(true)}>{t('رابط Webhook جديد', 'New webhook')}</button></div>;
  return (
    <form className="stack" onSubmit={make} aria-label={t('رابط Webhook جديد', 'New webhook')}>
      <div className="grid g2"><label className="field">{t('رابط برنامجك', 'Your program\'s URL')}<input className="ltr" type="url" inputMode="url" value={url} onChange={(e) => setUrl(e.target.value)} required maxLength={500} placeholder="https://example.com/codela" />
        <span className="hint">{c.production ? t('يجب أن يبدأ بـ https://. العناوين الداخلية والخاصة غير مسموح بها.', 'Must start with https://. Internal and private addresses are not allowed.') : t('العناوين الداخلية والخاصة غير مسموح بها.', 'Internal and private addresses are not allowed.')}</span></label>
        <label className="field">{t('وصف (اختياري)', 'Description (optional)')}<input value={description} onChange={(e) => setDescription(e.target.value)} maxLength={120} /></label></div>
      {c.recipes.length > 0 && <label className="field">{t('وصفة جاهزة (اختياري)', 'Ready-made recipe (optional)')}<select value="" onChange={(e) => { const r = c.recipes.find((x) => x.id === e.target.value); if (r) { setAll(false); setEvents(new Set(r.events)); if (!description) setDescription((locale === 'ar' ? r.ar : r.en).slice(0, 120)); } }}><option value="">{t('اختر وصفة لتعبئة الأحداث', 'Pick one to fill in the events')}</option>{c.recipes.map((r) => <option key={r.id} value={r.id}>{locale === 'ar' ? r.ar : r.en}</option>)}</select><span className="hint">{t('تملأ الأحداث تلقائيًا ويمكنك تعديلها بعدها.', 'Fills in the events; you can change them afterwards.')}</span></label>}
      <label className="row"><input type="checkbox" checked={all} onChange={(e) => setAll(e.target.checked)} />{t('كل الأحداث (ومنها الأقسام التي تُضاف لاحقًا)', 'All events (including sections added later)')}</label>
      {!all && <div className="table-wrap"><table><thead><tr><th scope="col">{t('القسم', 'Section')}</th>{Object.entries(ACTION).map(([a, l]) => <th key={a} scope="col">{locale === 'ar' ? l[0] : l[1]}</th>)}</tr></thead>
        <tbody>{c.events.map((g) => <tr key={g.entity}><th scope="row">{locale === 'ar' ? g.labelAr : g.labelEn}</th>{Object.keys(ACTION).map((a) => { const ev = `${g.entity}.${a}`; return <td key={a}>{g.events.includes(ev) ? <input type="checkbox" aria-label={ev} checked={events.has(ev)} onChange={() => toggle(ev)} /> : <span aria-hidden="true" className="muted">—</span>}</td>; })}</tr>)}</tbody></table></div>}
      <div className="row"><button className="btn primary" disabled={busy || (!all && !events.size) || !url}>{busy ? '…' : t('حفظ الرابط', 'Save webhook')}</button><button type="button" className="btn" onClick={() => setOpen(false)}>{t('إلغاء', 'Cancel')}</button></div>
    </form>
  );
}
