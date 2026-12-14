'use client';
import Link from 'next/link';
import { useState } from 'react';
import { ApiError, api } from '@/lib/api';
import { ErrorBox, Loading, useApp, useAsync } from '@/components/app/AppShell';
import { useI18n } from '@/components/Providers';

interface Party { id: string; name: string; phone: string | null; email: string | null; address: string | null; roles: string[]; links?: { entityType: string; recordId: string }[] }
interface Dup { key: string; kind: 'phone' | 'email'; parties: Party[] }

/** One contact per person, with every role they hold (plan 4.2). Suggested merges come from a shared phone or email; every merge can be undone. */
export default function Contacts() {
  const { locale } = useI18n(); const app = useApp(); const ar = locale === 'ar'; const L = (a: string, e: string) => (ar ? a : e);
  const [q, setQ] = useState(''); const [role, setRole] = useState(''); const [page, setPage] = useState(1); const [note, setNote] = useState<{ text: string; undo?: string } | null>(null); const [err, setErr] = useState<ApiError | null>(null);
  const list = useAsync(() => api<Party[]>(`/tenant/parties?page=${page}&q=${encodeURIComponent(q)}&role=${role}`), [q, role, page]);
  const dups = useAsync(() => api<Dup[]>('/tenant/parties/duplicates'), []);
  const roleLabels = (list.data?.meta as { roles?: Record<string, [string, string]> } | undefined)?.roles ?? {};
  const roleName = (r: string) => roleLabels[r]?.[ar ? 0 : 1] ?? r;
  async function merge(fromId: string, intoId: string) {
    setErr(null);
    try { const r = await api<{ mergeId: string }>('/tenant/parties/merge', { method: 'POST', body: { fromId, intoId } }); setNote({ text: L('تم الدمج. لم يُحذف أي سجل.', 'Merged. No record was deleted.'), undo: r.data.mergeId }); list.reload(); dups.reload(); } catch (e) { setErr(e as ApiError); }
  }
  async function undo(id: string) { try { await api(`/tenant/parties/merges/${id}/undo`, { method: 'POST' }); setNote({ text: L('تم التراجع عن الدمج.', 'Merge undone.') }); list.reload(); dups.reload(); } catch (e) { setErr(e as ApiError); } }
  const canMerge = app.can('tenant.settings');
  const link = (p: Party) => p.links?.[0] && app.entity(p.links[0].entityType) ? `/app/e/${p.links[0].entityType}/${p.links[0].recordId}` : undefined;
  return (
    <div className="stack">
      <h1 style={{ fontSize: '1.6rem', margin: 0 }}>{L('جهات الاتصال', 'Contacts')}</h1>
      <p className="muted" style={{ margin: 0 }}>{L('كل شخص أو شركة يظهر مرة واحدة، حتى لو كان عميلًا ومريضًا ومورّدًا في نفس الوقت.', 'Each person or company appears once, even if they are a customer, a patient and a supplier at the same time.')}</p>
      {note && <div className="alert ok" role="status">{note.text} {note.undo && <button className="btn sm" onClick={() => undo(note.undo!)}>{L('تراجع', 'Undo')}</button>}</div>}
      {err && <ErrorBox error={err} />}
      {canMerge && dups.data && dups.data.data.length > 0 && (
        <section className="card flat stack" aria-label={L('اقتراحات الدمج', 'Suggested merges')}>
          <b>{L('أشخاص مكرّرون محتملون', 'Possible duplicates')} ({dups.data.data.length})</b>
          {dups.data.data.map((g) => (
            <div key={g.kind + g.key} className="row" style={{ flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
              <span className="badge info">{g.kind === 'phone' ? L('نفس الهاتف', 'Same phone') : L('نفس البريد', 'Same email')}</span>
              {g.parties.map((p) => <span key={p.id}>{p.name} <span className="muted small">({p.roles.map(roleName).join('، ')})</span></span>)}
              <span className="grow" />
              {g.parties.slice(1).map((p) => <button key={p.id} className="btn sm" onClick={() => merge(p.id, g.parties[0].id)}>{L(`دمج «${p.name}» في «${g.parties[0].name}»`, `Merge “${p.name}” into “${g.parties[0].name}”`)}</button>)}
            </div>))}
        </section>)}
      <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
        <input type="search" value={q} onChange={(e) => { setQ(e.target.value); setPage(1); }} placeholder={L('ابحث بالاسم أو الهاتف أو البريد', 'Search by name, phone or email')} aria-label={L('بحث', 'Search')} style={{ minWidth: 240 }} />
        <select value={role} onChange={(e) => { setRole(e.target.value); setPage(1); }} aria-label={L('الدور', 'Role')}><option value="">{L('كل الأدوار', 'All roles')}</option>{Object.entries(roleLabels).map(([k, v]) => <option key={k} value={k}>{ar ? v[0] : v[1]}</option>)}</select>
      </div>
      {list.error ? <ErrorBox error={list.error} retry={list.reload} /> : !list.data ? <Loading /> : list.data.data.length === 0 ? <div className="card flat muted">{L('لا توجد جهات اتصال بعد. تُنشأ تلقائيًا عند إضافة عميل أو مريض أو مورّد.', 'No contacts yet. They are created automatically when you add a customer, patient or supplier.')}</div> : (
        <div className="table-wrap"><table><thead><tr><th>{L('الاسم', 'Name')}</th><th>{L('الهاتف', 'Phone')}</th><th>{L('البريد الإلكتروني', 'Email')}</th><th>{L('الأدوار', 'Roles')}</th></tr></thead>
          <tbody>{list.data.data.map((p) => <tr key={p.id}><td>{link(p) ? <Link href={link(p)!}>{p.name}</Link> : p.name}</td><td className="mono ltr">{p.phone ?? '—'}</td><td className="mono ltr">{p.email ?? '—'}</td><td>{p.roles.map((r) => <span key={r} className="badge" style={{ marginInlineEnd: 4 }}>{roleName(r)}</span>)}</td></tr>)}</tbody></table></div>)}
      <div className="row"><button className="btn sm" disabled={page <= 1} onClick={() => setPage(page - 1)}>{L('السابق', 'Previous')}</button><span className="muted">{page}</span><button className="btn sm" disabled={!(list.data?.meta as { hasMore?: boolean } | undefined)?.hasMore} onClick={() => setPage(page + 1)}>{L('التالي', 'Next')}</button></div>
    </div>
  );
}
