'use client';
import { Icon } from '@/components/site2/Icon';
import Link from 'next/link';
import { useState } from 'react';
import { api } from '@/lib/api';
import { Loading, useApp, useAsync } from '@/components/app/AppShell';
import { useI18n } from '@/components/Providers';
import { newRecordHref } from '@/lib/new-record';

// the few records every product needs before it is usable (same list the dashboard checklist uses)
const CORE: Record<string, string[]> = {
  booking: ['branch', 'service', 'staff', 'schedule', 'bookingRule', 'policy'], medical: ['doctor', 'doctorSchedule', 'service'], restaurant: ['menuCategory', 'menuItem', 'restaurantTable'], ecommerce: ['category', 'product', 'shippingMethod'],
  realestate: ['property', 'broker'], learning: ['course', 'instructor'], construction: ['project', 'client'], automotive: ['customer', 'vehicle', 'service'], fleet: ['driver', 'fleetVehicle', 'shippingFeeRule'], business: ['customer', 'product'],
};

/** Setup wizard (plan 4.3): one step at a time. Progress is the real data, so it is saved after every step and survives closing the browser; "skip" is remembered per business. */
export default function Setup() {
  const app = useApp(); const { locale } = useI18n(); const ar = locale === 'ar'; const L = (a: string, e: string) => (ar ? a : e);
  const skipKey = `codela-setup-skip-${app.me.tenant.id}`;
  const manualKey = `codela-setup-manual-${app.me.tenant.id}`; const [manual, setManual] = useState<string[]>(() => { try { return JSON.parse(localStorage.getItem(manualKey) ?? '[]'); } catch { return []; } });
  const [skipped, setSkipped] = useState<string[]>(() => { try { return JSON.parse(localStorage.getItem(skipKey) ?? '[]'); } catch { return []; } });
  const keys = (CORE[app.me.tenant.productSlug] ?? []).filter((k) => app.entity(k));
  const state = useAsync(async () => {
    const done: Record<string, boolean> = {};
    for (const k of keys) { try { const r = await api<unknown[]>(`/tenant/p/${k}?pageSize=1`); done[k] = (r.meta?.total ?? r.data.length) > 0; } catch { done[k] = false; } }
    // booking: a staff member only counts as ready once linked to at least one service
    if (app.me.tenant.productSlug === 'booking' && done.staff) { try { done.staffSkills = (await api<{ data: { skills?: unknown[] } }[]>('/tenant/p/staff?pageSize=100')).data.some((r: { data: { skills?: unknown[] } }) => (r.data.skills ?? []).length > 0); } catch { done.staffSkills = false; } }
    let published = false; if (app.can('tenant.settings')) try { published = !!(await api<{ publishedAt: string | null }>('/tenant/site')).data.publishedAt; } catch { /* no site permission */ }
    return { done, published };
  }, []);
  if (!state.data) return <Loading />;
  const { done, published } = state.data;
  const isSalon = app.me.tenant.productSlug === 'booking';
  const markDone = (id: string) => { const next = [...manual, id]; setManual(next); try { localStorage.setItem(manualKey, JSON.stringify(next)); } catch { /* ignore */ } };
  const lead = isSalon ? [{ id: 'profile', ok: manual.includes('profile'), href: '/app/settings', title: L('هوية النشاط: الاسم والدولة والعملة والتوقيت', 'Business identity: name, country, currency and time zone'), hint: L('راجع بيانات نشاطك في الإعدادات ثم ارجع هنا.', 'Review your business details in settings, then come back.'), manual: true }] : [];
  const steps = [...lead, ...keys.flatMap((k) => (isSalon && k === 'staff' ? [k, 'staffSkills'] : [k])).map((k) => k === 'staffSkills'
      ? { id: k, ok: !!done[k], href: '/app/e/staff', title: L('اربط الموظفين بالخدمات التي يؤدونها', 'Link staff to the services they perform'), hint: L('افتح الموظف وأضف الخدمات في حقل المهارات، وإلا لن تظهر له مواعيد.', 'Open a staff member and add services in the skills field, otherwise no slots will be offered.') }
      : { id: k, ok: !!done[k], href: newRecordHref(k), title: `${L('أضف', 'Add')}: ${app.label(app.entity(k)!)}`, hint: L('أدخل الأساسيات فقط الآن، ويمكنك إكمال التفاصيل لاحقًا.', 'Enter the basics now; you can complete the details later.') }),
    { id: 'site', ok: published, href: '/app/site', title: L('خصّص موقعك وانشره', 'Customise and publish your website'), hint: L('اختر الشكل والمحتوى ثم اضغط نشر.', 'Pick the look and content, then press publish.') }];
  const pending = steps.filter((s) => !s.ok && !skipped.includes(s.id)); const current = pending[0]; const doneCount = steps.filter((s) => s.ok).length;
  const skip = (id: string) => { const next = [...skipped, id]; setSkipped(next); try { localStorage.setItem(skipKey, JSON.stringify(next)); } catch { /* ignore */ } };
  return (
    <div className="stack" style={{ maxWidth: 640 }}>
      <h1 style={{ fontSize: '1.6rem', margin: 0 }}>{L('معالج إعداد حسابك', 'Set up your account')}</h1>
      <div className="row between"><span className="muted">{L(`أنجزت ${doneCount} من ${steps.length}`, `${doneCount} of ${steps.length} done`)}</span></div>
      <div className="bar" role="progressbar" aria-valuenow={doneCount} aria-valuemin={0} aria-valuemax={steps.length}><i style={{ width: `${(doneCount / steps.length) * 100}%` }} /></div>
      {current ? (
        <section className="card stack" aria-live="polite"><b style={{ fontSize: '1.15rem' }}>{current.title}</b><p className="muted" style={{ margin: 0 }}>{current.hint}</p>
          <div className="row"><Link className="btn primary" href={current.href}>{L('ابدأ هذه الخطوة', 'Start this step')}</Link>{'manual' in current && <button className="btn" onClick={() => markDone(current.id)}>{L('تمت المراجعة', 'Reviewed')}</button>}<button className="btn" onClick={() => skip(current.id)}>{L('تخطَّ الآن', 'Skip for now')}</button></div></section>
      ) : <section className="card alert ok" role="status">{L('كل الخطوات اكتملت. حسابك جاهز للاستخدام.', 'All steps are done. Your account is ready.')} <Link className="btn sm" href="/app">{L('لوحة التحكم', 'Dashboard')}</Link></section>}
      <ul className="stack" style={{ listStyle: 'none', padding: 0, margin: 0 }}>{steps.map((s) => <li key={s.id} className="row"><span aria-hidden="true"><Icon name={s.ok ? 'check' : skipped.includes(s.id) ? 'refresh' : 'circle'} size={18} /></span><span className={s.ok ? 'muted' : undefined}>{s.title}</span></li>)}</ul>
    </div>
  );
}
