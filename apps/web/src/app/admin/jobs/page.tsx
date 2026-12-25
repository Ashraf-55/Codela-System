'use client';
import { api } from '@/lib/api';
import { ErrorBox, Loading, useAsync } from '@/components/app/AppShell';
import { useI18n } from '@/components/Providers';
import { dateFmt } from '@/lib/i18n';

interface Job { name: string; failedLast7Days: number; last: { status: string; startedAt: string; finishedAt: string | null; count: number; error: string | null } }
const STATUS: Record<string, [string, string, string]> = { ok: ['تم', 'OK', 'ok'], running: ['شغّال', 'Running', 'warn'], failed: ['فشل', 'Failed', 'bad'], abandoned: ['توقف', 'Abandoned', 'bad'] };

/** The background jobs (reminders, retries, add-on renewals...): the latest run of each and recent failures. */
export default function Jobs() {
  const { locale } = useI18n(); const t = (ar: string, en: string) => (locale === 'ar' ? ar : en);
  const res = useAsync(() => api<Job[]>('/platform/jobs', { scope: 'platform' }), []);
  if (res.error) return <ErrorBox error={res.error} retry={res.reload} />; if (!res.data) return <Loading />;
  return (
    <section className="card stack"><h2>{t('المهام الخلفية', 'Background jobs')}</h2>
      {!res.data.data.length ? <p className="muted">{t('لم تعمل أي مهمة بعد.', 'No job has run yet.')}</p> :
        <div className="table-wrap"><table><thead><tr><th>{t('المهمة', 'Job')}</th><th>{t('آخر تشغيل', 'Last run')}</th><th>{t('الحالة', 'Status')}</th><th>{t('العدد', 'Count')}</th><th>{t('فشل آخر 7 أيام', 'Failed, 7 days')}</th><th>{t('الخطأ', 'Error')}</th></tr></thead>
          <tbody>{res.data.data.map((j) => { const s = STATUS[j.last.status] ?? [j.last.status, j.last.status, 'warn']; return <tr key={j.name}><td className="ltr">{j.name}</td><td>{dateFmt(j.last.startedAt, locale, { dateStyle: 'short', timeStyle: 'short' })}</td><td><span className={`badge ${s[2]}`}>{locale === 'ar' ? s[0] : s[1]}</span></td><td>{j.last.count}</td><td>{j.failedLast7Days}</td><td className="small">{j.last.error ?? '—'}</td></tr>; })}</tbody></table></div>}
    </section>
  );
}
