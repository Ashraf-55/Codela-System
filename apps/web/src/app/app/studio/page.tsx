'use client';
import { Icon } from '@/components/site2/Icon';
import { intlTag } from '@codela/shared/src/locales';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { api, ApiError } from '@/lib/api';
import { enumLabel } from '@/lib/i18n';
import { ErrorBox, Loading, useApp, useAsync, type Rec } from '@/components/app/AppShell';
import { MonthCalendar, ymd } from '@/components/app/MonthCalendar';
import { PlatformTag } from '@/components/PlatformTag';

type List = { data: Rec[] };
const safe = (p: Promise<{ data: Rec[] }>): Promise<List> => p.then((r) => ({ data: r.data })).catch(() => ({ data: [] })); // a role without access to a section simply sees it empty
/** The order a piece of content travels in; the API enforces the real transitions (and the approval permission). */
const FLOW = ['new', 'in_progress', 'internal_review', 'client_review', 'approved', 'published'] as const;
const NEXT: Record<string, string[]> = { new: ['in_progress'], in_progress: ['internal_review'], internal_review: ['in_progress', 'client_review', 'approved'], client_review: ['approved', 'in_progress'], approved: ['published', 'in_progress'] };

/** Business, production & marketing (plan 7.7): the publishing calendar, the review-and-approval board, ad campaigns and photo / video shoots in one screen. */
export default function Studio() {
  const app = useApp(); const { locale } = app; const t = (ar: string, en: string) => (locale === 'ar' ? ar : en);
  const [tab, setTab] = useState<'calendar' | 'board' | 'campaigns' | 'shoots'>('calendar'); const [cust, setCust] = useState(''); const [msg, setMsg] = useState<string | null>(null);
  useEffect(() => { app.ensureRefs(['customer', 'employee', 'contentPlan']); }, [app]);
  const q = cust ? `&customerId=${cust}` : '';
  const content = useAsync<List>(() => (app.entity('contentItem') ? safe(api<Rec[]>(`/tenant/p/contentItem?pageSize=100&sort=publishDate&dir=desc${q}`)) : Promise.resolve({ data: [] } as List)), [cust]);
  const campaigns = useAsync<List>(() => (app.entity('campaign') ? safe(api<Rec[]>(`/tenant/p/campaign?pageSize=100&sort=startDate&dir=desc${q}`)) : Promise.resolve({ data: [] } as List)), [cust]);
  const shoots = useAsync<List>(() => (app.entity('shootRequest') ? safe(api<Rec[]>(`/tenant/p/shootRequest?pageSize=100&sort=date&dir=asc${q}`)) : Promise.resolve({ data: [] } as List)), [cust]);
  const ci = app.entity('contentItem'); const st = (v: string) => enumLabel(v, locale, ci?.fields.status);
  if (!ci && !app.entity('campaign')) return <div className="alert warn" role="alert">{t('لا تملك صلاحية الإنتاج والتسويق.', 'You cannot open production & marketing.')}</div>;
  if (content.error) return <ErrorBox error={content.error} retry={content.reload} />; if (!content.data || !campaigns.data || !shoots.data) return <Loading />;
  const items = content.data.data; const month = ymd(new Date()).slice(0, 7);
  const fail = (e: unknown) => setMsg(e instanceof ApiError ? e.message : t('حدث خطأ', 'Something went wrong'));
  async function move(r: Rec, status: string) {
    setMsg(null); const body: Record<string, unknown> = { status };
    if (status === 'client_review' && !r.data.finalUrl) { const u = window.prompt(t('رابط النسخة النهائية (https://…)', 'Final version link (https://…)')); if (!u) return; body.finalUrl = u.trim(); }
    try { await api(`/tenant/p/contentItem/${r.id}`, { method: 'PATCH', body }); content.reload(); } catch (e) { fail(e); }
  }
  const stats = [
    { k: t('بانتظار موافقة العميل', 'Waiting for the client'), v: items.filter((x) => x.data.status === 'client_review').length, tone: 'warn' },
    { k: t('تحت التنفيذ', 'In production'), v: items.filter((x) => ['new', 'in_progress', 'internal_review'].includes(String(x.data.status))).length, tone: 'info' },
    { k: t('مجدول هذا الشهر', 'Scheduled this month'), v: items.filter((x) => String(x.data.publishDate ?? '').startsWith(month)).length, tone: 'info' },
    { k: t('نُشر هذا الشهر', 'Published this month'), v: items.filter((x) => x.data.status === 'published' && String(x.data.publishedAt ?? '').startsWith(month)).length, tone: 'ok' },
    { k: t('إنفاق الحملات الجارية', 'Running campaigns spend'), v: app.money(campaigns.data.data.filter((c) => c.data.status === 'running').reduce((a, c) => a + Number(c.data.spent ?? 0), 0)), tone: 'accent' },
  ];
  const card = (r: Rec) => (
    <article key={r.id} className={`ccard s-${r.data.status}`}>
      <div className="row between" style={{ gap: 6 }}><span className="row" style={{ gap: 6 }}><PlatformTag p={String(r.data.platform)} /><span className="small muted">{enumLabel(String(r.data.format ?? 'post'), locale, ci?.fields.format)}</span></span><span className="small mono">{String(r.data.publishDate ?? '')}</span></div>
      <Link href={`/app/e/contentItem/${r.id}`} className="ccard-title">{String(r.data.title)}</Link>
      <span className="small muted">{app.refTitle('customer', r.data.customerId)}{r.data.designerId ? ` · ${app.refTitle('employee', r.data.designerId)}` : ''}{r.data.editorId ? ` · ${app.refTitle('employee', r.data.editorId)}` : ''}</span>
      {r.data.clientNote && <p className="note small"><Icon name="chat" size={16} /> {String(r.data.clientNote)}</p>}
      {r.data.finalUrl && <a className="small" href={String(r.data.finalUrl)} target="_blank" rel="noreferrer"><Icon name="link" size={16} /> {t('النسخة النهائية', 'Final version')}</a>}
      {ci?.canUpdate && (NEXT[String(r.data.status)] ?? []).length > 0 && <div className="row" style={{ gap: 4 }}>{(NEXT[String(r.data.status)] ?? []).filter((n) => n !== 'approved' || ci.canApprove).map((n) => <button key={n} className={`btn sm${FLOW.indexOf(n as typeof FLOW[number]) > FLOW.indexOf(r.data.status) ? ' primary' : ''}`} onClick={() => move(r, n)}>{FLOW.indexOf(n as typeof FLOW[number]) > FLOW.indexOf(r.data.status) ? '→ ' : '↩ '}{st(n)}</button>)}</div>}
    </article>);
  return (
    <>
      <div className="row between" style={{ gap: 8 }}>
        <div><h1 style={{ fontSize: '1.6rem', margin: 0 }}><Icon name="play" size={16} /> {t('الإنتاج والتسويق', 'Production & marketing')}</h1><p className="muted small" style={{ margin: 0 }}>{t('خطط المحتوى وتقويم النشر والمراجعة والحملات والتصوير في مكان واحد', 'Content plans, the publishing calendar, reviews, campaigns and shoots in one place')}</p></div>
        <div className="row" style={{ gap: 6 }}>
          <select aria-label={t('العميل', 'Client')} value={cust} onChange={(e) => setCust(e.target.value)}><option value="">{t('كل العملاء', 'All clients')}</option>{app.refOptions('customer').map((o) => <option key={o.id} value={o.id}>{o.title}</option>)}</select>
          {ci?.canCreate && <Link className="btn primary" href={`/app/e/contentItem/new${cust ? `?customerId=${cust}` : ''}`}>＋ {t('محتوى جديد', 'New content')}</Link>}
          {app.entity('contentPlan')?.canCreate && <Link className="btn" href="/app/e/contentPlan/new">{t('خطة محتوى', 'Content plan')}</Link>}
        </div>
      </div>
      <div className="stat-strip">{stats.map((s) => <div key={s.k} className={`stat t-${s.tone}`}><span>{s.k}</span><b className="mono">{s.v}</b></div>)}</div>
      <div className="tabs" role="tablist">{([['calendar', t('تقويم النشر', 'Publishing calendar')], ['board', t('المراجعة والاعتماد', 'Review & approval')], ['campaigns', t('الحملات الإعلانية', 'Ad campaigns')], ['shoots', t('طلبات التصوير', 'Shoots')]] as const).map(([k, l]) => <button key={k} role="tab" aria-selected={tab === k} onClick={() => setTab(k)}>{l}</button>)}</div>
      {msg && <div className="alert error" role="alert">{msg}</div>}

      {tab === 'calendar' && (<>
        <MonthCalendar items={items} locale={locale} dateOf={(r) => (r.data.publishDate ? String(r.data.publishDate) : undefined)} max={4}
          render={(r) => <Link href={`/app/e/contentItem/${r.id}`} className={`cal-chip s-${r.data.status}`} title={`${String(r.data.title)} — ${st(String(r.data.status))}`}><PlatformTag p={String(r.data.platform)} /> {String(r.data.title)}</Link>} />
        <div className="legend small">{FLOW.map((s) => <span key={s} className={`cal-chip s-${s}`}>{st(s)}</span>)}</div>
        {!items.length && <div className="empty card"><b>{t('لا يوجد محتوى بعد', 'No content yet')}</b><span className="muted">{t('ابدأ بخطة محتوى للعميل ثم أضف المنشورات بتواريخ النشر.', 'Start with a content plan for the client, then add posts with their publish dates.')}</span></div>}
      </>)}

      {tab === 'board' && (
        <div className="kanban">{FLOW.map((c) => { const col = items.filter((r) => r.data.status === c); return (
          <section key={c} className={`kcol s-${c}`} aria-label={st(c)}><header><b>{st(c)}</b><span className="badge">{col.length}</span></header>{col.map(card)}{!col.length && <p className="muted small">—</p>}</section>); })}</div>)}

      {tab === 'campaigns' && (
        <div className="grid g3">{campaigns.data.data.map((c) => { const budget = Number(c.data.budget ?? 0), spent = Number(c.data.spent ?? 0), imp = Number(c.data.impressions ?? 0), clicks = Number(c.data.clicks ?? 0), leads = Number(c.data.leads ?? 0); const pct = budget ? Math.min(100, Math.round((spent * 100) / budget)) : 0; return (
          <article key={c.id} className="card camp">
            <div className="row between"><span className="row" style={{ gap: 6 }}><PlatformTag p={String(c.data.platform)} /><Link href={`/app/e/campaign/${c.id}`}><b>{String(c.data.name)}</b></Link></span><span className={`badge ${c.data.status === 'running' ? 'ok' : c.data.status === 'paused' ? 'warn' : ''}`}>{enumLabel(String(c.data.status), locale, app.entity('campaign')?.fields.status)}</span></div>
            <span className="small muted">{app.refTitle('customer', c.data.customerId)} · {enumLabel(String(c.data.objective), locale, app.entity('campaign')?.fields.objective)} · {String(c.data.startDate ?? '')}{c.data.endDate ? ` → ${String(c.data.endDate)}` : ''}</span>
            <div className="row between small"><span>{t('المصروف', 'Spent')} <b className="mono">{app.money(spent)}</b></span><span className="muted">{t('من', 'of')} <span className="mono">{app.money(budget)}</span></span></div>
            <div className={`bar${pct >= 90 ? ' hot' : ''}`}><i style={{ width: `${pct}%` }} /></div>
            <div className="metrics"><div><span>{t('الظهور', 'Impressions')}</span><b className="mono">{imp.toLocaleString(intlTag(locale))}</b></div><div><span>{t('النقرات', 'Clicks')}</span><b className="mono">{clicks.toLocaleString(intlTag(locale))}</b></div>
              <div><span>CTR</span><b className="mono">{imp ? `${((clicks * 100) / imp).toFixed(2)}%` : '—'}</b></div><div><span>{t('عملاء محتملون', 'Leads')}</span><b className="mono">{leads}</b></div><div><span>{t('تكلفة العميل', 'Cost / lead')}</span><b className="mono">{leads ? app.money(Math.round(spent / leads)) : '—'}</b></div></div>
          </article>); })}
          {!campaigns.data.data.length && <div className="empty card"><b>{t('لا توجد حملات', 'No campaigns')}</b>{app.entity('campaign')?.canCreate && <Link className="btn primary sm" href="/app/e/campaign/new">＋ {t('حملة جديدة', 'New campaign')}</Link>}</div>}
        </div>)}

      {tab === 'shoots' && (
        <div className="stack">{shoots.data.data.map((s) => (
          <article key={s.id} className="card row between shoot">
            <div className="row" style={{ gap: 12 }}><div className="datebox"><b>{s.data.date ? new Date(String(s.data.date)).toLocaleDateString(intlTag(locale), { day: 'numeric' }) : '—'}</b><span>{s.data.date ? new Date(String(s.data.date)).toLocaleDateString(intlTag(locale), { month: 'short' }) : ''}</span></div>
              <div className="stack" style={{ gap: 2 }}><Link href={`/app/e/shootRequest/${s.id}`}><b>{String(s.data.title)}</b></Link><span className="small muted">{app.refTitle('customer', s.data.customerId)} · {enumLabel(String(s.data.kind), locale, app.entity('shootRequest')?.fields.kind)}{s.data.time ? ` · ${String(s.data.time)}` : ''}{s.data.location ? ` · ${String(s.data.location)}` : ''}</span><span className="small"><Icon name="camera" size={16} /> {s.data.photographerId ? app.refTitle('employee', s.data.photographerId) : t('لم يُحدد مصور', 'No photographer yet')}</span></div></div>
            <span className={`badge ${s.data.status === 'done' ? 'ok' : s.data.status === 'scheduled' ? 'info' : s.data.status === 'cancelled' ? 'bad' : 'warn'}`}>{enumLabel(String(s.data.status), locale, app.entity('shootRequest')?.fields.status)}</span>
          </article>))}
          {!shoots.data.data.length && <div className="empty card"><b>{t('لا توجد طلبات تصوير', 'No shoot requests')}</b>{app.entity('shootRequest')?.canCreate && <Link className="btn primary sm" href="/app/e/shootRequest/new">＋ {t('طلب تصوير', 'New shoot')}</Link>}</div>}
        </div>)}
      <p className="muted small">{t('يعرض آخر 100 عنصر من كل نوع؛ استخدم فلتر العميل أو القوائم الكاملة للمزيد.', 'Shows the latest 100 of each; use the client filter or the full lists for more.')} <Link href="/app/e/contentItem">{t('كل المحتوى', 'All content')}</Link> · <Link href="/app/e/contentPlan">{t('خطط المحتوى', 'Content plans')}</Link> · <Link href="/app/e/socialAccount">{t('حسابات التواصل', 'Social accounts')}</Link></p>
    </>
  );
}
