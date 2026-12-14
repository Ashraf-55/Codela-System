'use client';
import { useEffect, useState } from 'react';
import { api, ApiError } from '@/lib/api';
import { enumLabel } from '@/lib/i18n';
import { ErrorBox, Loading, useApp, useAsync, type Rec } from '@/components/app/AppShell';

type List = { data: Rec[] };
const COLS = ['todo', 'doing', 'review', 'done'] as const;
const safe = (p: Promise<List>): Promise<List> => p.then((r) => ({ data: r.data })).catch(() => ({ data: [] })); // a role without access to a section simply sees it empty
const ymd = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

/** Business: projects and tasks in one place - the project at a glance, and its tasks as a Kanban board, a list or a calendar. */
export default function Work() {
  const app = useApp(); const { locale } = app; const t = (ar: string, en: string) => (locale === 'ar' ? ar : en);
  const [pid, setPid] = useState(''); const [view, setView] = useState<'kanban' | 'list' | 'calendar'>('kanban'); const [month, setMonth] = useState(() => { const n = new Date(); return new Date(n.getFullYear(), n.getMonth(), 1); });
  const [msg, setMsg] = useState<string | null>(null); const [title, setTitle] = useState(''); const [assignee, setAssignee] = useState(''); const [due, setDue] = useState(''); const [stage, setStage] = useState(''); const [invDesc, setInvDesc] = useState(''); const [invAmt, setInvAmt] = useState('');
  useEffect(() => { app.ensureRefs(['employee', 'project', 'customer']); }, [app]);
  const projects = useAsync<List>(() => safe(api<Rec[]>('/tenant/p/project?pageSize=100&sort=createdAt&dir=desc')), []);
  const tasks = useAsync<List>(() => safe(api<Rec[]>(`/tenant/p/task?pageSize=200${pid ? `&projectId=${pid}` : ''}`)), [pid]);
  const det = useAsync<{ stages: List; costs: List; deliverables: List; team: List; invoices: List; payments: List }>(async () => pid ? ({
    stages: await safe(api<Rec[]>(`/tenant/p/projectStage?projectId=${pid}&pageSize=100`)), costs: await safe(api<Rec[]>(`/tenant/p/projectCost?projectId=${pid}&pageSize=200`)),
    invoices: await safe(api<Rec[]>(`/tenant/p/invoice?projectId=${pid}&pageSize=100`)), payments: await safe(api<Rec[]>('/tenant/p/payment?pageSize=200')), deliverables: await safe(api<Rec[]>(`/tenant/p/deliverable?projectId=${pid}&pageSize=100`)), team: await safe(api<Rec[]>(`/tenant/p/projectMember?projectId=${pid}&pageSize=100`)) }) : ({ stages: { data: [] }, costs: { data: [] }, deliverables: { data: [] }, team: { data: [] }, invoices: { data: [] }, payments: { data: [] } }), [pid]);
  if (projects.error) return <ErrorBox error={projects.error} retry={projects.reload} />; if (!projects.data || !tasks.data) return <Loading />;
  const proj = projects.data.data.find((p) => p.id === pid); const rows = tasks.data.data; const d = det.data;
  const fail = (e: unknown) => setMsg(e instanceof ApiError ? e.message : t('حدث خطأ', 'Something went wrong'));
  async function move(task: Rec, status: string) { if (task.data.status === status) return; setMsg(null); try { await api(`/tenant/p/task/${task.id}`, { method: 'PATCH', body: { status } }); tasks.reload(); projects.reload(); } catch (e) { fail(e); } }
  async function add() { if (!title.trim()) return; setMsg(null); try { await api('/tenant/p/task', { method: 'POST', body: { title: title.trim(), ...(pid ? { projectId: pid } : {}), ...(stage ? { stageId: stage } : {}), ...(assignee ? { assigneeId: assignee } : {}), ...(due ? { dueDate: due } : {}) } }); setTitle(''); setDue(''); tasks.reload(); projects.reload(); } catch (e) { fail(e); } }
  const today = ymd(new Date()); const late = (r: Rec) => r.data.status !== 'done' && r.data.dueDate && String(r.data.dueDate) < today;
  const card = (r: Rec) => (
    <div key={r.id} className="card" draggable onDragStart={(e) => e.dataTransfer.setData('text/plain', r.id)} style={{ padding: 10, display: 'grid', gap: 4, borderInlineStart: `4px solid ${late(r) ? 'var(--danger, #c0392b)' : 'transparent'}` }}>
      <b>{String(r.data.title)}</b>
      <span className="muted small">{app.refTitle('employee', r.data.assigneeId)}{r.data.dueDate ? ` · ${String(r.data.dueDate)}` : ''}{r.data.priority === 'high' ? ' · 🔥' : ''}</span>
      <div className="row" style={{ gap: 4 }}>{COLS.filter((c) => c !== r.data.status).map((c) => <button key={c} className="btn small" onClick={() => move(r, c)}>{enumLabel(c, locale)}</button>)}</div>
    </div>);
  const spent = Number(proj?.data.spent ?? 0), budget = Number(proj?.data.budget ?? 0), invoiced = Number(proj?.data.invoiced ?? 0), collected = Number(proj?.data.collected ?? 0);
  async function quickInvoice() { const amount = Math.round(Number(invAmt) * 100); if (!proj || !invDesc.trim() || !(amount > 0)) return; setMsg(null); try { const r = await api<Rec>('/tenant/p/invoice', { method: 'POST', body: { customerId: proj.data.customerId, projectId: proj.id, lines: [{ description: invDesc.trim(), unitPrice: amount, qty: 1 }] } }); await api(`/tenant/p/invoice/${r.data.id}`, { method: 'PATCH', body: { status: 'issued' } }); setInvDesc(''); setInvAmt(''); det.reload(); projects.reload(); } catch (e) { fail(e); } }
  const printUrl = (kind: 'invoice' | 'receipt', id: string) => `/api/v1/tenant/business/${kind}/${id}?lang=${locale}`;
  const first = new Date(month.getFullYear(), month.getMonth(), 1); const days = new Date(month.getFullYear(), month.getMonth() + 1, 0).getDate(); const lead = first.getDay();
  return (
    <>
      <div className="row between" style={{ flexWrap: 'wrap', gap: 8 }}>
        <h1 style={{ fontSize: '1.6rem', margin: 0 }}>{t('المشاريع والمهام', 'Projects & tasks')}</h1>
        <select aria-label={t('المشروع', 'Project')} value={pid} onChange={(e) => setPid(e.target.value)}><option value="">{t('كل المهام', 'All tasks')}</option>{projects.data.data.map((p) => <option key={p.id} value={p.id}>{String(p.data.name)}</option>)}</select>
      </div>
      {proj && (
        <section className="card" style={{ display: 'grid', gap: 8 }}>
          <div className="row between"><b>{String(proj.data.name)} <span className="muted small">{enumLabel(String(proj.data.status), locale)} · {app.refTitle('customer', proj.data.customerId)}</span></b><span className="mono">{Number(proj.data.progress ?? 0)}%</span></div>
          <div className="bar"><i style={{ width: `${Number(proj.data.progress ?? 0)}%` }} /></div>
          <div className="row" style={{ gap: 16, flexWrap: 'wrap' }}>
            <span>{t('الميزانية', 'Budget')}: <b className="mono">{app.money(budget)}</b></span><span>{t('المصروف', 'Spent')}: <b className="mono" style={{ color: budget && spent > budget ? 'var(--danger, #c0392b)' : undefined }}>{app.money(spent)}</b></span>
            <span>{t('المتبقي', 'Remaining')}: <b className="mono">{app.money(budget - spent)}</b></span><span>{t('المدير', 'Manager')}: {app.refTitle('employee', proj.data.managerId)}</span><span>{proj.data.startDate ? String(proj.data.startDate) : '—'} → {proj.data.endDate ? String(proj.data.endDate) : '—'}</span>
          </div>
          <div className="row" style={{ gap: 16, flexWrap: 'wrap' }}>
            <span>{t('المفوتر', 'Invoiced')}: <b className="mono">{app.money(invoiced)}</b></span><span>{t('المحصّل', 'Collected')}: <b className="mono">{app.money(collected)}</b></span><span>{t('المستحق على العميل', 'Owed by client')}: <b className="mono">{app.money(invoiced - collected)}</b></span>
            <span>{t('الربح (المفوتر − المصروف)', 'Profit (invoiced − spent)')}: <b className="mono" style={{ color: invoiced - spent < 0 ? 'var(--danger, #c0392b)' : undefined }}>{app.money(invoiced - spent)}</b></span></div>
          {d && d.invoices.data.length > 0 && <div className="small" style={{ display: 'grid', gap: 2 }}>{d.invoices.data.map((i) => <div key={i.id} className="row" style={{ gap: 10, flexWrap: 'wrap' }}><a href={printUrl('invoice', i.id)} target="_blank" rel="noreferrer">{i.code}</a><span>{enumLabel(String(i.data.status), locale)}</span><span className="mono">{app.money(Number(i.data.total))}</span><span className="muted">{t('مدفوع', 'paid')} {app.money(Number(i.data.paidAmount ?? 0))}</span>
            {d.payments.data.filter((x) => x.data.invoiceId === i.id).map((x) => <a key={x.id} href={printUrl('receipt', x.id)} target="_blank" rel="noreferrer">🧾 {x.code}</a>)}</div>)}</div>}
          {proj.data.customerId ? <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}><input value={invDesc} onChange={(e) => setInvDesc(e.target.value)} placeholder={t('فاتورة سريعة: الوصف (مثلاً دفعة مقدمة)', 'Quick invoice: description')} style={{ flex: '1 1 220px' }} /><input type="number" min="0" step="0.01" value={invAmt} onChange={(e) => setInvAmt(e.target.value)} placeholder={t('المبلغ', 'Amount')} style={{ width: 120 }} /><button className="btn" onClick={quickInvoice} disabled={!invDesc.trim() || !(Number(invAmt) > 0)}>{t('إصدار فاتورة', 'Issue invoice')}</button></div> : <span className="muted small">{t('حدد عميلًا للمشروع لإصدار فواتير له', 'Set a customer on the project to bill it')}</span>}
          {d && <div className="row muted small" style={{ gap: 16, flexWrap: 'wrap' }}>
            <span>{t('المراحل', 'Stages')}: {d.stages.data.map((s) => `${String(s.data.name)} (${enumLabel(String(s.data.status), locale)})`).join('، ') || '—'}</span>
            <span>{t('الفريق', 'Team')}: {d.team.data.map((m) => app.refTitle('employee', m.data.employeeId)).join('، ') || '—'}</span>
            <span>{t('التسليمات', 'Deliverables')}: {d.deliverables.data.filter((x) => x.data.status === 'approved').length}/{d.deliverables.data.length} {t('معتمد', 'approved')}</span></div>}
        </section>)}
      <div className="tabs" role="tablist">{(['kanban', 'list', 'calendar'] as const).map((v) => <button key={v} role="tab" aria-selected={view === v} onClick={() => setView(v)}>{v === 'kanban' ? t('📋 لوحة', '📋 Board') : v === 'list' ? t('☰ قائمة', '☰ List') : t('📅 تقويم', '📅 Calendar')}</button>)}</div>
      <section className="card row" style={{ gap: 8, flexWrap: 'wrap' }}>
        <input value={title} onChange={(e) => setTitle(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && add()} placeholder={t('مهمة جديدة…', 'New task…')} style={{ flex: '1 1 200px' }} />
        <select value={assignee} onChange={(e) => setAssignee(e.target.value)} aria-label={t('المسؤول', 'Assignee')}><option value="">{t('بدون مسؤول', 'Unassigned')}</option>{app.refOptions('employee').map((o) => <option key={o.id} value={o.id}>{o.title}</option>)}</select>
        {pid && <select value={stage} onChange={(e) => setStage(e.target.value)} aria-label={t('المرحلة', 'Stage')}><option value="">{t('بدون مرحلة', 'No stage')}</option>{d?.stages.data.map((s) => <option key={s.id} value={s.id}>{String(s.data.name)}</option>)}</select>}
        <input type="date" value={due} onChange={(e) => setDue(e.target.value)} aria-label={t('الاستحقاق', 'Due')} /><button className="btn primary" onClick={add} disabled={!title.trim()}>{t('إضافة', 'Add')}</button>
      </section>
      {msg && <p role="alert" className="error">{msg}</p>}
      {view === 'kanban' && (
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: 10 }}>
          {COLS.map((c) => { const col = rows.filter((r) => r.data.status === c); return (
            <section key={c} className="card" style={{ minHeight: 120, display: 'grid', gap: 8, alignContent: 'start' }} onDragOver={(e) => e.preventDefault()} onDrop={(e) => { const id = e.dataTransfer.getData('text/plain'); const r = rows.find((x) => x.id === id); if (r) move(r, c); }}>
              <b>{enumLabel(c, locale)} <span className="muted small">({col.length})</span></b>{col.map(card)}{!col.length && <p className="muted small">—</p>}</section>); })}
        </div>)}
      {view === 'list' && (
        <div style={{ overflowX: 'auto' }}><table className="table"><thead><tr><th>{t('المهمة', 'Task')}</th><th>{t('المسؤول', 'Assignee')}</th><th>{t('الحالة', 'Status')}</th><th>{t('الأولوية', 'Priority')}</th><th>{t('الاستحقاق', 'Due')}</th></tr></thead>
          <tbody>{rows.map((r) => <tr key={r.id}><td>{String(r.data.title)}</td><td>{app.refTitle('employee', r.data.assigneeId)}</td><td><select value={String(r.data.status)} onChange={(e) => move(r, e.target.value)}>{COLS.map((c) => <option key={c} value={c}>{enumLabel(c, locale)}</option>)}</select></td><td>{enumLabel(String(r.data.priority), locale)}</td><td style={{ color: late(r) ? 'var(--danger, #c0392b)' : undefined }}>{r.data.dueDate ? String(r.data.dueDate) : '—'}</td></tr>)}
            {!rows.length && <tr><td colSpan={5} className="muted">—</td></tr>}</tbody></table></div>)}
      {view === 'calendar' && (
        <section className="card" style={{ display: 'grid', gap: 8 }}>
          <div className="row between"><button className="btn small" onClick={() => setMonth(new Date(month.getFullYear(), month.getMonth() - 1, 1))}>‹</button><b>{month.toLocaleDateString(locale === 'ar' ? 'ar-EG' : 'en-US', { month: 'long', year: 'numeric' })}</b><button className="btn small" onClick={() => setMonth(new Date(month.getFullYear(), month.getMonth() + 1, 1))}>›</button></div>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(7, minmax(0, 1fr))', gap: 4 }}>
            {Array.from({ length: lead }).map((_, i) => <div key={`b${i}`} />)}
            {Array.from({ length: days }).map((_, i) => { const day = ymd(new Date(month.getFullYear(), month.getMonth(), i + 1)); const here = rows.filter((r) => r.data.dueDate === day); return (
              <div key={day} style={{ border: '1px solid var(--border)', borderRadius: 8, padding: 4, minHeight: 70, background: day === today ? 'var(--surface-2)' : undefined }}><div className="muted small">{i + 1}</div>
                {here.slice(0, 3).map((r) => <div key={r.id} className="small" title={String(r.data.title)} style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', textDecoration: r.data.status === 'done' ? 'line-through' : undefined }}>• {String(r.data.title)}</div>)}{here.length > 3 && <div className="muted small">+{here.length - 3}</div>}</div>); })}
          </div>
        </section>)}
    </>
  );
}
