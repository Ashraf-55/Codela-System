'use client';
import Link from 'next/link';
import { useEffect, useMemo, useState } from 'react';
import { ApiError, api } from '@/lib/api';
import { ErrorBox, Loading, useApp, useAsync } from '@/components/app/AppShell';
import { todayLocal } from '@/components/app/medical-ui';

interface Worker { id: string; name: string; trade: string | null; dailyRate: number; assigned: boolean; logged: { hours: number; cost: number; projectId: string; here: boolean } | null }
interface Day { date: string; project: { id: string; name: string; status: string }; workers: Worker[] }

/** Build (plan 14.2, "workers, attendance, tasks"): the site foreman records the whole crew of one site for one day in one save.
 *  Workers assigned to the site come first and are ticked; each saved line books that worker's day to the project cost. */
export default function CrewPage() {
  const app = useApp(); const ar = app.locale === 'ar'; const t = (a: string, e: string) => (ar ? a : e);
  const projects = useAsync(() => api<{ id: string; code: string | null; data: { name: string; status: string } }[]>('/tenant/p/project?status=active&pageSize=100').then((r) => r.data), []);
  const [projectId, setProjectId] = useState(''); const [date, setDate] = useState(todayLocal());
  useEffect(() => { if (!projectId && projects.data?.length) setProjectId(projects.data[0]!.id); }, [projects.data, projectId]);
  const day = useAsync(() => (projectId ? api<Day>(`/tenant/build/attendance?projectId=${projectId}&date=${date}`).then((r) => r.data) : Promise.resolve(null)), [projectId, date]);
  const [hours, setHours] = useState<Record<string, number>>({}); const [on, setOn] = useState<Record<string, boolean>>({});
  const [busy, setBusy] = useState(false); const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  useEffect(() => { if (!day.data) return; setOn(Object.fromEntries(day.data.workers.map((w) => [w.id, w.assigned && !w.logged]))); setHours(Object.fromEntries(day.data.workers.map((w) => [w.id, 8]))); }, [day.data]);
  const picked = useMemo(() => (day.data?.workers ?? []).filter((w) => on[w.id] && !w.logged), [day.data, on]);
  const cost = picked.reduce((a, w) => a + Math.floor((w.dailyRate * (hours[w.id] ?? 8) + 4) / 8), 0);

  if (!app.can('workLogs.read')) return <div className="alert warn" role="alert">{t('ليس لديك صلاحية عرض الحضور.', 'You cannot view attendance.')}</div>;
  if (projects.error) return <ErrorBox error={projects.error} retry={projects.reload} />; if (!projects.data) return <Loading />;
  async function save() {
    setBusy(true); setMsg(null);
    try {
      const r = await api<{ saved: string[]; failed: { workerId: string; error: string; errorAr: string }[] }>('/tenant/build/attendance', { method: 'POST', body: { projectId, date, entries: picked.map((w) => ({ workerId: w.id, hours: hours[w.id] ?? 8 })) } });
      const bad = r.data.failed.map((f) => `${day.data?.workers.find((w) => w.id === f.workerId)?.name}: ${ar ? f.errorAr : f.error}`);
      setMsg({ ok: !bad.length, text: t(`تم تسجيل ${r.data.saved.length} من العمال.`, `${r.data.saved.length} recorded.`) + (bad.length ? ' ' + bad.join(' — ') : '') }); day.reload();
    } catch (e) { setMsg({ ok: false, text: (e as ApiError).message }); day.reload(); }
    finally { setBusy(false); }
  }
  return (
    <div className="stack">
      <div className="row between"><h1>{t('حضور العمال', 'Crew attendance')}</h1><Link className="btn sm" href="/app/e/workLog">{t('سجل الحضور كاملًا', 'All attendance')}</Link></div>
      <p className="muted">{t('اختر الموقع واليوم، وعلّم على الحاضرين وعدد الساعات، ثم احفظ. تُحسب يومية كل عامل وتُضاف إلى تكلفة المشروع.', 'Pick the site and the day, tick who came and their hours, then save. Each worker’s pay is added to the project cost.')}</p>
      {!projects.data.length ? <div className="card stack"><p>{t('لا توجد مشروعات جارية بعد.', 'No active projects yet.')}</p><Link className="btn primary" href="/app/e/project">{t('المشروعات', 'Projects')}</Link></div> : <>
        <div className="card row" style={{ flexWrap: 'wrap', gap: 12 }}>
          <label className="field grow">{t('المشروع / الموقع', 'Project / site')}<select value={projectId} onChange={(e) => setProjectId(e.target.value)}>{projects.data.map((p) => <option key={p.id} value={p.id}>{p.data.name}</option>)}</select></label>
          <label className="field">{t('اليوم', 'Day')}<input type="date" className="ltr" value={date} max={todayLocal()} onChange={(e) => setDate(e.target.value)} /></label>
        </div>
        {msg && <div className={`alert ${msg.ok ? 'ok' : 'warn'}`} role="status">{msg.text}</div>}
        {day.error ? <ErrorBox error={day.error} retry={day.reload} /> : !day.data ? <Loading /> : !day.data.workers.length ? <div className="card stack"><p>{t('لا يوجد عمال نشطون. أضف العمال أولًا.', 'No active workers. Add your workers first.')}</p><Link className="btn primary" href="/app/e/worker/new">{t('إضافة عامل', 'Add worker')}</Link></div> : (
          <div className="card stack">
            <div className="table-wrap"><table><thead><tr><th scope="col">{t('حاضر', 'Present')}</th><th scope="col">{t('العامل', 'Worker')}</th><th scope="col">{t('الساعات', 'Hours')}</th><th scope="col">{t('اليومية', 'Day pay')}</th><th scope="col">{t('الحالة', 'Status')}</th></tr></thead>
              <tbody>{day.data.workers.map((w) => (
                <tr key={w.id}>
                  <td><input type="checkbox" aria-label={w.name} checked={!!w.logged || !!on[w.id]} disabled={!!w.logged} onChange={(e) => setOn((p) => ({ ...p, [w.id]: e.target.checked }))} style={{ width: 22, height: 22 }} /></td>
                  <td><b>{w.name}</b>{w.trade && <span className="muted small"> · {w.trade}</span>}{w.assigned && <span className="badge info" style={{ marginInlineStart: 6 }}>{t('مكلّف بالموقع', 'Assigned here')}</span>}</td>
                  <td>{w.logged ? <span className="mono">{w.logged.hours}</span> : <input type="number" min={1} max={24} className="ltr" style={{ width: 72 }} value={hours[w.id] ?? 8} disabled={!on[w.id]} aria-label={t(`ساعات ${w.name}`, `${w.name} hours`)} onChange={(e) => setHours((p) => ({ ...p, [w.id]: Math.max(1, Math.min(24, Number(e.target.value) || 1)) }))} />}</td>
                  <td className="mono">{app.money(w.logged ? w.logged.cost : Math.floor((w.dailyRate * (hours[w.id] ?? 8) + 4) / 8))}</td>
                  <td>{w.logged ? <span className={`badge ${w.logged.here ? 'ok' : 'warn'}`}>{w.logged.here ? t('سُجّل', 'Recorded') : t('سُجّل في موقع آخر', 'Recorded on another site')}</span> : <span className="muted small">—</span>}</td>
                </tr>))}</tbody></table></div>
            <div className="row between" style={{ flexWrap: 'wrap' }}><span>{t('المحدَّدون', 'Selected')}: <b>{picked.length}</b> · {t('التكلفة', 'Cost')}: <b className="mono">{app.money(cost)}</b></span>
              {app.can('workLogs.create') && <button className="btn primary" disabled={busy || !picked.length} onClick={() => void save()}>{busy ? '…' : t('حفظ الحضور', 'Save attendance')}</button>}</div>
          </div>)}
      </>}
    </div>
  );
}
