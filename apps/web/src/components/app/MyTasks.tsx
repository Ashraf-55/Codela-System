'use client';
import { Icon } from '@/components/site2/Icon';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { api } from '@/lib/api';
import { useApp, useAsync } from '@/components/app/AppShell';

// "My work" (plan 7.7: the employee sees their own tasks; a new employee finishes the daily task in the fewest steps):
// open tasks, soonest due first, each moved on with one click. The list itself is already limited to the user's own tasks by the server.
type Task = { id: string; code: string | null; data: { title: string; status: string; dueDate?: string; projectId?: string; priority?: string } };
const NEXT: Record<string, { to: string; ar: string; en: string }> = { todo: { to: 'doing', ar: '▶ ابدأ', en: '▶ Start' }, doing: { to: 'done', ar: '✓ تم', en: '✓ Done' }, review: { to: 'done', ar: '✓ تم', en: '✓ Done' } };

export function MyTasks() {
  const app = useApp(); const { locale } = app; const t = (ar: string, en: string) => (locale === 'ar' ? ar : en);
  const res = useAsync(() => api<Task[]>('/tenant/p/task?pageSize=100'), []); const [busy, setBusy] = useState<string | null>(null); const [err, setErr] = useState<string | null>(null);
  useEffect(() => { app.ensureRefs(['project']); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const today = new Date().toISOString().slice(0, 10);
  const open = (res.data?.data ?? []).filter((x) => x.data.status !== 'done').sort((a, b) => (a.data.dueDate ?? '9999') .localeCompare(b.data.dueDate ?? '9999'));
  const move = async (x: Task) => { const n = NEXT[x.data.status]; if (!n) return; setBusy(x.id); setErr(null);
    try { await api(`/tenant/p/task/${x.id}`, { method: 'PATCH', body: { status: n.to } }); res.reload(); } catch (e) { setErr((e as Error).message); } finally { setBusy(null); } };
  const due = (d?: string) => !d ? null : d < today ? <span className="badge bad"><Icon name="alert" size={16} /> {t('متأخرة', 'Late')} · <span className="mono">{d}</span></span> : d === today ? <span className="badge warn">{t('اليوم', 'Today')}</span> : <span className="badge"><span className="mono">{d}</span></span>;
  return (
    <section className="card stack" aria-label={t('مهامي', 'My tasks')}>
      <div className="row between"><h3 style={{ margin: 0 }}><Icon name="check" size={16} /> {t('مهامي', 'My tasks')} {res.data && <span className="badge info">{open.length}</span>}</h3><Link className="btn sm" href="/app/e/task">{t('كل المهام', 'All tasks')}</Link></div>
      {err && <p className="error small" role="alert">{err}</p>}
      {!res.data ? <div className="skeleton" style={{ height: 80 }} /> : !open.length ? <p className="muted"><Icon name="award" size={16} /> {t('لا مهام مفتوحة. عمل رائع!', 'Nothing open. Great work!')}</p> :
        <ul className="stack" style={{ listStyle: 'none', padding: 0, margin: 0 }}>{open.slice(0, 6).map((x) => (
          <li key={x.id} className="row between mytask"><Link href={`/app/e/task/${x.id}`} className="grow"><b>{x.data.title}</b>{x.data.projectId && <span className="muted small"> · {app.refTitle('project', x.data.projectId)}</span>}</Link>
            <span className="row">{due(x.data.dueDate)}{NEXT[x.data.status] && <button className="btn sm primary" disabled={busy === x.id} onClick={() => void move(x)}>{locale === 'ar' ? NEXT[x.data.status].ar : NEXT[x.data.status].en}</button>}</span></li>))}</ul>}
      {open.length > 6 && <Link className="small" href="/app/e/task">{t(`و${open.length - 6} مهام أخرى…`, `and ${open.length - 6} more…`)}</Link>}
    </section>
  );
}
