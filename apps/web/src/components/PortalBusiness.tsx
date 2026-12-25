'use client';
import { Icon } from '@/components/site2/Icon';
import { intlTag } from '@codela/shared/src/locales';
import { useCallback, useEffect, useState } from 'react';
import { ApiError, api } from '@/lib/api';
import { fmtMoney, type Locale } from '@/lib/i18n';
import { PlatformTag } from './PlatformTag';

type R = Record<string, any>;
interface Overview { customer: { name: string }; projects: R[]; content: R[]; contracts: R[]; quotations: R[]; invoices: R[]; messages: R[] }
type Msg = { ok: boolean; text: string } | null;
const safeUrl = (u: unknown) => (typeof u === 'string' && /^https:\/\//i.test(u) ? u : null);
/** Client-facing names for states (the portal is public, so it carries its own short dictionary instead of the staff field metadata). */
const L: Record<string, [string, string]> = {
  planning: ['تخطيط', 'Planning'], active: ['جارٍ التنفيذ', 'In progress'], on_hold: ['متوقف مؤقتًا', 'On hold'], completed: ['مكتمل', 'Completed'], todo: ['لم تبدأ', 'Not started'], doing: ['جارية', 'In progress'], done: ['تمت', 'Done'],
  submitted: ['بانتظار اعتمادك', 'Waiting for you'], approved: ['معتمد', 'Approved'], rejected: ['طُلب تعديل', 'Changes requested'], client_review: ['بانتظار اعتمادك', 'Waiting for you'], published: ['منشور', 'Published'],
  sent: ['بانتظار توقيعك', 'Waiting for your signature'], signed: ['موقّع', 'Signed'], terminated: ['منتهي', 'Terminated'], accepted: ['مقبول', 'Accepted'], expired: ['منتهي', 'Expired'],
  issued: ['مستحقة', 'Due'], partially_paid: ['مدفوعة جزئيًا', 'Partly paid'], paid: ['مدفوعة', 'Paid'], once: ['مرة واحدة', 'One-off'], monthly: ['شهريًا', 'Monthly'], yearly: ['سنويًا', 'Yearly'],
  post: ['منشور', 'Post'], carousel: ['ألبوم', 'Carousel'], reel: ['ريلز', 'Reel'], story: ['ستوري', 'Story'], video: ['فيديو', 'Video'], article: ['مقال', 'Article'],
};
const tone = (s: string) => (['approved', 'signed', 'paid', 'published', 'accepted', 'completed', 'done'].includes(s) ? 'ok' : ['submitted', 'client_review', 'sent', 'issued', 'partially_paid'].includes(s) ? 'warn' : s === 'rejected' ? 'bad' : 'info');

/** The Business client portal (plan 7.7): projects and their stages, things waiting for the client's approval, contracts and quotations, invoices and the conversation with the company. */
export function PortalBusiness({ site, locale, currency }: { site?: string; locale: Locale; currency: string }) {
  const t = (ar: string, en: string) => (locale === 'ar' ? ar : en); const lb = (s: unknown) => { const x = L[String(s)]; return x ? (locale === 'ar' ? x[0] : x[1]) : String(s ?? ''); };
  const money = (n: unknown) => fmtMoney(Number(n ?? 0), currency, locale); const date = (d: unknown) => (d ? new Date(String(d)).toLocaleDateString(intlTag(locale, 'date'), { day: 'numeric', month: 'short', year: 'numeric' }) : '—');
  const call = useCallback(<T,>(path: string, method = 'GET', body?: unknown) => api<T>(`/public/portal${path}`, { method, body, site, scope: 'portal' }), [site]);
  const [o, setO] = useState<Overview | null | undefined>(undefined); const [tab, setTab] = useState<'wait' | 'projects' | 'contracts' | 'invoices' | 'messages'>('wait'); const [msg, setMsg] = useState<Msg>(null); const [busy, setBusy] = useState(false);
  const [notes, setNotes] = useState<Record<string, string>>({}); const [sign, setSign] = useState<Record<string, { name: string; agree: boolean }>>({}); // per contract, so two waiting contracts never share a signature
  const sg = (id: string) => sign[id] ?? { name: '', agree: false }; const setSg = (id: string, v: Partial<{ name: string; agree: boolean }>) => setSign((m) => ({ ...m, [id]: { ...(m[id] ?? { name: '', agree: false }), ...v } })); const [text, setText] = useState('');
  const load = useCallback(() => call<Overview>('/business').then((r) => setO(r.data)).catch((e: ApiError) => setO(e.status === 404 ? null : undefined)), [call]);
  useEffect(() => { void load(); }, [load]);
  async function act(fn: () => Promise<unknown>, ok: string) { setBusy(true); setMsg(null); try { await fn(); setMsg({ ok: true, text: ok }); await load(); } catch (e) { setMsg({ ok: false, text: (e as ApiError).message }); } finally { setBusy(false); } }
  if (o === undefined) return <section className="card" role="status" aria-busy="true">{t('جارٍ التحميل…', 'Loading…')}</section>;
  if (o === null) return <section className="card"><p className="muted" style={{ margin: 0 }}>{t('لا يوجد ملف عميل مرتبط ببريدك بعد. تواصل مع الشركة لربط حسابك.', 'No client file is linked to your e-mail yet. Ask the company to link your account.')}</p></section>;

  const waitDel = o.projects.flatMap((p) => p.deliverables.filter((d: R) => d.status === 'submitted').map((d: R) => ({ ...d, project: p.name })));
  const waitContent = o.content.filter((c) => c.status === 'client_review'); const waitContracts = o.contracts.filter((c) => c.status === 'sent'); const waitQuotes = o.quotations.filter((q) => q.status === 'sent');
  const waiting = waitDel.length + waitContent.length + waitContracts.length + waitQuotes.length;
  const due = o.invoices.reduce((a, i) => a + Number(i.total ?? 0) - Number(i.paidAmount ?? 0), 0);
  const decide = (kind: 'deliverables' | 'content', id: string, decision: 'approve' | 'changes') => act(() => call(`/business/${kind}/${id}`, 'POST', { decision, note: notes[id] || undefined }), decision === 'approve' ? t('تم الاعتماد، شكرًا لك.', 'Approved — thank you.') : t('وصلت ملاحظاتك للفريق.', 'Your notes were sent to the team.'));
  const decisionBox = (kind: 'deliverables' | 'content', id: string) => (
    <div className="stack" style={{ gap: 6 }}>
      <textarea rows={2} placeholder={t('ملاحظاتك (مطلوبة عند طلب تعديل)', 'Your notes (needed when asking for changes)')} value={notes[id] ?? ''} onChange={(e) => setNotes((n) => ({ ...n, [id]: e.target.value }))} aria-label={t('ملاحظاتك', 'Your notes')} />
      <div className="row" style={{ gap: 6 }}><button className="btn primary sm" disabled={busy} onClick={() => decide(kind, id, 'approve')}>✓ {t('اعتماد', 'Approve')}</button><button className="btn sm" disabled={busy || !(notes[id] ?? '').trim()} onClick={() => decide(kind, id, 'changes')}><Icon name="pencil" size={16} /> {t('طلب تعديل', 'Ask for changes')}</button></div>
    </div>);
  const tabs: [typeof tab, string, number][] = [['wait', t('بانتظار قرارك', 'Needs your decision'), waiting], ['projects', t('مشاريعي', 'My projects'), 0], ['contracts', t('العقود وعروض الأسعار', 'Contracts & quotations'), 0], ['invoices', t('الفواتير', 'Invoices'), 0], ['messages', t('الرسائل', 'Messages'), 0]];
  return (
    <section className="pb" aria-label={t('بوابة العميل', 'Client portal')}>
      <div className="pb-hero"><div><h2>{t('أهلًا', 'Hello')} {o.customer.name}</h2><p>{waiting ? t(`لديك ${waiting} عنصر بانتظار قرارك`, `${waiting} item(s) need your decision`) : t('كل شيء على ما يرام، لا شيء بانتظارك الآن.', 'All good — nothing is waiting for you right now.')}</p></div>
        <div className="pb-nums"><div><span>{t('مشاريع جارية', 'Active projects')}</span><b>{o.projects.filter((p) => p.status !== 'completed').length}</b></div><div><span>{t('بانتظار قرارك', 'Waiting for you')}</span><b>{waiting}</b></div><div><span>{t('مستحق عليك', 'You owe')}</span><b className="mono">{money(due)}</b></div><div><span>{t('محتوى منشور', 'Published content')}</span><b>{o.content.filter((c) => c.status === 'published').length}</b></div></div></div>
      <div className="pb-tabs" role="tablist">{tabs.map(([k, l, n]) => <button key={k} role="tab" aria-selected={tab === k} onClick={() => { setTab(k); setMsg(null); }}>{l}{n > 0 && <span className="dot">{n}</span>}</button>)}</div>
      {msg && <div className={`alert ${msg.ok ? 'ok' : 'error'}`} role={msg.ok ? 'status' : 'alert'}>{msg.text}</div>}

      {tab === 'wait' && (<div className="stack">
        {!waiting && <div className="card empty"><b><Icon name="award" size={16} /> {t('لا شيء بانتظارك', 'Nothing is waiting for you')}</b><span className="muted">{t('سنرسل لك بريدًا عندما يجهز شيء لمراجعتك.', 'We will e-mail you when something is ready for your review.')}</span></div>}
        {waitDel.map((d) => <article key={d.id} className="pb-item wait"><div className="row between"><b><Icon name="box" size={16} /> {d.title}</b><span className="badge warn">{lb('submitted')}</span></div><span className="small muted">{t('مشروع', 'Project')}: {d.project}</span>{safeUrl(d.fileUrl) && <a href={safeUrl(d.fileUrl)!} target="_blank" rel="noreferrer"><Icon name="link" size={16} /> {t('افتح الملف', 'Open the file')}</a>}{decisionBox('deliverables', d.id)}</article>)}
        {waitContent.map((c) => <article key={c.id} className="pb-item wait"><div className="row between"><span className="row" style={{ gap: 6 }}><PlatformTag p={String(c.platform)} /><b>{c.title}</b></span><span className="small">{lb(c.format)} · {date(c.publishDate)}</span></div>{c.caption && <p className="small" style={{ margin: 0, whiteSpace: 'pre-wrap' }}>{c.caption}</p>}{safeUrl(c.finalUrl) && <a href={safeUrl(c.finalUrl)!} target="_blank" rel="noreferrer"><Icon name="link" size={16} /> {t('معاينة التصميم / الفيديو', 'Preview the design / video')}</a>}{decisionBox('content', c.id)}</article>)}
        {waitQuotes.map((q) => <article key={q.id} className="pb-item wait"><div className="row between"><b><Icon name="receipt" size={16} /> {q.title} <span className="mono small muted">{q.code}</span></b><b className="mono">{money(q.total)}</b></div>{q.validUntil && <span className="small muted">{t('صالح حتى', 'Valid until')} {date(q.validUntil)}</span>}
          <ul className="small" style={{ margin: 0 }}>{(q.lines ?? []).map((l: R, i: number) => <li key={i}>{l.description} × {l.qty} — <span className="mono">{money(Number(l.qty) * Number(l.unitPrice))}</span></li>)}</ul>
          <div className="row" style={{ gap: 6 }}><button className="btn primary sm" disabled={busy} onClick={() => act(() => call(`/business/quotations/${q.id}`, 'POST', { decision: 'accept' }), t('تم قبول العرض، سنتواصل معك لبدء العمل.', 'Quotation accepted — we will be in touch to start.'))}>✓ {t('قبول العرض', 'Accept')}</button><button className="btn sm" disabled={busy} onClick={() => act(() => call(`/business/quotations/${q.id}`, 'POST', { decision: 'reject' }), t('تم تسجيل رفضك للعرض.', 'Quotation declined.'))}>{t('رفض', 'Decline')}</button></div></article>)}
        {waitContracts.map((c) => <article key={c.id} className="pb-item wait"><div className="row between"><b><Icon name="file" size={16} /> {c.title} <span className="mono small muted">{c.code}</span></b><b className="mono">{money(c.value)} <span className="small muted">{lb(c.billing)}</span></b></div>
          <span className="small muted">{date(c.startDate)} → {date(c.endDate)}</span>{c.terms && <details><summary>{t('اقرأ بنود العقد', 'Read the terms')}</summary><p className="small" style={{ whiteSpace: 'pre-wrap' }}>{c.terms}</p></details>}
          <div className="grid g2"><label className="field">{t('اكتب اسمك الكامل للتوقيع', 'Type your full name to sign')}<input value={sg(c.id).name} onChange={(e) => setSg(c.id, { name: e.target.value })} autoComplete="name" /></label>
            <label className="row small" style={{ gap: 6 }}><input type="checkbox" checked={sg(c.id).agree} onChange={(e) => setSg(c.id, { agree: e.target.checked })} /> {t('قرأت البنود وأوافق عليها', 'I have read and agree to the terms')}</label></div>
          <div><button className="btn primary sm" disabled={busy || sg(c.id).name.trim().length < 3 || !sg(c.id).agree} onClick={() => act(() => call(`/business/contracts/${c.id}/sign`, 'POST', { name: sg(c.id).name.trim(), agree: true }), t('تم توقيع العقد.', 'Contract signed.'))}><Icon name="pencil" size={16} /> {t('توقيع العقد', 'Sign the contract')}</button></div></article>)}
      </div>)}

      {tab === 'projects' && (<div className="stack">
        {!o.projects.length && <div className="card empty"><b>{t('لا توجد مشاريع بعد', 'No projects yet')}</b></div>}
        {o.projects.map((p) => <article key={p.id} className="card pb-proj">
          <div className="row between"><b style={{ fontSize: '1.1rem' }}>{p.name} <span className="mono small muted">{p.code}</span></b><span className={`badge ${tone(p.status)}`}>{lb(p.status)}</span></div>
          <div className="row between small"><span>{t('نسبة الإنجاز', 'Progress')}</span><b className="mono">{Number(p.progress ?? 0)}%</b></div><div className="bar"><i style={{ width: `${Number(p.progress ?? 0)}%` }} /></div>
          <span className="small muted">{date(p.startDate)} → {date(p.endDate)} · {t('المهام المنجزة', 'Tasks done')} {p.doneCount ?? 0}/{p.taskCount ?? 0}</span>
          {p.stages.length > 0 && <div className="steps">{p.stages.map((s: R) => <span key={s.id} className={s.status}>{s.name}<br /><small className="muted">{lb(s.status)}</small></span>)}</div>}
          {p.deliverables.length > 0 && <div className="stack" style={{ gap: 4 }}><b className="small">{t('التسليمات', 'Deliverables')}</b>{p.deliverables.map((d: R) => <div key={d.id} className="row between small"><span>{safeUrl(d.fileUrl) ? <a href={safeUrl(d.fileUrl)!} target="_blank" rel="noreferrer">{d.title}</a> : d.title}{d.clientNote ? <span className="muted"> · {d.clientNote}</span> : null}</span><span className={`badge ${tone(d.status)}`}>{lb(d.status)}</span></div>)}</div>}
        </article>)}
        {o.content.length > 0 && <article className="card stack"><b>{t('المحتوى المعتمد والمنشور', 'Approved & published content')}</b>{o.content.filter((c) => c.status !== 'client_review').map((c) => <div key={c.id} className="row between small"><span className="row" style={{ gap: 6 }}><PlatformTag p={String(c.platform)} />{c.title}</span><span>{date(c.publishDate)} <span className={`badge ${tone(c.status)}`}>{lb(c.status)}</span></span></div>)}</article>}
      </div>)}

      {tab === 'contracts' && (<div className="grid g2">
        {[...o.contracts.map((c): R => ({ ...c, k: 'contract' })), ...o.quotations.map((q): R => ({ ...q, k: 'quote' }))].map((x) => <article key={x.id} className="pb-item"><div className="row between"><b><Icon name={x.k === 'contract' ? 'file' : 'receipt'} size={16} /> {x.title}</b><span className={`badge ${tone(x.status)}`}>{lb(x.status)}</span></div><span className="mono small muted">{x.code}</span><b className="mono">{money(x.k === 'contract' ? x.value : x.total)}{x.k === 'contract' && <span className="small muted"> {lb(x.billing)}</span>}</b>{x.signedBy && <span className="small"><Icon name="pencil" size={16} /> {x.signedBy} — {date(x.signedAt)}</span>}</article>)}
        {!o.contracts.length && !o.quotations.length && <div className="card empty"><b>{t('لا توجد عقود أو عروض بعد', 'No contracts or quotations yet')}</b></div>}
      </div>)}

      {tab === 'invoices' && (o.invoices.length ? <div className="table-wrap"><table><thead><tr><th scope="col">{t('الفاتورة', 'Invoice')}</th><th scope="col">{t('الإجمالي', 'Total')}</th><th scope="col">{t('المدفوع', 'Paid')}</th><th scope="col">{t('المتبقي', 'Remaining')}</th><th scope="col">{t('الحالة', 'Status')}</th></tr></thead>
        <tbody>{o.invoices.map((i) => <tr key={i.id}><td className="mono">{i.code}</td><td className="mono">{money(i.total)}</td><td className="mono">{money(i.paidAmount)}</td><td className="mono">{money(Number(i.total) - Number(i.paidAmount ?? 0))}</td><td><span className={`badge ${tone(i.status)}`}>{lb(i.status)}</span></td></tr>)}</tbody></table></div>
        : <div className="card empty"><b>{t('لا توجد فواتير', 'No invoices')}</b></div>)}

      {tab === 'messages' && (<div className="card stack">
        <div className="chat" aria-live="polite">{[...o.messages].reverse().map((m) => <div key={m.id} className={`bubble ${m.direction}`}>{m.body}<small>{new Date(m.createdAt).toLocaleString(intlTag(locale, 'date'), { dateStyle: 'medium', timeStyle: 'short' })}</small></div>)}{!o.messages.length && <p className="muted">{t('ابدأ المحادثة مع فريق العمل.', 'Start the conversation with the team.')}</p>}</div>
        <div className="row" style={{ gap: 6 }}><textarea rows={2} style={{ flex: 1 }} value={text} maxLength={3000} onChange={(e) => setText(e.target.value)} placeholder={t('اكتب رسالتك…', 'Write your message…')} aria-label={t('رسالتك', 'Your message')} />
          <button className="btn primary" disabled={busy || !text.trim()} onClick={() => act(async () => { await call('/business/messages', 'POST', { body: text.trim() }); setText(''); }, t('تم الإرسال.', 'Sent.'))}>{t('إرسال', 'Send')}</button></div>
      </div>)}
    </section>
  );
}
