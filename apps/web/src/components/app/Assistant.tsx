'use client';
import { Icon } from '@/components/site2/Icon';
import Link from 'next/link';
import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import { api, type ApiError } from '@/lib/api';
import { useI18n } from '../Providers';
import { useApp } from './AppShell';

/**
 * Codela AI assistant (CODELA 2.0 phase 2): a button in the dashboard top bar that opens a side panel. It is part of the
 * dashboard shell only (never the public sites), adds no menu entry, and works at phone and desktop widths, in RTL and LTR.
 * Answers are read with the user's own permissions; a suggested change is shown as a card and runs only when the user confirms it.
 */
interface Status { agents: { id: string; ar: string; en: string; enabled: boolean }[]; provider: string | null; configured: boolean; enabled: boolean; canManage: boolean; medical: boolean; medicalConsent: boolean; budget: { limitMicros: number; ownLimitMicros: number | null; platformLimitMicros: number; spentMicros: number } }
interface Proposal { id: string; kind: 'create' | 'update' | 'create_many'; entity: string; recordId: string | null; data: Record<string, unknown>; state?: 'done' | 'dismissed' | 'busy'; resultId?: string; saved?: number; failed?: { index: number; message: string }[]; error?: string }
interface Turn { role: 'user' | 'assistant'; text: string; proposals?: Proposal[]; error?: boolean }
const usd = (micros: number) => `$${(micros / 1_000_000).toFixed(2)}`;

export function AssistantButton() {
  const { locale } = useI18n(); const [open, setOpen] = useState(false); const btn = useRef<HTMLButtonElement>(null); const ar = locale === 'ar';
  return <>
    <button ref={btn} type="button" className="btn sm" aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen((o) => !o)} data-testid="ai-open" title={ar ? 'المساعد الذكي' : 'AI assistant'}>
      <Icon name="sparkles" size={20} /> <span className="ai-label">{ar ? 'المساعد' : 'Assistant'}</span>
    </button>
    {open && <AssistantPanel onClose={() => { setOpen(false); btn.current?.focus(); }} />}
  </>;
}

function AssistantPanel({ onClose }: { onClose: () => void }) {
  const { locale } = useI18n(); const app = useApp(); const ar = locale === 'ar'; const L = (a: string, e: string) => (ar ? a : e);
  const [status, setStatus] = useState<Status | null>(null); const [err, setErr] = useState<string | null>(null);
  const [turns, setTurns] = useState<Turn[]>([]); const [q, setQ] = useState(''); const [agent, setAgent] = useState(''); const [busy, setBusy] = useState(false);
  const panel = useRef<HTMLDivElement>(null); const input = useRef<HTMLTextAreaElement>(null); const log = useRef<HTMLDivElement>(null);
  const load = () => api<Status>('/tenant/ai/status').then((r) => setStatus(r.data)).catch((e: ApiError) => setErr(e.message));
  useEffect(() => { void load(); }, []);
  useEffect(() => { (input.current ?? panel.current)?.focus(); }, [status?.enabled]);
  useEffect(() => { log.current?.scrollTo({ top: log.current.scrollHeight }); }, [turns]);
  // Escape closes; Tab stays inside the panel while it is open
  const onKey = (e: KeyboardEvent) => {
    if (e.key === 'Escape') { e.stopPropagation(); onClose(); return; }
    if (e.key !== 'Tab' || !panel.current) return;
    const f = [...panel.current.querySelectorAll<HTMLElement>('button:not([disabled]), textarea, input, select, a[href]')]; if (!f.length) return;
    if (e.shiftKey && document.activeElement === f[0]) { e.preventDefault(); f.at(-1)!.focus(); } else if (!e.shiftKey && document.activeElement === f.at(-1)) { e.preventDefault(); f[0].focus(); }
  };

  async function send(e?: FormEvent) {
    e?.preventDefault(); const text = q.trim(); if (!text || busy) return;
    const history = turns.filter((t) => !t.error).slice(-10).map((t) => ({ role: t.role, text: t.text.slice(0, 4000) }));
    setTurns((t) => [...t, { role: 'user', text }]); setQ(''); setBusy(true);
    try {
      const r = await api<{ reply: string; proposals: Proposal[]; usage: { spentMicros: number; limitMicros: number } }>('/tenant/ai/chat', { method: 'POST', body: { ...(agent ? { agent } : {}), message: text, history } });
      setTurns((t) => [...t, { role: 'assistant', text: r.data.reply, proposals: r.data.proposals }]);
      setStatus((s) => (s ? { ...s, budget: { ...s.budget, spentMicros: r.data.usage.spentMicros, limitMicros: r.data.usage.limitMicros } } : s));
    } catch (x) { setTurns((t) => [...t, { role: 'assistant', text: (x as ApiError).message, error: true }]); }
    finally { setBusy(false); input.current?.focus(); }
  }
  const patchProposal = (id: string, p: Partial<Proposal>) => setTurns((ts) => ts.map((t) => ({ ...t, proposals: t.proposals?.map((x) => (x.id === id ? { ...x, ...p } : x)) })));
  async function decide(p: Proposal, action: 'confirm' | 'dismiss') {
    patchProposal(p.id, { state: 'busy', error: undefined });
    try {
      const r = await api<{ id?: string; created?: string[]; failed?: { index: number; message: string }[] }>(`/tenant/ai/proposals/${p.id}/${action}`, { method: 'POST' });
      patchProposal(p.id, { state: action === 'confirm' ? 'done' : 'dismissed', resultId: r.data?.id ?? p.recordId ?? undefined, saved: r.data?.created?.length, failed: r.data?.failed });
    }
    catch (x) { patchProposal(p.id, { state: undefined, error: (x as ApiError).message }); }
  }
  async function save(body: Record<string, unknown>) {
    try { await api('/tenant/ai/settings', { method: 'PUT', body }); await load(); } catch (x) { setErr((x as ApiError).message); }
  }

  const fieldLabel = (entity: string, k: string) => { const f = app.entity(entity)?.fields[k]; return (ar ? f?.labelAr : f?.labelEn) ?? k; };
  const valueText = (entity: string, k: string, v: unknown) => {
    const f = app.entity(entity)?.fields[k];
    if (f?.type === 'money' && typeof v === 'number') return app.money(v);
    if (f?.type === 'enum' && typeof v === 'string') { const l = f.valueLabels?.[v]; return l ? (ar ? l[0] : l[1]) : v; }
    if (f?.type === 'ref') return app.refTitle(f.entity, v);
    if (typeof v === 'boolean') return v ? L('نعم', 'Yes') : L('لا', 'No');
    if (Array.isArray(v)) return v.map((x) => (x && typeof x === 'object' ? Object.values(x).join(' ') : String(x))).join(' · ');
    return typeof v === 'object' ? JSON.stringify(v) : String(v ?? '—');
  };
  const items = (p: Proposal) => (Array.isArray(p.data.items) ? (p.data.items as Record<string, unknown>[]) : []);
  const fields = (entity: string, data: Record<string, unknown>) => <dl className="small" style={{ margin: 0, display: 'grid', gridTemplateColumns: 'auto 1fr', gap: '2px 10px' }}>
    {Object.entries(data).filter(([, v]) => v !== undefined && v !== null).map(([k, v]) => <div key={k} style={{ display: 'contents' }}><dt className="muted">{fieldLabel(entity, k)}</dt><dd style={{ margin: 0 }} dir="auto">{valueText(entity, k, v)}</dd></div>)}
  </dl>;
  const entityName = (k: string) => { const e = app.entity(k); return e ? app.label(e) : k; };
  const b = status?.budget;
  const vendor = status?.provider === 'openai' ? 'OpenAI-compatible' : 'Anthropic';

  return (
    <div className="ai-overlay" onClick={onClose}>
      <div ref={panel} className="ai-panel" role="dialog" aria-modal="true" aria-labelledby="ai-title" tabIndex={-1} onKeyDown={onKey} onClick={(e) => e.stopPropagation()}>
        <div className="row between">
          <h2 id="ai-title" style={{ margin: 0, fontSize: '1.1rem' }}><Icon name="sparkles" size={20} /> {L('المساعد الذكي', 'AI assistant')}</h2>
          <button type="button" className="btn sm" onClick={onClose} aria-label={L('إغلاق', 'Close')}>✕</button>
        </div>
        {err && <div className="alert error" role="alert">{err}</div>}
        {!status && !err && <div className="skeleton" style={{ height: 80 }} aria-busy="true" />}
        {status && !status.configured && <div className="alert warn" role="status" data-testid="ai-not-configured">
          <b>{L('المساعد الذكي غير مُعَدّ بعد', 'The AI assistant is not set up yet')}</b>
          <p className="small" style={{ margin: '6px 0 0' }}>{L('لم يُضف مفتاح خدمة الذكاء الاصطناعي على المنصة بعد. باقي النظام يعمل بشكل عادي.', 'The platform has no AI service key yet. Everything else works as usual.')}</p>
        </div>}
        {status?.configured && !status.enabled && (status.canManage ? <div className="stack" style={{ gap: 10 }}>
          <p style={{ margin: 0 }}>{L('المساعد يجيب عن أسئلة فريقك من بيانات نشاطك، بصلاحيات كل مستخدم فقط، ولا يغيّر أي شيء إلا بعد تأكيد المستخدم.', 'The assistant answers your team\'s questions from your business data, with each user\'s own permissions only, and changes nothing unless the user confirms.')}</p>
          <p className="small muted" style={{ margin: 0 }}>{L(`عند التشغيل تُرسل الأسئلة والبيانات اللازمة للإجابة إلى مزوّد الذكاء الاصطناعي (${vendor}) لمعالجتها. الحقول الحساسة لا تُرسل.`, `When on, questions and the data needed to answer them are sent to the AI provider (${vendor}) for processing. Sensitive fields are never sent.`)}</p>
          <button type="button" className="btn primary" onClick={() => void save({ enabled: true })}>{L('تشغيل المساعد', 'Turn on the assistant')}</button>
        </div> : <div className="alert" role="status">{L('المساعد متوقف لهذا النشاط. اطلب من المالك تشغيله.', 'The assistant is off for this business. Ask the owner to turn it on.')}</div>)}

        {status?.configured && status.enabled && <>
          {status.medical && !status.medicalConsent && <div className="alert warn small" role="status">{L('بيانات المرضى لا تُرسل للمساعد إلا بموافقة صريحة من المالك. يمكنه الآن الإجابة عن الأرقام العامة فقط.', 'Patient data is not sent to the assistant without the owner\'s explicit consent. It can answer only overall figures for now.')}</div>}
          {status.agents.some((g) => g.enabled) && <label className="field small">{L('الوكيل', 'Agent')}
            <select value={agent} disabled={busy} onChange={(e) => { setAgent(e.target.value); setTurns([]); }}>
              <option value="">{L('المساعد العام', 'General assistant')}</option>
              {status.agents.filter((g) => g.enabled).map((g) => <option key={g.id} value={g.id}>{ar ? g.ar : g.en}</option>)}
            </select>
          </label>}
          <div ref={log} className="ai-log stack" aria-live="polite" aria-busy={busy}>
            {!turns.length && <div className="muted small stack" style={{ gap: 6 }}>
              <span>{L('اسأل عن بياناتك، مثل:', 'Ask about your data, for example:')}</span>
              {[L('ما المتأخر هذا الأسبوع؟', 'What is overdue this week?'), L('لخّص أرقام اليوم', 'Summarise today\'s figures'), L('أضف عميلًا اسمه…', 'Add a customer named…')].map((s) =>
                <button key={s} type="button" className="btn sm" style={{ justifySelf: 'start' }} onClick={() => { setQ(s); input.current?.focus(); }}>{s}</button>)}
            </div>}
            {turns.map((t, i) => <div key={i} className={`ai-msg ${t.role}${t.error ? ' error' : ''}`} role={t.error ? 'alert' : undefined}>
              <span className="sr-only">{t.role === 'user' ? L('أنت:', 'You:') : L('المساعد:', 'Assistant:')}</span>
              <div style={{ whiteSpace: 'pre-wrap' }} dir="auto">{t.text}</div>
              {t.proposals?.map((p) => <div key={p.id} className="card stack ai-proposal" style={{ gap: 8 }}>
                <b>{p.kind === 'create' ? L('اقتراح إضافة', 'Suggested new') : p.kind === 'create_many' ? L(`اقتراح إضافة ${items(p).length} —`, `Suggested ${items(p).length} new`) : L('اقتراح تعديل', 'Suggested change to')} {entityName(p.entity)}</b>
                {p.kind === 'create_many'
                  ? <ol className="small stack" style={{ margin: 0, paddingInlineStart: 20, gap: 6 }}>{items(p).map((it, n) => <li key={n}>{fields(p.entity, it)}</li>)}</ol>
                  : fields(p.entity, p.data)}
                {p.error && <div className="alert error small" role="alert">{p.error}</div>}
                {p.state === 'done' && p.failed?.length ? <div className="alert warn small" role="status">{L(`لم يُحفظ ${p.failed.length}:`, `${p.failed.length} not saved:`)} {p.failed.map((f) => `#${f.index + 1} ${f.message}`).join(' · ')}</div> : null}
                {p.state === 'done' ? <span className="alert ok small" role="status">{p.saved != null ? L(`تم حفظ ${p.saved} ✔`, `${p.saved} saved ✔`) : L('تم الحفظ ✔', 'Saved ✔')} {p.resultId && p.kind !== 'create_many' && <Link href={`/app/e/${p.entity}/${p.resultId}`} onClick={onClose}>{L('فتح', 'Open')}</Link>}</span>
                  : p.state === 'dismissed' ? <span className="muted small">{L('تم التجاهل', 'Dismissed')}</span>
                  : <div className="row" style={{ gap: 8 }}>
                    <button type="button" className="btn sm primary" disabled={p.state === 'busy'} onClick={() => void decide(p, 'confirm')}>{L('تأكيد وحفظ', 'Confirm & save')}</button>
                    <button type="button" className="btn sm" disabled={p.state === 'busy'} onClick={() => void decide(p, 'dismiss')}>{L('تجاهل', 'Dismiss')}</button>
                  </div>}
              </div>)}
            </div>)}
            {busy && <div className="ai-msg assistant muted" role="status">{L('جارٍ التفكير…', 'Thinking…')}</div>}
          </div>
          <form className="stack" style={{ gap: 8 }} onSubmit={send}>
            <label className="sr-only" htmlFor="ai-q">{L('سؤالك', 'Your question')}</label>
            <textarea id="ai-q" ref={input} rows={2} value={q} maxLength={2000} dir="auto" placeholder={L('اكتب سؤالك… (Enter للإرسال)', 'Type your question… (Enter to send)')}
              onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); void send(); } }} />
            <div className="row between">
              {b && <span className="small muted" title={L('الاستخدام هذا الشهر', 'Used this month')}>{L('الاستخدام', 'Usage')}: <span className="mono">{usd(b.spentMicros)} / {usd(b.limitMicros)}</span></span>}
              <button type="submit" className="btn primary sm" disabled={busy || !q.trim()}>{L('إرسال', 'Send')}</button>
            </div>
          </form>
          {status.canManage && <details className="small">
            <summary>{L('إعدادات المساعد', 'Assistant settings')}</summary>
            <div className="stack" style={{ gap: 8, marginTop: 8 }}>
              <label className="field">{L('الحد الشهري (دولار)', 'Monthly limit (USD)')}
                <input type="number" min={0} max={b ? b.platformLimitMicros / 1_000_000 : undefined} step="0.5" defaultValue={b?.ownLimitMicros != null ? b.ownLimitMicros / 1_000_000 : ''}
                  placeholder={b ? usd(b.platformLimitMicros) : ''} onBlur={(e) => void save({ monthlyBudgetUsd: e.target.value === '' ? null : Number(e.target.value) })} />
                <span className="hint">{L('لا يتجاوز حد المنصة', 'Cannot exceed the platform limit')} {b && usd(b.platformLimitMicros)}</span>
              </label>
              {status.medical && <label className="row" style={{ gap: 8 }}><input type="checkbox" checked={status.medicalConsent} onChange={(e) => void save({ medicalConsent: e.target.checked })} />
                {L('أوافق على إرسال بيانات المرضى اللازمة للإجابة إلى مزوّد الذكاء الاصطناعي', 'I consent to sending the patient data needed for answers to the AI provider')}</label>}
              {status.agents.length > 0 && <fieldset className="stack" style={{ gap: 4 }}>
                <legend>{L('الوكلاء المسموح بهم', 'Allowed agents')}</legend>
                {status.agents.map((g) => <label key={g.id} className="row" style={{ gap: 8 }}><input type="checkbox" checked={g.enabled} onChange={(e) => {
                  const off = status.agents.filter((x) => (x.id === g.id ? !e.target.checked : !x.enabled)).map((x) => x.id);
                  if (g.id === agent && !e.target.checked) { setAgent(''); setTurns([]); }
                  void save({ disabledAgents: off });
                }} />{ar ? g.ar : g.en}</label>)}
              </fieldset>}
              <button type="button" className="btn sm" onClick={() => void save({ enabled: false })}>{L('إيقاف المساعد', 'Turn off the assistant')}</button>
            </div>
          </details>}
        </>}
      </div>
    </div>
  );
}
