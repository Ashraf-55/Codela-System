'use client';
import { intlTag } from '@codela/shared/src/locales';
import { dateFmt, enumLabel, fieldLabel, fmtMoney, numFmt } from '@/lib/i18n';
import { ICONS } from '@codela/design';
import { Icon } from '@/components/site2/Icon';
import { useApp, type FieldMeta } from './AppShell';

const IMG = /^(https:\/\/\S+\.(png|jpe?g|webp|gif)(\?\S*)?|\/api\/v1\/public\/files\/[0-9a-f-]{36})$/i;

const MONEY_KEY = /price|total|amount|fee|cost|value|salary|rent|budget|balance|paid|tax|discount|deposit|commission|revenue|stock$/i;
export function Cell({ field, value, name }: { field?: FieldMeta; value: unknown; name?: string }) {
  const app = useApp(); const { locale } = app;
  if (value === null || value === undefined || value === '') return <span className="muted">—</span>;
  const type = field?.type;
  if (type === 'money' || (!type && typeof value === 'number' && name && MONEY_KEY.test(name) && !/qty|stock|count/i.test(name))) return <span className="mono">{fmtMoney(Number(value), app.currency, locale)}</span>;
  if (type === 'enum') { const v = String(value); const tone = /paid$|active|completed|delivered|confirmed|published|won|available|approved|done|ready|settled/.test(v) && !/unpaid|inactive/.test(v) ? 'ok' : /cancel|reject|lost|failed|suspend|overdue|expired|returned|no_show|unpaid/.test(v) ? 'bad' : /pending|draft|new|requested|partial|reserved|waiting/.test(v) ? 'warn' : 'info'; return <span className={`badge ${tone}`}>{enumLabel(v, locale, field)}</span>; }
  if (type === 'bool' || typeof value === 'boolean') return <span className={`badge ${value ? 'ok' : ''}`}>{value ? (locale === 'ar' ? 'نعم' : 'Yes') : (locale === 'ar' ? 'لا' : 'No')}</span>;
  if (type === 'ref') return <>{app.refTitle(field?.entity, value)}</>;
  if (type === 'url' && IMG.test(String(value))) return <a href={String(value)} target="_blank" rel="noopener noreferrer" className="thumb-link"><img src={String(value)} alt="" loading="lazy" className="thumb" /></a>; // a picture shows as a picture
  if (type === 'url') return <a href={String(value)} target="_blank" rel="noopener noreferrer">{String(value).replace(/^https:\/\//, '').slice(0, 28)}</a>;
  if (name === 'icon' && typeof value === 'string' && ICONS[value]) return <span className="row" style={{ gap: 6 }}><Icon name={value} size={20} />{locale === 'ar' ? ICONS[value].ar : ICONS[value].en}</span>;
  if (type === 'datetime' || (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T/.test(value))) return <span className="mono">{new Date(String(value)).toLocaleString(intlTag(locale, 'date'), { dateStyle: 'medium', timeStyle: 'short' })}</span>;
  if (type === 'date' && /^\d{4}-\d{2}-\d{2}$/.test(String(value))) return <span className="mono">{dateFmt(`${value}T12:00:00`, locale)}</span>;
  if (type === 'int' && typeof value === 'number') return <span className="mono">{numFmt(value, locale)}</span>;
  if (type === 'phone' || type === 'email' || type === 'time') return <span className="mono">{String(value)}</span>;
  if (Array.isArray(value)) return <LinesView rows={value as Record<string, unknown>[]} meta={field?.fields} />;
  if (typeof value === 'object') return <span className="mono small">{JSON.stringify(value)}</span>;
  if (!type && typeof value === 'number') return <span className="mono">{numFmt(value, locale)}</span>; // computed line values (qty) read in the user's digits
  if (!type && (name === 'type' || name === 'kind') && typeof value === 'string') return <>{enumLabel(value, locale)}</>; // computed line kind: product / service / part
  return <>{String(value)}</>;
}
export function LinesView({ rows, meta }: { rows: Record<string, unknown>[]; meta?: Record<string, FieldMeta> }) {
  const app = useApp(); if (!rows.length) return <span className="muted">—</span>;
  const keys = meta && Object.keys(meta).length ? Object.keys(meta) : [...new Set(rows.flatMap((r) => Object.keys(r)))].filter((k) => !/Id$/.test(k));
  return (
    <div className="table-wrap"><table><thead><tr>{keys.map((k) => <th key={k}>{fieldLabel(k, app.locale, meta?.[k])}</th>)}</tr></thead>
      <tbody>{rows.map((r, i) => <tr key={i}>{keys.map((k) => <td key={k}><Cell field={meta?.[k]} name={k} value={r[k]} /></td>)}</tr>)}</tbody></table></div>
  );
}
