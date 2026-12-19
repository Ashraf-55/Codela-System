'use client';
import { api } from '@/lib/api';
import { ErrorBox, Loading, useApp, useAsync } from '@/components/app/AppShell';
import { useI18n } from '@/components/Providers';
import { BusinessInsights } from '@/components/app/BusinessInsights';
import { ReportCard, type ReportMeta } from '@/components/app/ReportCard';
import { ReportBuilder } from '@/components/app/ReportBuilder';

/** Business: every report in one place: company performance (period comparison, Excel, PDF), then every grouped report (sales, customers, finance, HR). */
export default function Reports() {
  const { locale } = useI18n(); const app = useApp(); const res = useAsync(() => api<{ reports: ReportMeta[] }>('/tenant/dashboard'), []);
  if (res.error) return <ErrorBox error={res.error} retry={res.reload} />; if (!res.data) return <Loading />; const biz = app.me.tenant.productSlug === 'business';
  return (<><h1 style={{ fontSize: '1.6rem', margin: 0 }}>{locale === 'ar' ? 'التقارير والتحليلات' : 'Reports & analytics'}</h1>{biz && <BusinessInsights />}
    {biz && <h2 style={{ margin: '8px 0 0', fontSize: '1.2rem' }}>{locale === 'ar' ? 'تقارير تفصيلية' : 'Detailed reports'}</h2>}
    <div className="grid g2" style={{ alignItems: 'start' }}>{res.data.data.reports.map((r) => <ReportCard key={r.key} r={r} top={12} />)}</div>
    {app.can('tenant.settings') && <ReportBuilder onChange={res.reload} />}</>);
}
