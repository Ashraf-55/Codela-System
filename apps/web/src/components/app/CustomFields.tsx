'use client';
import { useState, type FormEvent } from 'react';
import { ApiError, api } from '@/lib/api';
import { useApp, useAsync } from './AppShell';

/* Settings -> Extra fields (CODELA 2.0 phase 4): a business adds its own fields to a record type. They then show in that type's form,
 * can be filtered, sorted, exported, used in automation rules and reports; nothing is deleted - a field is hidden, its data kept. */
type Opt = { value: string; ar: string; en: string };
interface CF { id: string; entity: string; key: string; labelAr: string; labelEn: string; type: string; options: Opt[]; inList: boolean; hidden: boolean }
const TYPES: [string, string, string][] = [['string', 'نص قصير', 'Short text'], ['text', 'نص طويل', 'Long text'], ['int', 'رقم', 'Number'], ['money', 'مبلغ', 'Amount'], ['date', 'تاريخ', 'Date'], ['bool', 'نعم / لا', 'Yes / no'], ['enum', 'قائمة اختيارات', 'List of choices']];
/** One choice per line: "عربي | English" (or one name for both). Existing choices keep their stored value in order. */
const parseOpts = (text: string, keep: Opt[]): Opt[] => {
  let n = keep.reduce((m, o) => Math.max(m, Number(o.value.slice(1)) || 0), 0);
  return text.split('\n').map((l) => l.trim()).filter(Boolean).map((l, i) => { const [ar, en] = l.split('|').map((x) => x.trim()); return { value: keep[i]?.value ?? `o${++n}`, ar: ar || en, en: en || ar }; });
};
const optsText = (o: Opt[]) => o.map((x) => (x.ar === x.en ? x.ar : `${x.ar} | ${x.en}`)).join('\n');

export function CustomFields() {
  const app = useApp(); const { locale } = app; const t = (ar: string, en: string) => (locale === 'ar' ? ar : en);
  const entities = app.entities.filter((e) => !(e.noCreate && e.noUpdate));
  const [entity, setEntity] = useState(entities[0]?.key ?? ''); const res = useAsync(() => api<CF[]>('/tenant/custom-fields'), []);
  const [form, setForm] = useState<{ id?: string; labelAr: string; labelEn: string; type: string; opts: string; inList: boolean; keep: Opt[] } | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const fail = (x: unknown) => setMsg({ ok: false, text: x instanceof ApiError ? x.message : t('حدث خطأ', 'Something went wrong') });
  const done = (text: string) => { setMsg({ ok: true, text }); setForm(null); res.reload(); };
  async function save(e: FormEvent) {
    e.preventDefault(); if (!form) return; setMsg(null);
    const options = form.type === 'enum' ? parseOpts(form.opts, form.keep) : [];
    try {
      if (form.id) await api(`/tenant/custom-fields/${form.id}`, { method: 'PATCH', body: { labelAr: form.labelAr, labelEn: form.labelEn || form.labelAr, inList: form.inList, ...(form.type === 'enum' ? { options } : {}) } });
      else await api('/tenant/custom-fields', { method: 'POST', body: { entity, labelAr: form.labelAr, labelEn: form.labelEn || form.labelAr, type: form.type, options, inList: form.inList } });
      done(t('تم حفظ الحقل. يظهر في النموذج والقائمة عند فتحهما من جديد.', 'Field saved. It shows in the form and list the next time they are opened.'));
    } catch (x) { fail(x); }
  }
  async function setHidden(f: CF, hidden: boolean) { setMsg(null); try { await api(`/tenant/custom-fields/${f.id}`, { method: 'PATCH', body: { hidden } }); done(hidden ? t('تم إخفاء الحقل؛ بياناته محفوظة.', 'Field hidden; its data is kept.') : t('الحقل ظاهر من جديد.', 'Field shown again.')); } catch (x) { fail(x); } }
  const mine = (res.data?.data ?? []).filter((f) => f.entity === entity);
  return (
    <section className="card stack" aria-labelledby="cf-sec" id="custom-fields">
      <h3 id="cf-sec" style={{ margin: 0 }}>{t('حقول إضافية', 'Extra fields')}</h3>
      <span className="hint">{t('أضف حقولك الخاصة لأي نوع سجل: تظهر في النموذج، ويمكن الفلترة والترتيب والتصدير بها واستخدامها في القواعد والتقارير.', 'Add your own fields to any record type: they show in its form and can be filtered, sorted, exported and used in rules and reports.')}</span>
      {msg && <div className={`alert ${msg.ok ? 'ok' : 'error'}`} role={msg.ok ? 'status' : 'alert'}>{msg.text}</div>}
      <div className="row" style={{ alignItems: 'end' }}><label className="field" style={{ flex: '1 1 220px', maxWidth: 360 }}>{t('نوع السجل', 'Record type')}
        <select value={entity} onChange={(e) => { setEntity(e.target.value); setForm(null); }}>{entities.map((e) => <option key={e.key} value={e.key}>{app.label(e)}</option>)}</select></label>
        {!form && <button type="button" className="btn primary" onClick={() => { setMsg(null); setForm({ labelAr: '', labelEn: '', type: 'string', opts: '', inList: false, keep: [] }); }}>{t('+ حقل جديد', '+ New field')}</button>}</div>
      {form && <form className="card stack" onSubmit={save} aria-label={t('بيانات الحقل', 'Field details')} style={{ borderStyle: 'dashed' }}><div className="grid g2">
        <label className="field">{t('الاسم بالعربي', 'Name in Arabic')}<input value={form.labelAr} onChange={(e) => setForm({ ...form, labelAr: e.target.value })} required maxLength={80} /></label>
        <label className="field">{t('الاسم بالإنجليزي', 'Name in English')}<input className="ltr" value={form.labelEn} onChange={(e) => setForm({ ...form, labelEn: e.target.value })} maxLength={80} placeholder={t('اختياري', 'Optional')} /></label>
        <label className="field">{t('النوع', 'Type')}<select value={form.type} disabled={!!form.id} onChange={(e) => setForm({ ...form, type: e.target.value })}>{TYPES.map(([k, ar, en]) => <option key={k} value={k}>{locale === 'ar' ? ar : en}</option>)}</select></label>
        <label className="row" style={{ alignSelf: 'end' }}><input type="checkbox" checked={form.inList} onChange={(e) => setForm({ ...form, inList: e.target.checked })} />{t('اعرضه كعمود في القائمة', 'Show it as a list column')}</label></div>
        {form.type === 'enum' && <label className="field">{t('الاختيارات (واحد في كل سطر: عربي | English)', 'Choices (one per line: Arabic | English)')}<textarea rows={4} value={form.opts} onChange={(e) => setForm({ ...form, opts: e.target.value })} required />
          {form.id && <span className="hint">{t('يمكن تغيير الأسماء أو إضافة اختيارات، ولا يمكن حذف اختيار قد يكون مستخدمًا.', 'You can rename or add choices; a choice that may be in use cannot be removed.')}</span>}</label>}
        <div className="row"><button className="btn primary">{t('حفظ الحقل', 'Save field')}</button><button type="button" className="btn" onClick={() => setForm(null)}>{t('إلغاء', 'Cancel')}</button></div></form>}
      {!res.data ? <div className="skeleton" style={{ height: 40 }} /> : !mine.length ? <p className="muted">{t('لا توجد حقول إضافية لهذا النوع.', 'No extra fields for this type.')}</p>
        : <div className="table-wrap"><table><thead><tr><th>{t('الحقل', 'Field')}</th><th>{t('النوع', 'Type')}</th><th>{t('في القائمة', 'In list')}</th><th /></tr></thead><tbody>{mine.map((f) => (
          <tr key={f.id} data-testid="custom-field" style={f.hidden ? { opacity: 0.6 } : undefined}><td>{locale === 'ar' ? f.labelAr : f.labelEn}{f.hidden ? ` (${t('مخفي', 'hidden')})` : ''}</td><td>{(TYPES.find((x) => x[0] === f.type) ?? [f.type, f.type, f.type])[locale === 'ar' ? 1 : 2]}</td><td>{f.inList ? '✓' : '—'}</td>
            <td><div className="row" style={{ gap: 6 }}><button type="button" className="btn sm" onClick={() => setForm({ id: f.id, labelAr: f.labelAr, labelEn: f.labelEn, type: f.type, opts: optsText(f.options), inList: f.inList, keep: f.options })}>{t('تعديل', 'Edit')}</button>
              <button type="button" className="btn sm" onClick={() => setHidden(f, !f.hidden)}>{f.hidden ? t('إظهار', 'Show') : t('إخفاء', 'Hide')}</button></div></td></tr>))}</tbody></table></div>}
    </section>
  );
}
