'use client';
import { iconFor } from '@/lib/menu-icons';
import { Icon } from '@/components/site2/Icon';
import Link from 'next/link';
import dynamic from 'next/dynamic';
import { usePathname, useRouter } from 'next/navigation';
import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { themeToCssVars, type ProductSlug } from '@codela/design';
import { api, ApiError, onRefTitles } from '@/lib/api';
import { fmtMoney, type Locale } from '@/lib/i18n';
import { BOARDS } from '@/lib/boards';
import { essentialOf, type MenuItem } from '@/lib/essential-menu';
import { FontLinks } from '@/components/FontLinks';
import { LocaleSwitch, ThemeToggle, useI18n } from '../Providers';
import { QuickAdd } from './QuickAdd';
import { Tour } from './Tour';
import { TwoFactor } from '../TwoFactor';
import { MONEY_PAGES } from '@/lib/money-pages';
import { fullMenu as menuSections, menuKeeper } from '@/lib/menu-sections';
// Codela AI: loaded on its own, after the dashboard, so it adds nothing to the first load (and never to the public sites)
const AssistantButton = dynamic(() => import('./Assistant').then((m) => m.AssistantButton), { ssr: false });

export interface FieldMeta { contactOf?: string; type: string; required: boolean; readonly: boolean; hidden?: boolean; auto?: boolean; essential?: boolean; values?: string[]; entity?: string; default?: unknown; fields?: Record<string, FieldMeta>; labelAr?: string; labelEn?: string; valueLabels?: Record<string, [string, string]>; custom?: boolean; inList?: boolean }
export interface GroupMeta { order: number; icon: string; ar: string; en: string }
export interface EntityMeta { inMenu?: boolean; key: string; module: string; group?: string; partyRole?: string; noCreate?: boolean; labelEn: string; labelAr: string; titleField: string; filterable: string[]; noDelete: boolean; noUpdate: boolean; autoCode: boolean; canExport?: boolean; canApprove?: boolean; approvalValues?: string[]; flow?: Record<string, string[]> | null; lockedWhen?: { field: string; values: string[] } | null; canCreate: boolean; canUpdate: boolean; canDelete: boolean; fields: Record<string, FieldMeta> }
export interface Me { user: { id: string; email: string; name: string }; tenant: { id: string; slug: string; name: string; productSlug: string; currency: string }; role: string; permissions: string[] }
export interface Rec { id: string; code: string | null; entityType: string; data: Record<string, any>; createdAt: string; updatedAt: string }
interface Ctx {
  me: Me; entities: EntityMeta[]; locale: Locale; currency: string; entity: (k: string) => EntityMeta | undefined; label: (e: EntityMeta) => string;
  recTitle: (e: EntityMeta, r: Rec) => string; refTitle: (entity: string | undefined, id: unknown) => string; ensureRefs: (keys: (string | undefined)[]) => void; refOptions: (entity: string) => { id: string; title: string }[];
  can: (perm: string) => boolean; money: (n: number) => string;
}
const AppCtx = createContext<Ctx | null>(null);
const MENU_KEY = 'codela.menu';
export const useApp = () => { const c = useContext(AppCtx); if (!c) throw new Error('outside AppShell'); return c; };

export function useAsync<T>(fn: () => Promise<T>, deps: unknown[]) {
  const [state, set] = useState<{ loading: boolean; error: ApiError | null; data: T | null }>({ loading: true, error: null, data: null });
  const [tick, setTick] = useState(0);
  useEffect(() => { let live = true; set((s) => ({ ...s, loading: true, error: null })); fn().then((data) => live && set({ loading: false, error: null, data })).catch((e) => live && set({ loading: false, error: e as ApiError, data: null })); return () => { live = false; }; },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [...deps, tick]);
  return { ...state, reload: () => setTick((x) => x + 1) };
}
export const Loading = () => <div className="stack" aria-busy="true"><div className="skeleton" style={{ height: 28, width: '40%' }} /><div className="skeleton" style={{ height: 120 }} /></div>;
export function ErrorBox({ error, retry }: { error: ApiError; retry?: () => void }) {
  const { t } = useI18n(); return <div className="alert error" role="alert">{error.message}{retry && <> <button className="btn sm" onClick={retry}>{t('retry')}</button></>}</div>;
}

export function AppShell({ children }: { children: ReactNode }) {
  const { locale, t } = useI18n(); const router = useRouter(); const path = usePathname();
  const [state, setState] = useState<{ me: Me; entities: EntityMeta[]; groups: Record<string, GroupMeta> } | null>(null); const [err, setErr] = useState<ApiError | null>(null); const [open, setOpen] = useState(false);
  const [refs, setRefs] = useState<Record<string, { id: string; title: string }[]>>({}); const asked = useRef(new Set<string>());
  const [anns, setAnns] = useState<{ id: string; titleAr: string; titleEn: string; bodyAr: string; bodyEn: string; level: string }[]>([]); const [unread, setUnread] = useState(0); const [access, setAccess] = useState<{ access: string; status: string; trialEndsAt: string | null } | null>(null);
  // P1-1: the essential menu by default; a user who prefers the full menu keeps it (remembered on this device)
  const [fullMenu, setFullMenu] = useState(false);
  useEffect(() => { try { setFullMenu(localStorage.getItem(MENU_KEY) === 'full'); } catch { /* storage blocked: essential menu */ } }, []);

  useEffect(() => {
    api<Me>('/auth/me').then(async (m) => {
      if (m.data.permissions.includes('driver.use') && !m.data.permissions.includes('*')) { router.replace('/driver'); return; } // drivers only get the driver portal
      const p = await api<{ entities: EntityMeta[]; groups: Record<string, GroupMeta> }>('/tenant/p-meta'); setState({ me: m.data, entities: p.data.entities, groups: p.data.groups ?? {} });
    })
      .catch((e: ApiError) => { if (e.status === 401) router.replace(e.code === 'SESSION_IDLE' ? '/login?idle=1' : '/login'); else setErr(e); });
  }, [router]);
  useEffect(() => { if (!state) return; api<any[]>('/tenant/notifications').then((r) => setUnread(r.data.filter((n) => !n.readAt).length)).catch(() => {}); api<any>('/tenant/subscription').then((r) => setAccess(r.data)).catch(() => {}); api<any[]>('/tenant/announcements').then((r) => setAnns(r.data)).catch(() => {}); }, [state, path]);

  useEffect(() => { onRefTitles((titles) => setRefs((p) => { const n = { ...p }; for (const [k, m] of Object.entries(titles)) { const have = new Set((n[k] ?? []).map((x) => x.id)); n[k] = [...(n[k] ?? []), ...Object.entries(m).filter(([id]) => !have.has(id)).map(([id, title]) => ({ id, title }))]; } return n; }));
    return () => onRefTitles(null); }, []);
  const ensureRefs = useCallback((keys: (string | undefined)[]) => {
    for (const k of keys) {
      if (!k || asked.current.has(k) || !state?.entities.some((e) => e.key === k)) continue; asked.current.add(k);
      const def = state.entities.find((e) => e.key === k)!;
      api<Rec[]>(`/tenant/p/${k}?pageSize=100`).then((r) => setRefs((p) => ({ ...p, [k]: r.data.map((x) => ({ id: x.id, title: titleOf(def, x) })) }))).catch(() => {});
    }
  }, [state]);

  // P1-3: the business requires two-step sign-in and this account has not turned it on yet: that comes first
  if (err?.code === 'MFA_SETUP_REQUIRED') return <div className="auth"><div className="stack" style={{ maxWidth: 520, width: '100%' }}><div className="alert warn" role="status">{err.message}</div><TwoFactor scope="tenant" locale={locale} required onEnabled={() => window.location.reload()} /><button className="btn" onClick={() => void api('/auth/logout', { method: 'POST' }).catch(() => {}).then(() => router.replace('/login'))}>{t('logout')}</button></div></div>;
  if (err) return <div className="auth"><div className="card stack"><div className="alert error" role="alert">{err.code === 'ACCOUNT_SUSPENDED' ? err.message : t('error') + ': ' + err.message}</div><Link className="btn" href="/login">{t('login')}</Link></div></div>;
  if (!state) return <div className="auth"><Loading /></div>;
  const { me, entities, groups } = state; const currency = me.tenant.currency;
  const label = (e: EntityMeta) => (locale === 'ar' ? e.labelAr : e.labelEn);
  const ctx: Ctx = { me, entities, locale, currency, entity: (k) => entities.find((e) => e.key === k), label, recTitle: titleOf, ensureRefs, refOptions: (k) => refs[k] ?? [],
    refTitle: (k, id) => (id ? (k ? refs[k]?.find((x) => x.id === id)?.title : undefined) ?? String(id).slice(0, 8) : '—'),
    can: (perm) => me.permissions.includes('*') || me.permissions.includes(perm) || me.permissions.includes(perm.split('.')[0] + '.*'), money: (n) => fmtMoney(n, currency, locale) };
  // one menu entry per destination and per name: workflow pages and their board shortcuts used to list the same thing twice (plan 3.4)
  const P = me.tenant.productSlug; const L = (ar: string, en: string) => (locale === 'ar' ? ar : en);
  const work: [unknown, string, string][] = [
    [P === 'medical' && ctx.can('appointments.read'), '/app/today', L('اليوم', 'Today')],
    [P === 'medical' && (ctx.can('inquiries.read') || ctx.can('appointmentRequests.read')), '/app/inbox', L('الطلبات الواردة', 'Inbox')],
    [P === 'medical' && (ctx.can('dentalChart.read') || ctx.can('dentalPlans.read')), '/app/dental', L('وحدة الأسنان', 'Dental unit')],
    [P === 'construction' && ctx.can('workLogs.create'), '/app/crew', L('حضور العمال', 'Crew attendance')],
    [P === 'booking' && ctx.can('appointments.create'), '/app/book', L('حجز جديد', 'New booking')],
    [P === 'booking' && ctx.can('inventory.read'), '/app/salon-stock', L('المخزون حسب الفرع', 'Stock by branch')],
    [P === 'learning' && ctx.can('timetable.read'), '/app/timetable', L('جدول الحصص', 'Timetable')],
    [P === 'automotive' && ctx.can('sales.create'), '/app/counter', L('كاشير المحل', 'Parts counter')],
    [P === 'automotive' && ctx.can('eInvoice.read'), '/app/e-invoice', L('الفاتورة الإلكترونية', 'E-invoicing')],
    [P === 'restaurant' && ctx.can('recipes.read'), '/app/food-cost', L('تكلفة الأصناف', 'Food cost')],
    [P === 'restaurant' && ctx.can('kitchen.read'), '/app/kitchen', L('شاشة المطبخ', 'Kitchen')],
    [P === 'realestate' && ctx.can('properties.create'), '/app/property-new', L('عقار جديد', 'New property')],
    [P === 'realestate' && ctx.can('installments.read'), '/app/collections', L(...MONEY_PAGES['/app/collections'])],
    [P === 'realestate' && (ctx.can('installments.read') || ctx.can('expenses.read') || (ctx.can('brokers.read') && ctx.can('sales.read'))), '/app/estate-money', L(...MONEY_PAGES['/app/estate-money'])],
    [P === 'medical' && ctx.can('appointments.read'), '/app/clinic-reports', L('تقارير العيادة', 'Clinic reports')],
    [BOARDS[P] && entities.some((e) => e.key === BOARDS[P].entity), '/app/board', BOARDS[P]?.title[locale] ?? ''],
    [P === 'realestate' && ctx.can('leads.read'), '/app/lead-performance', L('أداء العملاء المحتملين', 'Lead performance')],
    [P === 'business' && ctx.can('quotations.read'), '/app/quotations', L('عروض الأسعار', 'Quotations')],
    [P === 'business' && ctx.can('journal.read'), '/app/finance', L(...MONEY_PAGES['/app/finance'])],
    [P === 'business' && (ctx.can('tasks.read') || ctx.can('projects.read')), '/app/work', L('المشاريع والمهام', 'Projects & tasks')],
    [P === 'business' && (ctx.can('content.read') || ctx.can('campaigns.read') || ctx.can('shoots.read')), '/app/studio', L('استوديو المحتوى والحملات', 'Content & campaigns studio')],
    [P === 'business', '/app/reports', L('التقارير والتحليلات', 'Reports & analytics')],
    [P === 'business' && ctx.can('stock.read'), '/app/stock', L('المخزون حسب المخزن', 'Stock by warehouse')],
    [P === 'fleet' && ctx.can('collections.read'), '/app/cash', L(...MONEY_PAGES['/app/cash'])],
    [P === 'fleet' && ctx.can('dispatch.create'), '/app/routes', L('تخطيط المسارات', 'Route planning')],
    [P === 'automotive' && ctx.can('workOrders.read'), '/app/workorders', L('أوامر الشغل', 'Work orders')],
    [P === 'automotive' && ctx.can('warranties.read'), '/app/warranties', L('الضمان', 'Warranties')],
    [P === 'construction' && ctx.can('estimates.read'), '/app/estimates', L('المقايسات والمستخلصات', 'Estimates & claims')],
    [P === 'realestate' && ctx.can('commissions.read'), '/app/commissions', L('صرف العمولات', 'Commission payouts')],
    [P === 'realestate' && (ctx.can('sales.read') || ctx.can('rentals.read')), '/app/contracts', L('العقود', 'Contracts')],
    [P === 'learning' && ctx.can('courses.read'), '/app/course-builder', L('بناء الكورس', 'Course builder')],
    ...Object.entries(BOARDS).filter(([k, c]) => k.startsWith(`${P}:`) && entities.some((e) => e.key === c.entity)).map(([k, c]): [unknown, string, string] => [true, `/app/board?b=${k.split(':')[1]}`, c.title[locale]]),
    [P === 'medical' && ctx.can('dispensing.read'), '/app/pharmacy', L('الصيدلية', 'Pharmacy')],
    [P === 'medical' && ctx.can('labs.read'), '/app/lab', L('المعمل', 'Laboratory')],
    [P === 'medical' && ctx.can('imaging.read'), '/app/radiology', L('الأشعة', 'Radiology')],
    [['booking', 'medical'].includes(P), '/app/calendar', L('التقويم', 'Calendar')],
    [entities.find((e) => e.key === 'paymentRequest'), '/app/payments', L(...MONEY_PAGES['/app/payments'])],
    [P === 'business' && entities.find((e) => e.key === 'attendance'), '/app/attendance', L('الحضور والانصراف', 'Attendance')],
    [P === 'business' && entities.find((e) => e.key === 'quotation'), '/app/board?b=quotations', L('عروض الأسعار', 'Quotations')],
    [P === 'business' && entities.find((e) => e.key === 'jobApplication'), '/app/board?b=applications', L('طلبات التوظيف', 'Applications')],
    [P === 'construction', '/app/projects', L('لوحة المشاريع', 'Project cockpit')],
    [P === 'learning', '/app/board?b=reviews', L('مراجعة التقييمات', 'Review moderation')],
    [P === 'fleet' && ctx.can('shipments.read'), '/app/proofs', L('إثباتات التسليم', 'Delivery proofs')],
    [P === 'fleet' && ctx.can('employees.manage'), '/app/driver-accounts', L('حسابات المناديب', 'Driver logins')],
    [P === 'automotive', '/app/board?b=requests', L('طلبات الحجز والأسعار', 'Booking & quotes')],
    [P === 'realestate', '/app/board?b=leads', L('العملاء المحتملون', 'Leads pipeline')],
    [P === 'realestate', '/app/board?b=viewings', L('المعاينات', 'Viewings')],
    [P === 'restaurant' && entities.find((e) => e.key === 'order')?.canCreate, '/app/pos', L('نقطة البيع', 'POS')],
    [P === 'restaurant' && ctx.can('tables.read'), '/app/floor', L('الصالة', 'Dining room')],
    [P === 'restaurant' && ctx.can('journal.read'), '/app/treasury', L(...MONEY_PAGES['/app/treasury'])],
    [P === 'restaurant' && ctx.can('stock.read'), '/app/usage', L('الاستهلاك النظري والفعلي', 'Theoretical vs actual')],
    [P === 'restaurant' && ctx.can('tables.update'), '/app/table-qr', L('رموز QR للطاولات', 'Table QR codes')],
  ];
  const settingsLinks: [unknown, string, string][] = [
    [ctx.can('subscription.manage'), '/app/billing', t('billing')], [ctx.can('roles.manage'), '/app/roles', L('الأدوار والصلاحيات', 'Roles & permissions')], [ctx.can('tenant.settings'), '/app/settings', t('settings')],
    // Developers lives inside Settings (one link there); someone given only «المطورين» cannot open Settings, so the menu takes them straight to it
    [!ctx.can('tenant.settings') && ctx.can('developers.manage'), '/app/settings/developers', L('المطورين', 'Developers')],
    [ctx.can('tenant.settings'), '/app/site', t('website')], [ctx.can('domains.manage'), '/app/domains', t('domains')], [ctx.can('tenant.settings'), '/app/outbox', L('الرسائل الصادرة', 'Outbox')],
    [ctx.can('employees.read'), '/app/team', t('team')], [ctx.can('audit.read'), '/app/audit', t('audit')],
  ];
  const keeper = menuKeeper(locale === 'ar' ? 'ar' : 'en'); // one entry per destination; two destinations with one name both stay, the later named by what it is
  const keep = <T extends { href: string; text: string }>(i: T) => !!keeper(i);
  const topItems: MenuItem[] = [{ href: '/app', text: t('dashboard'), exact: true }, ...work.filter(([ok]) => ok).map(([, href, text]) => ({ href, text }))].filter((i) => keep(i));
  const groupItems = Object.entries(groups).sort((x, y) => x[1].order - y[1].order).map(([gk, g]) => ({ gk, g, items: entities.filter((e) => (e.group ?? 'setup') === gk).map((e) => ({ href: `/app/e/${e.key}`, text: label(e) })).filter((i) => keep(i)) })).filter((x) => x.items.length);
  const contactItems: MenuItem[] = (entities.some((e) => e.partyRole) ? [{ href: '/app/contacts', text: L('جهات الاتصال', 'Contacts') }] : []).filter((i) => keep(i));
  const settingItems: MenuItem[] = settingsLinks.filter(([ok]) => ok).map(([, href, text]) => ({ href, text, settings: true })).filter((i) => keep(i));
  const allItems = [...topItems, ...groupItems.flatMap((x) => x.items), ...contactItems, ...settingItems];
  const full = menuSections(P, [...topItems, ...contactItems], groupItems, settingItems); // the full menu in its fixed sections; allItems keeps the old order the essential menu is filled from
  const essential = essentialOf(P, allItems); const showEssential = !!essential && !fullMenu;
  const navLink = (i: MenuItem) => <Link key={i.href} className="item" href={i.href} aria-current={(i.exact ? path === i.href : path === i.href || path.startsWith(i.href + '/')) ? 'page' : undefined} onClick={() => setOpen(false)}><Icon name={iconFor(i.href)} size={19} />{i.text}</Link>;
  const setMenu = (full: boolean) => { setFullMenu(full); try { localStorage.setItem(MENU_KEY, full ? 'full' : 'essential'); } catch { /* private mode: the choice lasts for this visit */ } };
  async function logout() { await api('/auth/logout', { method: 'POST' }).catch(() => {}); if ('caches' in window) await caches.delete('codela-counter-v1').catch(() => false); router.replace('/login'); } // the offline counter copy goes with the session
  return (
    <AppCtx.Provider value={ctx}>
      <style>{themeToCssVars(me.tenant.productSlug as ProductSlug)}</style>
      <FontLinks slug={me.tenant.productSlug} />
      <div className="shell" data-product={me.tenant.productSlug}>
        <aside className={`sidebar${open ? ' open' : ''}`} aria-label="Navigation">
          <div className="brand"><span className="dot" />{me.tenant.name}</div>
          {showEssential ? <>
            {allItems.filter((i) => essential.has(i.href)).map(navLink)}
            <button type="button" className="item nav-toggle" onClick={() => setMenu(true)}><Icon name="grid" size={18} />{L('كل الأقسام', 'All sections')} <span className="small">({allItems.length})</span></button>
          </> : <>
            {essential && <button type="button" className="item nav-toggle" onClick={() => setMenu(false)}><Icon name="star" size={18} />{L('القائمة الأساسية', 'Essential menu')}</button>}
            {full.top.map(navLink)}
            {full.sections.map((sec) => { // U-1: the same fixed sections in every product; settings stay open as before
              const active = sec.items.some((i) => path === i.href || path.startsWith(i.href + '/'));
              return <details key={sec.key} className="nav-group" open={active || sec.key === 'settings' || undefined}><summary><Icon name={sec.icon} size={18} /> {locale === 'ar' ? sec.ar : sec.en}<span className="small"> ({sec.items.length})</span></summary>{sec.items.map(navLink)}</details>;
            })}
          </>}
        </aside>
        <div style={{ minWidth: 0 }}>
          <div className="topbar">
            <button className="btn sm menu-btn" onClick={() => setOpen((o) => !o)} aria-label="Menu">☰</button>
            <GlobalSearch /><QuickAdd /><AssistantButton /><span className="grow" />
            <Link className="btn sm" href="/app/notifications" aria-label={unread > 0 ? `${t('notifications')} ${unread}` : t('notifications')}><Icon name="bell" size={16} />{unread > 0 && <span className="badge info">{unread}</span>}</Link>
            <span data-tour="lang" style={{ display: 'contents' }}><LocaleSwitch /></span><ThemeToggle /><button className="btn sm" onClick={logout}>{t('logout')}</button>
          </div>
          {anns.map((a) => <div key={a.id} className={`alert ${a.level === 'critical' ? 'error' : a.level === 'warning' ? 'warn' : 'info'}`} style={{ margin: '12px 24px 0' }} role="status"><b>{locale === 'ar' ? a.titleAr : a.titleEn}</b>{(locale === 'ar' ? a.bodyAr : a.bodyEn) && <span> — {locale === 'ar' ? a.bodyAr : a.bodyEn}</span>}</div>)}{access && access.access !== 'full' && <div className="alert warn" style={{ margin: '12px 24px 0' }} role="status">{t('readOnlyNote')} <Link href="/app/billing">{t('billing')}</Link></div>}
          <main className="main-pane" id="main" tabIndex={-1}><Tour />{children}</main>
        </div>
      </div>
    </AppCtx.Provider>
  );
}
function titleOf(def: EntityMeta, r: Rec): string {
  const base = def.titleField === '$code' ? r.code : r.data[def.titleField];
  return [base ?? r.id.slice(0, 8), def.titleField !== '$code' && r.code ? `· ${r.code}` : ''].filter(Boolean).join(' ');
}

function GlobalSearch() {
  const { t } = useI18n(); const app = useApp(); const router = useRouter(); const [q, setQ] = useState(''); const [rows, setRows] = useState<any[]>([]); const [open, setOpen] = useState(false);
  useEffect(() => { if (q.trim().length < 2) { setRows([]); return; } const h = setTimeout(() => { api<any[]>(`/search?q=${encodeURIComponent(q)}&pageSize=8`).then((r) => { setRows(r.data); setOpen(true); }).catch(() => setRows([])); }, 250); return () => clearTimeout(h); }, [q]);
  return (
    <div className="searchbox" role="search">
      <input type="search" value={q} placeholder={t('searchPlaceholder')} aria-label={t('search')} onChange={(e) => setQ(e.target.value)} onFocus={() => rows.length && setOpen(true)} onBlur={() => setTimeout(() => setOpen(false), 150)}
        onKeyDown={(e) => { if (e.key === 'Enter' && q.trim()) router.push(`/app/search?q=${encodeURIComponent(q)}`); if (e.key === 'Escape') { setOpen(false); setQ(''); } }} />
      {open && <div className="dropdown">{app.entities.filter((e) => e.canCreate && e.partyRole && q.trim().length >= 2).slice(0, 2).map((e) => <Link key={'new' + e.key} href={`/app/e/${e.key}/new?name=${encodeURIComponent(q.trim())}`}><span>＋ {app.label(e)}: «{q.trim()}»</span></Link>)}{rows.length ? rows.map((r) => <Link key={r.entityType + r.entityId} href={`/app/e/${r.entityType}/${r.entityId}`}><span>{r.title}</span><span className="muted small">{app.entity(r.entityType) ? app.label(app.entity(r.entityType)!) : r.entityType}</span></Link>) : <div className="muted" style={{ padding: 12 }}>{t('noResults')}</div>}</div>}
    </div>
  );
}
