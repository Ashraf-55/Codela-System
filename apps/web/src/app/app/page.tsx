'use client';
import { Icon } from '@/components/site2/Icon';
import { Outlook } from '@/components/app/Outlook';
import { SceneBox } from '@/components/site2/Scene';
import { iconFor } from '@/lib/menu-icons';
import Link from 'next/link';
import { api } from '@/lib/api';
import { ErrorBox, Loading, useApp, useAsync } from '@/components/app/AppShell';
import { useI18n } from '@/components/Providers';
import { ReportCard, num, type ReportMeta } from '@/components/app/ReportCard';
import { MyTasks } from '@/components/app/MyTasks';
import { useEffect, useState } from 'react';
import { newRecordHref } from '@/lib/new-record';

interface Dash { kpis: Record<string, number>; labels: Record<string, { en: string; ar: string; money: boolean; percent?: boolean }>; reports: ReportMeta[]; scoped?: string[] }

const QUICK: Record<string, { href: string; ar: string; en: string }[]> = {
  booking: [{ href: '/app/calendar', ar: 'التقويم', en: 'Calendar' }, { href: '/app/e/appointment/new', ar: 'حجز جديد', en: 'New booking' }],
  medical: [{ href: '/app/calendar', ar: 'جدول المواعيد', en: 'Schedule' }, { href: '/app/e/appointment/new', ar: 'موعد جديد', en: 'New appointment' }, { href: '/app/e/patient/new', ar: 'مريض جديد', en: 'New patient' }],
  restaurant: [{ href: '/app/pos', ar: 'نقطة البيع', en: 'Point of sale' }, { href: '/app/kitchen', ar: 'شاشة المطبخ', en: 'Kitchen display' }],
  construction: [{ href: '/app/crew', ar: 'حضور العمال اليوم', en: "Today's crew" }, { href: '/app/e/siteReport/new', ar: 'تقرير موقع', en: 'Site report' }, { href: '/app/e/quoteRequest', ar: 'الطلبات الواردة', en: 'Incoming requests' }],
  ecommerce: [{ href: '/app/board', ar: 'مسار الطلبات', en: 'Order pipeline' }, { href: '/app/e/order/new', ar: 'طلب جديد', en: 'New order' }, { href: '/app/e/product/new', ar: 'منتج جديد', en: 'New product' }],
};
const CORE: Record<string, string[]> = {
  booking: ['service', 'staff', 'schedule'], medical: ['doctor', 'doctorSchedule', 'service'], restaurant: ['menuCategory', 'menuItem', 'restaurantTable'], ecommerce: ['category', 'product', 'shippingMethod'],
  realestate: ['property', 'broker'], learning: ['course', 'instructor'], construction: ['project', 'client', 'worker'], automotive: ['customer', 'vehicle', 'service'], fleet: ['driver', 'vehicle', 'shipmentRate'], business: ['customer', 'product'],
};
/** First-run checklist: branding, publish, and the few records every product needs before it is usable. Counts come from the real data. */
function GettingStarted() {
  const app = useApp(); const { locale } = useI18n(); const t = (ar: string, en: string) => (locale === 'ar' ? ar : en);
  const keys = (CORE[app.me.tenant.productSlug] ?? []).filter((k) => app.entity(k)); const [done, setDone] = useState<Record<string, boolean> | null>(null); const [published, setPublished] = useState<boolean | null>(null); const [hide, setHide] = useState(false);
  useEffect(() => { let live = true;
    void (async () => { const out: Record<string, boolean> = {}; for (const k of keys) { try { const r = await api<unknown[]>(`/tenant/p/${k}?pageSize=1`); out[k] = (r.meta?.total ?? r.data.length) > 0; } catch { out[k] = false; } }
      let pub = false; if (app.can('tenant.settings')) try { pub = !!(await api<{ publishedAt: string | null }>('/tenant/site')).data.publishedAt; } catch { /* no site permission */ } if (live) { setDone(out); setPublished(pub); } })();
    return () => { live = false; }; }, []); // eslint-disable-line react-hooks/exhaustive-deps
  if (hide || !done || published === null) return null;
  const steps = [{ ok: published, href: '/app/site', text: t('خصّص موقعك وانشره', 'Customise and publish your website') }, ...keys.map((k) => ({ ok: !!done[k], href: newRecordHref(k), text: `${t('أضف', 'Add')}: ${app.label(app.entity(k)!)}` }))];
  const left = steps.filter((x) => !x.ok).length; if (!left) return null;
  return (
    <section className="card stack" aria-label={t('ابدأ من هنا', 'Getting started')}><div className="row between"><h3 style={{ margin: 0 }}>{t('ابدأ من هنا', 'Getting started')} <span className="badge info">{steps.length - left}/{steps.length}</span></h3><button className="btn sm" onClick={() => setHide(true)} aria-label={t('إخفاء', 'Dismiss')}>✕</button></div>
      <div className="bar"><i style={{ width: `${((steps.length - left) / steps.length) * 100}%` }} /></div><Link className="btn sm" href="/app/setup">{t('افتح معالج الإعداد خطوة بخطوة', 'Open the step-by-step wizard')}</Link>
      <ul className="stack" style={{ listStyle: 'none', padding: 0, margin: 0 }}>{steps.map((x, i) => <li key={i} className="row"><span aria-hidden="true">{x.ok ? <Icon name="check" size={18} /> : <Icon name="circle" size={18} />}</span>{x.ok ? <span className="muted" style={{ textDecoration: 'line-through' }}>{x.text}</span> : <Link href={x.href} style={{ display: 'inline-flex', alignItems: 'center', minHeight: 32 }}><b>{x.text}</b></Link>}</li>)}</ul></section>
  );
}
export default function Dashboard() {
  const app = useApp(); const { t, locale } = useI18n(); const res = useAsync(() => api<Dash>('/tenant/dashboard'), []);
  if (res.error) return <ErrorBox error={res.error} retry={res.reload} />; if (!res.data) return <Loading />;
  const d = res.data.data;
  return (
    <>
      <SceneBox product={app.me.tenant.productSlug} className="dash-hero">
        <p>{new Date().toLocaleDateString(locale === 'ar' ? 'ar-EG' : 'en-GB', { weekday: 'long', day: 'numeric', month: 'long' })}</p><h1>{t('dashboard')} · {app.me.tenant.name}</h1>
        <div className="row">{(QUICK[app.me.tenant.productSlug] ?? []).filter((q) => !q.href.includes('/e/') || app.entity(q.href.split('/')[3])?.canCreate).map((q, i) => <Link key={q.href} className={`btn sm${i === 0 ? ' primary' : ''}`} href={q.href}>{locale === 'ar' ? q.ar : q.en}</Link>)}
          {!QUICK[app.me.tenant.productSlug] && app.entities.filter((e) => e.canCreate).slice(0, 3).map((e) => <Link key={e.key} className="btn sm primary" href={newRecordHref(e.key)}>+ {app.label(e)}</Link>)}</div></SceneBox>
      {app.can('tenant.settings') && <GettingStarted />}
      {d.scoped?.includes('task') && <MyTasks />}
      <div className="grid g4">{Object.entries(d.kpis).map(([k, v]) => <div key={k} className="card kpi"><i className="kpi-ico"><Icon name={iconFor(k)} size={20} /></i><span>{d.labels[k][locale]}</span><b className="mono">{d.labels[k].money ? app.money(v) : num(v, locale)}{d.labels[k].percent && (locale === 'ar' ? '٪' : '%')}</b></div>)}</div>
      <Outlook />
      {d.reports.length > 0 && <><div className="row between"><h2 style={{ fontSize: '1.2rem', margin: 0 }}>{t('reports')}</h2>{app.can('tenant.settings') && <Link className="btn sm" href="/app/reports#report-builder">{locale === 'ar' ? 'كل التقارير وبناء تقرير' : 'All reports & build one'}</Link>}</div>
      <div className="grid g2" style={{ alignItems: 'start' }}>{d.reports.filter((r) => !r.custom || r.custom.pinned).map((r) => <ReportCard key={r.key} r={r} />)}</div></>}
    </>
  );
}
