'use client';
import { intlTag } from '@codela/shared/src/locales';
import { useEffect } from 'react';
import { api } from '@/lib/api';
import { enumLabel } from '@/lib/i18n';
import { ErrorBox, useApp, useAsync } from '@/components/app/AppShell';
import { useI18n } from '@/components/Providers';

/** A report as the API describes it (GET /tenant/dashboard → reports). */
export interface ReportMeta { key: string; labelEn: string; labelAr: string; money: boolean; groupRef: string | null; valueLabels?: Record<string, [string, string]>; custom?: { id: string; pinned: boolean } } // custom: built by the business (report builder); pinned = on the dashboard
/** Counts in the app's digits (Arabic-Indic in Arabic), the same as money. */
export const num = (v: number, locale: string) => new Intl.NumberFormat(intlTag(locale)).format(v);
/** One grouped report as labelled bars: used by the dashboard (top 8) and the reports page (top 12). */
export function ReportCard({ r, top = 8 }: { r: ReportMeta; top?: number }) {
  const app = useApp(); const { t, locale } = useI18n(); const res = useAsync(() => api<{ key: string; value: number }[]>(`/tenant/reports/${r.key}`), [r.key]);
  useEffect(() => { app.ensureRefs([r.groupRef ?? undefined]); }, [r.groupRef, app]);
  const rows = res.data?.data ?? []; const max = Math.max(1, ...rows.map((x) => x.value));
  return (
    <section className="card" aria-label={locale === 'ar' ? r.labelAr : r.labelEn}><h3>{locale === 'ar' ? r.labelAr : r.labelEn}</h3>
      {res.error ? <ErrorBox error={res.error} /> : res.loading ? <div className="skeleton" style={{ height: 80 }} /> : !rows.length ? <p className="muted small">{t('empty')}</p> : (
        <div className="stack">{rows.slice(0, top).map((x) => <div key={x.key}><div className="row between small"><span>{x.key === 'unspecified' ? (locale === 'ar' ? 'غير محدد' : 'Not set') : r.groupRef ? app.refTitle(r.groupRef, x.key) : enumLabel(x.key, locale, r)}</span><b className="mono">{r.money ? app.money(x.value) : num(x.value, locale)}</b></div><div className="bar"><i style={{ width: `${(x.value / max) * 100}%` }} /></div></div>)}</div>)}</section>
  );
}
