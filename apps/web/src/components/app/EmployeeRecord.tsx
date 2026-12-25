'use client';
import { Icon } from '@/components/site2/Icon';
import Link from 'next/link';
import { api, ApiError } from '@/lib/api';
import { useApp, useAsync } from '@/components/app/AppShell';
import { num } from '@/components/app/ReportCard';

// Business HR (plan 7.7 "سجل الإنجازات"): what the employee actually delivered, worked out live from tasks, projects, content, reviews and leave.
interface Rec { tasks: { done: number; onTime: number; open: number; overdue: number; recent: { id: string; title: string; project: string | null; doneOn: string; late: boolean }[] };
  projects: { managed: number; completed: number; recent: { id: string; name: string; status: string }[] }; contentPublished: number;
  reviews: { id: string; period: string; overall: number; status: string }[]; annualLeave: { allowance: number; used: number; left: number; year: string } }

export function EmployeeRecord({ id }: { id: string }) {
  const app = useApp(); const { locale } = app; const t = (ar: string, en: string) => (locale === 'ar' ? ar : en);
  const res = useAsync<Rec | null>(async () => { try { return (await api<Rec>(`/tenant/business/employee/${id}/record`)).data as unknown as Rec; } catch (e) { if (e instanceof ApiError && (e.status === 403 || e.status === 404)) return null; throw e; } }, [id]);
  if (!res.data) return res.loading ? <div className="skeleton" style={{ height: 120 }} /> : null;
  const d = res.data; const onTime = d.tasks.done ? Math.round((d.tasks.onTime * 100) / d.tasks.done) : null;
  const stat = (label: string, value: string, sub?: string, bad?: boolean) => <div className="stat"><span className="muted small">{label}</span><b className="mono">{value}</b>{sub && <small className={bad ? 'error' : 'muted'}>{sub}</small>}</div>;
  return (
    <section className="card" style={{ display: 'grid', gap: 12 }} aria-label={t('سجل الإنجازات', 'Achievements')}>
      <h3 style={{ margin: 0 }}><Icon name="award" size={16} /> {t('سجل الإنجازات', 'Achievements')}</h3>
      <div className="grid g4">
        {stat(t('مهام منجزة', 'Tasks done'), num(d.tasks.done, locale), onTime === null ? undefined : `${num(onTime, locale)}% ${t('في الموعد', 'on time')}`)}
        {stat(t('مهام مفتوحة', 'Open tasks'), num(d.tasks.open, locale), d.tasks.overdue ? `${num(d.tasks.overdue, locale)} ${t('متأخرة', 'late')}` : t('لا شيء متأخر', 'Nothing late'), d.tasks.overdue > 0)}
        {stat(t('مشاريع أدارها', 'Projects managed'), num(d.projects.managed, locale), `${num(d.projects.completed, locale)} ${t('مكتملة', 'completed')}`)}
        {stat(t('رصيد الإجازة السنوية', 'Annual leave left'), `${num(d.annualLeave.left, locale)} / ${num(d.annualLeave.allowance, locale)}`, `${t('المستخدم في', 'Used in')} ${d.annualLeave.year}: ${num(d.annualLeave.used, locale)}`, d.annualLeave.left < 0)}
        {d.contentPublished > 0 && stat(t('محتوى منشور', 'Content published'), num(d.contentPublished, locale))}
      </div>
      <div className="grid g2" style={{ alignItems: 'start' }}>
        <div><b className="small">{t('آخر المهام المنجزة', 'Recently done')}</b>
          {!d.tasks.recent.length ? <p className="muted small">{t('لا مهام منجزة بعد.', 'No tasks done yet.')}</p> : <ul className="stack" style={{ listStyle: 'none', padding: 0, margin: '6px 0 0' }}>
            {d.tasks.recent.map((x) => <li key={x.id} className="row between small"><Link href={`/app/e/task/${x.id}`}>{x.title}{x.project ? <span className="muted"> · {x.project}</span> : null}</Link><span className={`badge ${x.late ? 'warn' : 'ok'}`}>{x.late ? t('متأخرة', 'Late') : t('في الموعد', 'On time')} · <span className="mono">{x.doneOn}</span></span></li>)}</ul>}</div>
        <div><b className="small">{t('تقييمات الأداء', 'Performance reviews')}</b>
          {!d.reviews.length ? <p className="muted small">{t('لا تقييمات بعد.', 'No reviews yet.')}</p> : <ul className="stack" style={{ listStyle: 'none', padding: 0, margin: '6px 0 0' }}>
            {d.reviews.map((x) => <li key={x.id} className="row between small"><Link href={`/app/e/performanceReview/${x.id}`}>{x.period}</Link><span><b className="mono">{(x.overall / 100).toFixed(2)}</b> / 5 {x.status === 'draft' && <span className="badge warn">{t('مسودة', 'Draft')}</span>}</span></li>)}</ul>}</div>
      </div>
    </section>
  );
}
