'use client';
/** The module × action grid of permissions (plus the core ones), shared by custom roles and API keys so both pick permissions the same way. */
export interface PermissionCatalog { modules: { module: string; labelEn: string; labelAr: string; actions: string[] }[]; core: string[] }
const ACTION_AR: Record<string, string> = { read: 'عرض', create: 'إضافة', update: 'تعديل', delete: 'حذف', approve: 'اعتماد', export: 'تصدير' };
const CORE_AR: Record<string, string> = { 'reports.read': 'التقارير', 'search.use': 'البحث', 'audit.read': 'سجل العمليات', 'employees.read': 'عرض الموظفين', 'developers.manage': 'المطورين (مفاتيح API وWebhooks)' };
const ACTIONS = ['read', 'create', 'update', 'delete', 'approve', 'export'];

export function PermissionMatrix({ catalog, perms, toggle, locale }: { catalog: PermissionCatalog; perms: Set<string>; toggle: (p: string) => void; locale: 'ar' | 'en' }) {
  const t = (ar: string, en: string) => (locale === 'ar' ? ar : en);
  return (
    <>
      <div className="table-wrap"><table><thead><tr><th scope="col">{t('القسم', 'Module')}</th>{ACTIONS.map((a) => <th key={a} scope="col">{locale === 'ar' ? ACTION_AR[a] : a}</th>)}</tr></thead>
        <tbody>{catalog.modules.map((m) => <tr key={m.module}><th scope="row">{locale === 'ar' ? m.labelAr : m.labelEn}</th>{ACTIONS.map((a) => <td key={a}>{m.actions.includes(a) ? <input type="checkbox" aria-label={`${m.module} ${a}`} checked={perms.has(`${m.module}.${a}`)} onChange={() => toggle(`${m.module}.${a}`)} /> : <span aria-hidden="true" className="muted">—</span>}</td>)}</tr>)}</tbody></table></div>
      <div className="row" style={{ flexWrap: 'wrap' }}>{catalog.core.map((p) => <label key={p} className="row"><input type="checkbox" checked={perms.has(p)} onChange={() => toggle(p)} />{locale === 'ar' ? CORE_AR[p] ?? p : p}</label>)}</div>
    </>
  );
}
