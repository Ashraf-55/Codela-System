'use client';
import { Icon } from '@/components/site2/Icon';
import { intlTag } from '@codela/shared/src/locales';
import Link from 'next/link';
import { useState } from 'react';
import { ApiError, api, listAll } from '@/lib/api';
import { enumLabel } from '@/lib/i18n';
import { ErrorBox, Loading, useApp, useAsync, type Rec } from '@/components/app/AppShell';

interface Status { profile: boolean; profileId: string | null; environment: 'preprod' | 'prod'; clientId: boolean; secret: boolean; secretsKey: boolean; signer: boolean; ready: boolean }
interface Doc { source: 'shop' | 'workshop' | 'return'; entity: 'sale' | 'invoice' | 'saleReturn'; id: string; code: string; total: number; at: string }
interface Issue { field: string; ar: string; en: string }
interface Preview { document: Record<string, unknown>; issues: Issue[]; total: number; docType: 'I' | 'C' }

/** Egyptian e-invoicing for the workshop and the parts shop: the registration checklist, the client secret (stored encrypted, never shown again),
 * and every sale, return and workshop invoice with its state at the Tax Authority: preview the exact document, send it, then follow its validation. */
export default function EInvoicePage() {
  const app = useApp(); const { locale } = app; const t = (ar: string, en: string) => (locale === 'ar' ? ar : en);
  const st = useAsync(() => api<Status>('/tenant/auto/eta/status').then((r) => r.data), []);
  const docs = useAsync(async () => {
    const [inv, rets] = await Promise.all([api<{ rows: { source: 'shop' | 'workshop'; id: string; code: string; total: number; at: string }[] }>('/tenant/auto/invoices').then((r) => r.data.rows), listAll<Rec>('saleReturn', 'sort=createdAt&dir=desc', 1)]);
    const list: Doc[] = [...inv.map((x) => ({ ...x, entity: (x.source === 'shop' ? 'sale' : 'invoice') as Doc['entity'] })), ...rets.map((r) => ({ source: 'return' as const, entity: 'saleReturn' as const, id: r.id, code: String(r.code), total: Number(r.data.refundAmount), at: r.createdAt }))];
    return list.sort((a, b) => b.at.localeCompare(a.at)).slice(0, 60);
  }, []);
  const subs = useAsync(() => listAll<Rec>('etaSubmission', 'sort=createdAt&dir=desc', 3), []);
  const [secret, setSecret] = useState(''); const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null); const [busy, setBusy] = useState(''); const [open, setOpen] = useState<{ id: string; p: Preview } | null>(null);
  if (!app.can('eInvoice.read')) return <div className="alert warn" role="alert">{t('لا تملك صلاحية الفاتورة الإلكترونية.', 'You cannot view e-invoicing.')}</div>;
  if (st.error) return <ErrorBox error={st.error} retry={st.reload} />; if (!st.data) return <Loading />;
  const s = st.data; const sub = app.entity('etaSubmission'); const stateOf = (id: string) => (subs.data ?? []).find((x) => x.data.refId === id);
  const fail = (x: unknown) => setMsg({ ok: false, text: x instanceof ApiError && x.fieldMessages ? Object.values(x.fieldMessages).map((m) => m[locale]).join(' · ') : (x as Error).message });
  async function saveSecret(e: React.FormEvent) { e.preventDefault(); setBusy('secret'); setMsg(null); try { await api('/tenant/auto/eta/credentials', { method: 'PUT', body: { clientSecret: secret } }); setSecret(''); setMsg({ ok: true, text: t('حُفظ الرمز السري مشفّرًا. لن يظهر مرة أخرى.', 'The secret is saved encrypted. It is never shown again.') }); st.reload(); } catch (x) { fail(x); } finally { setBusy(''); } }
  async function preview(d: Doc) { setBusy(d.id); setMsg(null); try { const r = await api<Preview>(`/tenant/auto/eta/document?entity=${d.entity}&id=${d.id}`); setOpen(open?.id === d.id ? null : { id: d.id, p: r.data }); } catch (x) { fail(x); } finally { setBusy(''); } }
  async function send(d: Doc) { setBusy(d.id); setMsg(null); try { await api('/tenant/auto/eta/submit', { method: 'POST', body: { entity: d.entity, id: d.id } }); setMsg({ ok: true, text: `${d.code} — ${t('أُرسلت إلى مصلحة الضرائب', 'sent to the Tax Authority')}` }); subs.reload(); } catch (x) { fail(x); subs.reload(); } finally { setBusy(''); } }
  async function refresh(id: string) { setBusy(id); try { await api(`/tenant/auto/eta/refresh/${id}`, { method: 'POST' }); subs.reload(); } catch (x) { fail(x); } finally { setBusy(''); } }
  const step = (ok: boolean, text: string, extra?: React.ReactNode) => <li style={{ display: 'flex', gap: 8, alignItems: 'baseline' }}><span aria-hidden style={{ flex: 'none' }}>{ok ? <Icon name="check" size={18} /> : <Icon name="circle" size={18} />}</span><span>{text}{extra}</span><span className="sr-only">{ok ? t('مكتمل', 'done') : t('غير مكتمل', 'not done')}</span></li>;
  const kind = (d: Doc) => (d.source === 'shop' ? t('بيع المحل', 'Shop sale') : d.source === 'workshop' ? t('فاتورة الورشة', 'Workshop invoice') : t('مرتجع (إشعار دائن)', 'Return (credit note)'));
  return (
    <>
      <h1 style={{ fontSize: '1.6rem', margin: 0 }}>{t('الفاتورة الإلكترونية (مصلحة الضرائب)', 'E-invoicing (Tax Authority)')}</h1>
      {msg && <div className={`alert ${msg.ok ? 'ok' : 'error'}`} role={msg.ok ? 'status' : 'alert'}>{msg.text}</div>}
      <section className="card stack" data-testid="eta-setup">
        <div className="row between" style={{ flexWrap: 'wrap' }}><b>{t('خطوات التفعيل', 'Getting ready')}</b><span className={`badge ${s.ready ? 'ok' : 'warn'}`} data-testid="eta-ready">{s.ready ? t('جاهز للإرسال', 'Ready to send') : t('غير مكتمل بعد', 'Not ready yet')} · {enumLabel(s.environment, locale, app.entity('etaProfile')?.fields.environment)}</span></div>
        <ol className="stack" style={{ listStyle: 'none', padding: 0, margin: 0, gap: 6 }}>
          {step(s.profile, t('بيانات التسجيل: الرقم الضريبي وكود النشاط والعنوان والكود الضريبي للأصناف — ', 'Registration: tax number, activity code, address and item code — '), <Link href={s.profileId ? `/app/e/etaProfile/${s.profileId}` : '/app/e/etaProfile/new'}>{s.profile ? t('تعديل', 'Edit') : t('إضافة', 'Add')}</Link>)}
          {step(s.clientId, t('معرّف العميل (Client ID) من بوابة الفاتورة الإلكترونية — يُكتب في بيانات التسجيل', 'Client ID from the e-invoice portal — entered in the registration'))}
          {step(s.secret, t('الرمز السري (Client Secret) — يُحفظ مشفّرًا', 'Client secret — stored encrypted'))}
          {s.environment === 'prod' && step(s.signer, t('خدمة التوقيع الإلكتروني (توكن الشركة) متصلة بالخادم', 'E-signature service (the company token) connected to the server'))}
        </ol>
        {!s.secretsKey && <p className="small muted" style={{ margin: 0 }}>{t('يحتاج الخادم مفتاح التشفير SECRETS_KEY قبل حفظ الرمز السري — يضبطه مسؤول التشغيل.', 'The server needs SECRETS_KEY before a secret can be stored — set by whoever runs the server.')}</p>}
        {app.can('tenant.settings') && <form className="row" style={{ flexWrap: 'wrap', alignItems: 'end' }} onSubmit={saveSecret}>
          <label className="field grow">{t('الرمز السري (Client Secret)', 'Client secret')}<input type="password" autoComplete="off" className="ltr" value={secret} onChange={(e) => setSecret(e.target.value)} placeholder={s.secret ? t('محفوظ — اكتب رمزًا جديدًا لتغييره', 'Saved — type a new one to replace it') : ''} /></label>
          <button className="btn primary" disabled={busy === 'secret' || secret.trim().length < 8}>{t('حفظ مشفّر', 'Save encrypted')}</button></form>}
      </section>
      <section className="card stack">
        <b>{t('المستندات', 'Documents')}</b>
        {docs.error ? <ErrorBox error={docs.error} retry={docs.reload} /> : !docs.data ? <Loading /> : !docs.data.length ? <p className="muted">{t('لا توجد فواتير بعد.', 'No invoices yet.')}</p> :
          <ul className="stack" data-testid="eta-docs" style={{ listStyle: 'none', padding: 0, margin: 0 }}>{docs.data.map((d) => { const x = stateOf(d.id); const status = x ? String(x.data.status) : ''; return (
            <li key={d.id} className="stack" style={{ borderBottom: '1px solid var(--line, #e5e7eb)', paddingBottom: 8 }} data-testid={`eta-${d.code}`}>
              <div className="row between" style={{ flexWrap: 'wrap', gap: 8 }}>
                <span><b className="mono">{d.code}</b> <span className="small muted">{kind(d)} · {new Date(d.at).toLocaleDateString(intlTag(locale, 'date'))}</span></span>
                <span className="row" style={{ gap: 6, flexWrap: 'wrap' }}><b className="mono">{app.money(d.total)}</b>
                  {status ? <span className={`badge ${status === 'valid' ? 'ok' : status === 'submitted' ? 'info' : 'bad'}`}>{enumLabel(status, locale, sub?.fields.status)}</span> : <span className="badge">{t('لم تُرسل', 'Not sent')}</span>}
                  <button className="btn sm" disabled={busy === d.id} aria-expanded={open?.id === d.id} onClick={() => void preview(d)}>{t('معاينة', 'Preview')}</button>
                  {(!status || status === 'rejected' || status === 'invalid') && app.can('eInvoice.create') && <button className="btn sm primary" disabled={busy === d.id || !s.ready} title={s.ready ? undefined : t('أكمل خطوات التفعيل أولًا', 'Finish getting ready first')} onClick={() => void send(d)}>{t('إرسال', 'Send')}</button>}
                  {status === 'submitted' && <button className="btn sm" disabled={busy === x!.id} onClick={() => void refresh(x!.id)}>{t('⟳ تحديث الحالة', '⟳ Check status')}</button>}</span></div>
              {x?.data.error ? <p className="small" style={{ margin: 0, color: 'var(--danger)' }}>{String(x.data.error)}</p> : null}
              {open?.id === d.id && <div className="stack" data-testid="eta-preview">
                {open.p.issues.length ? <div className="alert warn" role="status"><b>{t('قبل الإرسال:', 'Before sending:')}</b><ul style={{ margin: 0 }}>{open.p.issues.map((i) => <li key={i.field}>{i[locale]}</li>)}</ul></div> : <div className="alert ok" role="status">{t('المستند مكتمل ومطابق لقواعد المصلحة.', 'The document is complete and follows the Tax Authority rules.')}</div>}
                <details><summary className="small">{t('المستند كما سيُرسل (JSON)', 'The document as it will be sent (JSON)')}</summary><pre className="ltr small" style={{ maxHeight: 280, overflow: 'auto', whiteSpace: 'pre-wrap', wordBreak: 'break-all' }}>{JSON.stringify(open.p.document, null, 2)}</pre></details>
              </div>}
            </li>); })}</ul>}
      </section>
    </>
  );
}
