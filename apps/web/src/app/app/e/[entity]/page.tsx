'use client';
import { Icon } from '@/components/site2/Icon';
import { intlTag } from '@codela/shared/src/locales';
import Link from 'next/link';
import { useParams, useRouter, useSearchParams } from 'next/navigation';
import { useEffect, useState } from 'react';
import { api } from '@/lib/api';
import { enumLabel, fieldLabel } from '@/lib/i18n';
import { Cell } from '@/components/app/Cells';
import { ErrorBox, Loading, useApp, useAsync, type Rec } from '@/components/app/AppShell';
import { useI18n } from '@/components/Providers';
import { newRecordHref } from '@/lib/new-record';

const PAGE = 20;
export default function EntityList() {
  const { entity } = useParams<{ entity: string }>(); const sp = useSearchParams(); const router = useRouter(); const app = useApp(); const { t, locale } = useI18n(); const def = app.entity(entity);
  const [q, setQ] = useState(sp.get('q') ?? ''); const [dq, setDq] = useState(q); const [page, setPage] = useState(1); const [cursors, setCursors] = useState<string[]>([]); /* cursors[i] opens page i+2: Next follows the server's cursor, never a deep OFFSET */ const [sort, setSort] = useState<{ f: string; d: 'asc' | 'desc' } | null>(null);
  const [filters, setFilters] = useState<Record<string, string>>(() => Object.fromEntries((def?.filterable ?? []).filter((k) => sp.get(k)).map((k) => [k, sp.get(k)!])));
  useEffect(() => { setPage(1); setCursors([]); }, [sort, filters, entity]); // a new sort or filter starts again from page 1
  useEffect(() => { const h = setTimeout(() => { setDq(q); setPage(1); setCursors([]); }, 300); return () => clearTimeout(h); }, [q]);
  useEffect(() => { app.ensureRefs(Object.values(def?.fields ?? {}).map((f) => f.entity)); }, [def, app]);
  const qs = new URLSearchParams({ page: String(page), pageSize: String(PAGE) }); if (page > 1 && cursors[page - 2]) qs.set('cursor', cursors[page - 2]); if (dq) qs.set('q', dq); if (sort) { qs.set('sort', sort.f); qs.set('dir', sort.d); } for (const [k, v] of Object.entries(filters)) if (v) qs.set(k, v);
  const res = useAsync(() => api<Rec[]>(`/tenant/p/${entity}?${qs}`), [entity, qs.toString()]);
  if (!def) return <div className="alert error">404</div>;
  const shown = Object.entries(def.fields).filter(([k, f]) => f.type !== 'lines' && f.type !== 'text' && !f.hidden && k !== def.titleField && !/Search$/.test(k))
    // a link already named in every row's title (a line "Qena hub ← Cairo hub") is not repeated as its own column
    .filter(([k, f]) => { const rows = res.data?.data ?? []; return f.type !== 'ref' || !rows.length || !rows.every((r) => !!r.data[k] && app.recTitle(def, r).includes(app.refTitle(f.entity, r.data[k]))); });
  const state = shown.find(([k, f]) => (k === 'status' || k === 'stage') && f.type === 'enum'); // the state always has a column: it is what people scan a list for
  const base = shown.filter(([, f]) => !f.custom); const pinned = shown.filter(([, f]) => f.custom && f.inList).slice(0, 2); // a business's own fields it chose to see in the list
  const cols = [...(state && !base.slice(0, 5).includes(state) ? [...base.slice(0, 4), state] : base.slice(0, 5)), ...pinned];
  const sortable = (k: string) => def.fields[k] && def.fields[k].type !== 'lines';
  const meta = res.data?.meta as { total?: number; capped?: boolean; hasMore?: boolean; nextCursor?: string | null } | undefined; const total = meta?.total ?? 0; const capped = !!meta?.capped; const hasNext = !!meta?.hasMore;
  const goNext = () => { if (meta?.nextCursor) setCursors((c) => { const n = c.slice(0, page - 1); n[page - 1] = meta.nextCursor!; return n; }); setPage(page + 1); };
  return (
    <>
      <div className="row between"><h1 style={{ fontSize: '1.6rem', margin: 0 }}>{app.label(def)}</h1><div className="row">{def.canExport && (['xlsx', 'csv'] as const).map((fmt) => <a key={fmt} className="btn" href={`/api/v1/tenant/p/${entity}/export.${fmt}?${new URLSearchParams([...(dq ? [['q', dq]] : []), ...Object.entries(filters).filter(([, v]) => v), ['lang', locale]]).toString()}`} download>{fmt === 'xlsx' ? (locale === 'ar' ? 'تصدير Excel' : 'Export Excel') : 'CSV'}</a>)}{entity === 'noteTemplate' && app.me.tenant.productSlug === 'medical' && def.canCreate && <ReadyTemplates onDone={res.reload} />}{def.canCreate && <Link className="btn primary" href={newRecordHref(entity)}>{t('create')}</Link>}</div></div>
      <div className="row" style={{ flexWrap: 'wrap' }}>
        <input type="search" className="grow" style={{ maxWidth: 360, minWidth: 'min(100%, 220px)' }} value={q} onChange={(e) => setQ(e.target.value)} placeholder={t('searchPlaceholder')} aria-label={t('search')} />
        {def.filterable.filter((k) => ['enum', 'bool', 'ref'].includes(def.fields[k]?.type) && !def.fields[k]?.hidden).map((k) => { const f = def.fields[k]; return (
          <select key={k} aria-label={fieldLabel(k, locale, f)} value={filters[k] ?? ''} onChange={(e) => { setFilters((p) => ({ ...p, [k]: e.target.value })); setPage(1); }} style={{ width: 'auto' }}>
            <option value="">{fieldLabel(k, locale, f)}: {t('all')}</option>
            {f.type === 'enum' && f.values!.map((o) => <option key={o} value={o}>{enumLabel(o, locale, f)}</option>)}{f.type === 'bool' && <><option value="true">{t('yes')}</option><option value="false">{t('no')}</option></>}
            {f.type === 'ref' && app.refOptions(f.entity!).map((o) => <option key={o.id} value={o.id}>{o.title}</option>)}</select>); })}
      </div>
      {res.error ? <ErrorBox error={res.error} retry={res.reload} /> : res.loading && !res.data ? <Loading /> : !res.data?.data.length ? <div className="card" style={{ textAlign: 'center' }}><p className="muted">{t('empty')}</p>{def.canCreate && <Link className="btn primary" href={newRecordHref(entity)}>{t('create')}</Link>}</div> : (
        <div className="table-wrap"><table><thead><tr>
          {def.autoCode && <th className={`sortable`} onClick={() => setSort({ f: 'code', d: sort?.f === 'code' && sort.d === 'asc' ? 'desc' : 'asc' })}>{t('code')}</th>}
          {def.titleField !== '$code' && <th className="sortable" onClick={() => setSort({ f: def.titleField, d: sort?.f === def.titleField && sort.d === 'asc' ? 'desc' : 'asc' })}>{fieldLabel(def.titleField, locale, def.fields[def.titleField])}</th>}
          {cols.map(([k, f]) => <th key={k} className={sortable(k) ? 'sortable' : ''} aria-sort={sort?.f === k ? (sort.d === 'asc' ? 'ascending' : 'descending') : undefined} onClick={() => sortable(k) && setSort({ f: k, d: sort?.f === k && sort.d === 'asc' ? 'desc' : 'asc' })}>{fieldLabel(k, locale, f)}</th>)}
        </tr></thead><tbody>{res.data.data.map((r) => (
          <tr key={r.id} tabIndex={0} style={{ cursor: 'pointer' }} onClick={() => router.push(`/app/e/${entity}/${r.id}`)} onKeyDown={(e) => e.key === 'Enter' && router.push(`/app/e/${entity}/${r.id}`)}>
            {def.autoCode && <td className="mono">{r.code}</td>}{def.titleField !== '$code' && <td><b>{String(r.data[def.titleField] ?? '—')}</b></td>}
            {cols.map(([k, f]) => <td key={k}><Cell field={f} value={r.data[k]} name={k} /></td>)}</tr>))}</tbody></table></div>
      )}
      <div className="row between"><span className="muted small">{capped ? `${total.toLocaleString(intlTag(locale))}+` : total} {t('results')}</span>
        <div className="row"><button className="btn sm" disabled={page <= 1} onClick={() => setPage(page - 1)}>{t('previous')}</button><span className="small">{page}{capped ? '' : ` ${t('of')} ${Math.max(1, Math.ceil(total / PAGE))}`}</span><button className="btn sm" disabled={!hasNext} onClick={goNext}>{t('next')}</button></div></div>
    </>
  );
}

/** Clinic: add the ready note templates (general, internal medicine, paediatrics, physiotherapy, dental) in one press; ones that already exist are skipped. */
function ReadyTemplates({ onDone }: { onDone: () => void }) {
  const app = useApp(); const ar = app.locale === 'ar'; const [note, setNote] = useState('');
  async function add() { setNote(''); try { const r = await api<{ created: number }>('/tenant/medical/note-templates/defaults', { method: 'POST', body: {} }); setNote(r.data.created ? (ar ? `أُضيفت القوالب الجاهزة (${r.data.created})` : `${r.data.created} added`) : (ar ? 'القوالب موجودة بالفعل' : 'Already there')); onDone(); } catch (e) { setNote((e as Error).message); } }
  return <><button className="btn" onClick={add}><Icon name="sparkles" size={16} /> {ar ? 'القوالب الجاهزة' : 'Ready templates'}</button>{note && <span className="small muted" role="status">{note}</span>}</>;
}
