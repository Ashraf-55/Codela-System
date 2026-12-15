'use client';
import { useEffect, useState } from 'react';
import { api } from '@/lib/api';
import { enumLabel, type Locale } from '@/lib/i18n';

type Loc = { id: string; data: Record<string, any> };
type GovField = { valueLabels?: Record<string, [string, string]> } | undefined;

/** Estate: pick an area in three short steps — governorate, then city, then area — instead of one long list. Only governorates and cities that have areas are offered; picking a governorate with one city fills the city in. */
export function LocationCascade({ locs, value, onChange, locale, govField, required, idPrefix = 'loc' }: { locs: Loc[]; value: string; onChange: (id: string) => void; locale: Locale; govField?: GovField; required?: boolean; idPrefix?: string }) {
  const t = (ar: string, en: string) => (locale === 'ar' ? ar : en);
  const govOf = (x: Loc) => String(x.data.governorate || '-'); const cityOf = (x: Loc) => String(x.data.city || '-'); // '-' = not filled in (older areas)
  const cur = locs.find((x) => x.id === value);
  const [gov, setGov] = useState<string>(cur ? govOf(cur) : '');
  const [city, setCity] = useState<string>(cur ? cityOf(cur) : '');
  const g = cur ? govOf(cur) : gov; const c = cur ? cityOf(cur) : city;
  const govs = [...new Set(locs.map(govOf))].sort((a, b) => (a === '-' ? 1 : b === '-' ? -1 : enumLabel(a, locale, govField as never).localeCompare(enumLabel(b, locale, govField as never), locale)));
  const inGov = locs.filter((x) => govOf(x) === g);
  const cities = [...new Set(inGov.map(cityOf))].sort((a, b) => a.localeCompare(b, locale));
  const areas = inGov.filter((x) => cityOf(x) === c).sort((a, b) => String(a.data.name).localeCompare(String(b.data.name), locale));
  const pickGov = (v: string) => { const cs = [...new Set(locs.filter((x) => govOf(x) === v).map(cityOf))]; setGov(v); setCity(cs.length === 1 ? cs[0] : ''); onChange(''); };
  const pickCity = (v: string) => { setGov(g); setCity(v); const as = inGov.filter((x) => cityOf(x) === v); onChange(as.length === 1 ? as[0].id : ''); };
  const govName = (v: string) => (v !== '-' ? enumLabel(v, locale, govField as never) : t('غير محددة', 'Not set')); const cityName = (v: string) => (v !== '-' ? v : t('غير محددة', 'Not set'));
  return (
    <div className="grid g3" role="group" aria-label={t('الموقع', 'Location')} data-testid={`${idPrefix}-cascade`}>
      <label className="stack small">{t('المحافظة', 'Governorate')}<select value={g} onChange={(e) => pickGov(e.target.value)} data-testid={`${idPrefix}-gov`}><option value="">{t('اختر…', 'Select…')}</option>{govs.map((v) => <option key={v} value={v}>{govName(v)}</option>)}</select></label>
      <label className="stack small">{t('المدينة', 'City')}<select value={c} onChange={(e) => pickCity(e.target.value)} disabled={!g} data-testid={`${idPrefix}-city`}><option value="">{cities.length ? t('اختر…', 'Select…') : '—'}</option>{cities.map((v) => <option key={v} value={v}>{cityName(v)}</option>)}</select></label>
      <label className="stack small">{t('المنطقة', 'Area')}<select value={value} onChange={(e) => onChange(e.target.value)} required={required} disabled={!areas.length} data-testid={`${idPrefix}-area`}><option value="">{areas.length ? t('اختر…', 'Select…') : '—'}</option>{areas.map((x) => <option key={x.id} value={x.id}>{String(x.data.name)}</option>)}</select></label>
    </div>
  );
}

/** The same picker inside the generic record form: it loads the agency's areas once (at most 100) and falls back to nothing while they load. */
export function LocationRefField(p: { value: string; onChange: (id: string) => void; locale: Locale; govField?: GovField; idPrefix?: string }) {
  const [locs, setLocs] = useState<Loc[] | null>(null);
  useEffect(() => { let live = true; api<Loc[]>('/tenant/p/location?pageSize=100&sort=name&dir=asc').then((r) => { if (live) setLocs(r.data); }).catch(() => { if (live) setLocs([]); }); return () => { live = false; }; }, []);
  if (!locs) return <span className="muted small">…</span>;
  return <LocationCascade locs={locs} {...p} />;
}
