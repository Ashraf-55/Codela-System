'use client';
import { useEffect } from 'react';
import { api } from '@/lib/api';
import { enumLabel } from '@/lib/i18n';
import { ErrorBox, Loading, useApp, useAsync } from '@/components/app/AppShell';
import { useI18n } from '@/components/Providers';

interface Rep { key: string; labelEn: string; labelAr: string; money: boolean; groupRef: string | null }
function Report({ r }: { r: Rep }) {
  const app = useApp(); const { locale } = useI18n(); const res = useAsync(() => api<{ key: string; value: number }[]>(`/tenant/reports/${r.key}`), [r.key]);
  useEffect(() => { app.ensureRefs([r.groupRef ?? undefined]); }, [r.groupRef, app]);
  const rows = res.data?.data ?? []; const max = Math.max(1, ...rows.map((x) => x.value));
  return (
    <section className="card" aria-label={locale === 'ar' ? r.labelAr : r.labelEn}><h3>{locale === 'ar' ? r.labelAr : r.labelEn}</h3>
      {res.error ? <ErrorBox error={res.error} /> : res.loading ? <div className="skeleton" style={{ height: 80 }} /> : !rows.length ? <p className="muted">—</p> : (
        <div className="stack">{rows.slice(0, 12).map((x) => <div key={x.key}><div className="row between small"><span>{r.groupRef ? app.refTitle(r.groupRef, x.key) : enumLabel(x.key, locale)}</span><b className="mono">{r.money ? app.money(x.value) : x.value}</b></div><div className="bar"><i style={{ width: `${(x.value / max) * 100}%` }} /></div></div>)}</div>)}</section>
  );
}

/** Business: every report in one place (sales, customers, finance, HR). The dashboard keeps the headline numbers. */
export default function Reports() {
  const { locale } = useI18n(); const res = useAsync(() => api<{ reports: Rep[] }>('/tenant/dashboard'), []);
  if (res.error) return <ErrorBox error={res.error} retry={res.reload} />; if (!res.data) return <Loading />;
  return (<><h1 style={{ fontSize: '1.6rem', margin: 0 }}>{locale === 'ar' ? 'التقارير والتحليلات' : 'Reports & analytics'}</h1><div className="grid g2">{res.data.data.reports.map((r) => <Report key={r.key} r={r} />)}</div></>);
}
