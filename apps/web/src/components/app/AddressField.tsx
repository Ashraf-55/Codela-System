'use client';
import { useEffect, useId, useRef, useState } from 'react';
import { api } from '@/lib/api';
import { useI18n } from '../Providers';

interface Gov { ar: string; en: string }
interface Saved { id: string; text: string }
const compose = (p: Record<'governorate' | 'city' | 'area' | 'street' | 'landmark', string>, near: string) => [p.street, p.landmark && `${near} ${p.landmark}`, p.area, p.city, p.governorate].map((x) => x.trim()).filter(Boolean).join('، ');

/** One address, entered once: governorate -> city -> area (suggestions from what this business already used), street, landmark.
 *  The line is written into the entity's own `address` field; the parts are also saved once as a reusable address. */
export function AddressField({ value, onChange, error }: { value: string; onChange: (text: string) => void; error?: string[] }) {
  const { locale } = useI18n(); const ar = locale === 'ar'; const uid = useId(); const box = useRef<HTMLDivElement>(null);
  const [parts, setParts] = useState({ governorate: '', city: '', area: '', street: value ?? '', landmark: '' }); // an existing free-text address lands in "street" so nothing is lost
  const [govs, setGovs] = useState<Gov[]>([]); const [opts, setOpts] = useState<{ cities: string[]; areas: string[] }>({ cities: [], areas: [] }); const [saved, setSaved] = useState<Saved[]>([]);
  useEffect(() => { api<Gov[]>('/tenant/geo/governorates').then((r) => setGovs(r.data)).catch(() => {}); api<Saved[]>('/tenant/addresses').then((r) => setSaved(r.data)).catch(() => {}); }, []);
  useEffect(() => { api<{ cities: string[]; areas: string[] }>(`/tenant/addresses/options?governorate=${encodeURIComponent(parts.governorate)}&city=${encodeURIComponent(parts.city)}`).then((r) => setOpts(r.data)).catch(() => {}); }, [parts.governorate, parts.city]);
  const near = ar ? 'بالقرب من' : 'Near';
  const upd = (k: keyof typeof parts, v: string) => { const next = { ...parts, [k]: v }; setParts(next); onChange(compose(next, near)); };
  function leave() { // focus left the whole group: remember it as a reusable address (the server stores identical ones once)
    setTimeout(() => { if (box.current?.contains(document.activeElement)) return; const hasParts = parts.governorate || parts.city || parts.area; if (!hasParts) return;
      api('/tenant/addresses', { method: 'POST', body: { governorate: parts.governorate || undefined, city: parts.city || undefined, area: parts.area || undefined, street: parts.street || undefined, landmark: parts.landmark || undefined } }).catch(() => {}); }, 0);
  }
  const L = (a: string, e: string) => (ar ? a : e);
  return (
    <div ref={box} className="stack card flat" style={{ gridColumn: '1 / -1', gap: 10 }} onBlur={leave} role="group" aria-label={L('العنوان', 'Address')}>
      {saved.length > 0 && <label className="field">{L('استخدم عنوانًا محفوظًا', 'Use a saved address')}
        <select defaultValue="" onChange={(e) => { const s = saved.find((x) => x.id === e.target.value); if (s) { setParts({ governorate: '', city: '', area: '', street: s.text, landmark: '' }); onChange(s.text); } }}>
          <option value="">{L('— اختر —', '— choose —')}</option>{saved.map((s) => <option key={s.id} value={s.id}>{s.text}</option>)}</select></label>}
      <div className="grid g3">
        <label className="field">{L('المحافظة', 'Governorate')}<select value={parts.governorate} onChange={(e) => upd('governorate', e.target.value)}><option value="">{L('اختر', 'Select')}</option>{govs.map((g) => <option key={g.ar} value={g.ar}>{ar ? g.ar : g.en}</option>)}</select></label>
        <label className="field">{L('المدينة', 'City')}<input list={`${uid}-c`} value={parts.city} onChange={(e) => upd('city', e.target.value)} /><datalist id={`${uid}-c`}>{opts.cities.map((c) => <option key={c} value={c} />)}</datalist></label>
        <label className="field">{L('المنطقة', 'Area')}<input list={`${uid}-a`} value={parts.area} onChange={(e) => upd('area', e.target.value)} /><datalist id={`${uid}-a`}>{opts.areas.map((c) => <option key={c} value={c} />)}</datalist></label>
      </div>
      <div className="grid g2">
        <label className="field">{L('الشارع / التفاصيل', 'Street / details')}<input value={parts.street} onChange={(e) => upd('street', e.target.value)} /></label>
        <label className="field">{L('علامة مميزة', 'Landmark')}<input value={parts.landmark} onChange={(e) => upd('landmark', e.target.value)} /></label>
      </div>
      {error?.length ? <div className="field"><span className="err" role="alert">{error.join(', ')}</span></div> : null /* styled like the other fields' errors */}
    </div>
  );
}
