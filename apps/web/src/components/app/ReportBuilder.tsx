'use client';
import { Icon } from '@/components/site2/Icon';
import { useEffect, useState, type FormEvent } from 'react';
import { intlTag } from '@codela/shared/src/locales';
import { ApiError, api } from '@/lib/api';
import { enumLabel, fieldLabel } from '@/lib/i18n';
import { useApp, useAsync, type FieldMeta } from './AppShell';

/* Reports page -> "Build a report" (CODELA 2.0 phase 4): pick a record type, what to group by, count or add up, and an optional filter.
 * The server stores it as a report definition of the same kind as the built-in ones and runs it through the same engine; "on the dashboard"
 * pins it to the home page. Built reports appear in the list above, next to the built-in ones. */
type Def = { entity: string; groupBy: string; agg: 'count' | 'sum'; field?: string; where?: Record<string, string | number | boolean> };
interface CR { id: string; name: string; def: Def; pinned: boolean; schedule?: { every: Every } | null }
type Every = 'daily' | 'weekly' | 'monthly';
interface Ex { id: string; reportId: string; createdAt: string }
const IN = { width: 'auto', flex: '1 1 160px', maxWidth: 320, minWidth: 0 } as const;
const groupable = (f: FieldMeta) => !['lines', 'text'].includes(f.type) && !f.hidden;

export function ReportBuilder({ onChange }: { onChange: () => void }) {
  const app = useApp(); const { locale } = app; const t = (ar: string, en: string) => (locale === 'ar' ? ar : en);
  const list = useAsync(() => api<CR[]>('/tenant/custom-reports'), []); const runs = useAsync(() => api<Ex[]>('/tenant/custom-reports/exports'), []);
  const adv = !!(list.data?.meta as { advancedReports?: boolean } | undefined)?.advancedReports; // scheduled exports: Advanced reports (plan or add-on)
  const EVERY: [Every | '', string, string][] = [['', 'بدون', 'Off'], ['daily', 'يوميًا', 'Daily'], ['weekly', 'أسبوعيًا', 'Weekly'], ['monthly', 'شهريًا', 'Monthly']];
  const entities = app.entities.filter((e) => Object.values(e.fields).some(groupable));
  const blank = (): CR & { id: string } => ({ id: '', name: '', pinned: true, def: { entity: entities[0]?.key ?? '', groupBy: '', agg: 'count' } });
  const [d, setD] = useState<(CR & { id: string }) | null>(null); const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const e = d ? app.entity(d.def.entity) : undefined; const fields = Object.entries(e?.fields ?? {});
  const groups = fields.filter(([, f]) => groupable(f)); const numbers = fields.filter(([, f]) => ['int', 'money'].includes(f.type) && !f.hidden);
  const filters = fields.filter(([, f]) => ['enum', 'bool', 'ref'].includes(f.type) && !f.hidden);
  const [wf, wv] = Object.entries(d?.def.where ?? {})[0] ?? ['', ''];
  useEffect(() => { const f = e?.fields[wf]; if (f?.type === 'ref') app.ensureRefs([f.entity]); }, [app, e, wf]);
  const setDef = (p: Partial<Def>) => d && setD({ ...d, def: { ...d.def, ...p } });
  const fail = (x: unknown) => setMsg({ ok: false, text: x instanceof ApiError ? x.message : t('حدث خطأ', 'Something went wrong') });
  const after = (text: string) => { setMsg({ ok: true, text }); setD(null); list.reload(); onChange(); };
  async function save(ev: FormEvent) {
    ev.preventDefault(); if (!d) return; setMsg(null);
    const def: Def = { entity: d.def.entity, groupBy: d.def.groupBy || groups[0]?.[0] || '', agg: d.def.agg, ...(d.def.agg === 'sum' ? { field: d.def.field || numbers[0]?.[0] } : {}), ...(wf && wv !== '' ? { where: { [wf]: wv } } : {}) };
    const name = d.name.trim() || `${app.label(e!)} — ${fieldLabel(def.groupBy, locale, e?.fields[def.groupBy])}`;
    try { await api(d.id ? `/tenant/custom-reports/${d.id}` : '/tenant/custom-reports', { method: d.id ? 'PUT' : 'POST', body: { name, def, pinned: d.pinned } }); after(t('تم حفظ التقرير', 'Report saved')); } catch (x) { fail(x); }
  }
  async function plan(r: CR, every: Every | '') { setMsg(null); try { await api(`/tenant/custom-reports/${r.id}/schedule`, { method: 'PATCH', body: { every: every || null } }); setMsg({ ok: true, text: every ? t('هيتبعتلك التقرير في الإشعارات والبريد، وتقدر تنزّله Excel من هنا.', 'The report will reach you in notifications and by e-mail, and you can download it as Excel here.') : t('تم إيقاف الجدولة', 'Schedule switched off') }); list.reload(); } catch (x) { fail(x); } }
  async function pin(r: CR) { setMsg(null); try { await api(`/tenant/custom-reports/${r.id}/pin`, { method: 'PATCH', body: { pinned: !r.pinned } }); list.reload(); onChange(); } catch (x) { fail(x); } }
  async function remove(r: CR) { if (!window.confirm(t(`حذف التقرير «${r.name}»؟ البيانات نفسها لا تتأثر.`, `Delete the report "${r.name}"? The data itself is not affected.`))) return; setMsg(null); try { await api(`/tenant/custom-reports/${r.id}`, { method: 'DELETE' }); after(t('تم حذف التقرير', 'Report deleted')); } catch (x) { fail(x); } }
  const wField = e?.fields[wf];
  return (
    <section className="card stack" id="report-builder" aria-labelledby="rb-sec">
      <div className="row between"><h2 id="rb-sec" style={{ margin: 0, fontSize: '1.2rem' }}>{t('تقاريري', 'My reports')}</h2>
        {!d && <button type="button" className="btn primary" onClick={() => { setMsg(null); setD(blank()); }}>{t('+ بناء تقرير', '+ Build a report')}</button>}</div>
      <span className="hint">{t('اختار نوع السجل، والتجميع، والعدّ أو الجمع، وفلتر اختياري. التقرير بيتحسب بنفس طريقة التقارير الجاهزة، وتقدر تثبته على الرئيسية.', 'Choose a record type, how to group it, count or add up, and an optional filter. It is worked out the same way as the ready-made reports, and can be pinned to the dashboard.')}</span>
      {msg && <div className={`alert ${msg.ok ? 'ok' : 'error'}`} role={msg.ok ? 'status' : 'alert'}>{msg.text}</div>}
      {d && <form className="card stack" onSubmit={save} aria-label={t('منشئ التقرير', 'Report builder')} style={{ borderStyle: 'dashed' }}>
        <div className="row"><span>{t('عدد / مجموع', 'Count / total of')}</span>
          <select style={IN} aria-label={t('نوع السجل', 'Record type')} value={d.def.entity} onChange={(x) => setD({ ...d, def: { entity: x.target.value, groupBy: '', agg: 'count' } })}>{entities.map((x) => <option key={x.key} value={x.key}>{app.label(x)}</option>)}</select>
          <select style={IN} aria-label={t('الحساب', 'Measure')} value={d.def.agg} onChange={(x) => setDef({ agg: x.target.value as Def['agg'] })}><option value="count">{t('عددها', 'how many')}</option>{numbers.length > 0 && <option value="sum">{t('مجموع', 'total of')}</option>}</select>
          {d.def.agg === 'sum' && <select style={IN} aria-label={t('الرقم المجموع', 'Number to add up')} value={d.def.field ?? numbers[0]?.[0]} onChange={(x) => setDef({ field: x.target.value })}>{numbers.map(([k, f]) => <option key={k} value={k}>{fieldLabel(k, locale, f)}</option>)}</select>}</div>
        <div className="row"><span>{t('حسب', 'by')}</span><select style={IN} aria-label={t('التجميع حسب', 'Group by')} value={d.def.groupBy || groups[0]?.[0]} onChange={(x) => setDef({ groupBy: x.target.value })}>{groups.map(([k, f]) => <option key={k} value={k}>{fieldLabel(k, locale, f)}</option>)}</select></div>
        <div className="row"><span>{t('بس اللي', 'only where')}</span>
          <select style={IN} aria-label={t('حقل الفلتر', 'Filter field')} value={wf} onChange={(x) => setDef({ where: x.target.value ? { [x.target.value]: '' } : undefined })}><option value="">{t('كل السجلات', 'all records')}</option>{filters.map(([k, f]) => <option key={k} value={k}>{fieldLabel(k, locale, f)}</option>)}</select>
          {wField && <select style={IN} aria-label={t('قيمة الفلتر', 'Filter value')} value={String(wv)} onChange={(x) => setDef({ where: { [wf]: wField.type === 'bool' ? x.target.value === '1' : x.target.value } })}><option value="">—</option>
            {wField.type === 'enum' ? (wField.values ?? []).map((v) => <option key={v} value={v}>{enumLabel(v, locale, wField)}</option>) : wField.type === 'bool' ? <><option value="1">{t('نعم', 'Yes')}</option><option value="0">{t('لا', 'No')}</option></> : app.refOptions(wField.entity ?? '').map((o) => <option key={o.id} value={o.id}>{o.title}</option>)}</select>}</div>
        <div className="grid g2"><label className="field">{t('اسم التقرير (اختياري)', 'Report name (optional)')}<input value={d.name} onChange={(x) => setD({ ...d, name: x.target.value })} maxLength={120} /></label>
          <label className="row" style={{ alignSelf: 'end' }}><input type="checkbox" checked={d.pinned} onChange={(x) => setD({ ...d, pinned: x.target.checked })} />{t('اعرضه في الرئيسية', 'Show it on the dashboard')}</label></div>
        <div className="row"><button className="btn primary">{t('حفظ التقرير', 'Save report')}</button><button type="button" className="btn" onClick={() => setD(null)}>{t('إلغاء', 'Cancel')}</button></div></form>}
      {!list.data ? <div className="skeleton" style={{ height: 40 }} /> : !list.data.data.length ? <p className="muted">{t('لم تبنِ تقارير بعد.', 'You have not built any reports yet.')}</p>
        : <ul className="stack" style={{ listStyle: 'none', margin: 0, padding: 0 }}>{list.data.data.map((r) => (
          <li key={r.id} className="stack" style={{ gap: 4 }} data-testid="custom-report"><div className="row between"><b>{r.name}</b><div className="row" style={{ gap: 6 }}>
            <label className="row" style={{ gap: 6 }}><input type="checkbox" checked={r.pinned} onChange={() => pin(r)} />{t('في الرئيسية', 'On dashboard')}</label>
            <button type="button" className="btn sm" onClick={() => { setMsg(null); setD({ ...r }); }}>{t('تعديل', 'Edit')}</button><button type="button" className="btn sm danger" onClick={() => remove(r)}>{t('حذف', 'Delete')}</button></div></div>
            <div className="row small" style={{ gap: 6 }}><span className="muted">{t('تصدير مجدول', 'Scheduled export')}</span>
              <select style={{ ...IN, flex: '0 1 140px' }} aria-label={t('تصدير مجدول', 'Scheduled export')} value={r.schedule?.every ?? ''} disabled={!adv && !r.schedule} onChange={(x) => plan(r, x.target.value as Every | '')}>{EVERY.map(([v, ar, en]) => <option key={v} value={v} disabled={!adv && v !== ''}>{t(ar, en)}</option>)}</select>
              {(runs.data?.data ?? []).filter((x) => x.reportId === r.id).slice(0, 3).map((x) => <a key={x.id} className="btn sm" href={`/api/v1/tenant/custom-reports/exports/${x.id}/xlsx?lang=${locale}`} data-testid="report-export"><Icon name="chart" size={16} /> {new Date(x.createdAt).toLocaleDateString(intlTag(locale, 'date'))}</a>)}</div></li>))}</ul>}
      {list.data && list.data.data.length > 0 && !adv && <span className="hint" data-testid="advanced-reports-off">{t('التصدير المجدول (تقرير بيوصلك يوميًا أو أسبوعيًا أو شهريًا مع ملف Excel) جزء من التقارير المتقدمة في الباقة الاحترافية وباقة الأعمال.', 'Scheduled export (a report that reaches you daily, weekly or monthly, with an Excel file) is part of Advanced reports in the Professional and Business plans.')}</span>}
    </section>
  );
}
