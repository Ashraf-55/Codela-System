'use client';
import { useState } from 'react';
import { templatesFor, type TemplateDef, type TemplateDesign } from '@codela/shared';
import { api, type ApiError } from '@/lib/api';

/** A small drawing of what the template does (hero style, card style, buttons), in the business's own colours. No screenshots to maintain, nothing to download. */
export function TemplateThumb({ d, primary, accent }: { d: TemplateDesign; primary: string; accent: string }) {
  const r = d.buttons === 'pill' ? 5 : d.buttons === 'square' ? 1 : 3; const cw = d.columns === 4 ? 24 : 32; const n = d.columns;
  const cardProps = d.cards === 'outline' ? { fill: '#fff', stroke: primary, strokeWidth: 1, strokeOpacity: 0.5 } : d.cards === 'flat' ? { fill: primary, fillOpacity: 0.1 } : d.cards === 'glass' ? { fill: primary, fillOpacity: 0.07, stroke: primary, strokeOpacity: 0.3, strokeWidth: 0.8 } : { fill: '#fff', stroke: '#000', strokeOpacity: 0.12, strokeWidth: 1 };
  return (
    <svg viewBox="0 0 160 110" width="100%" role="img" aria-hidden="true" style={{ background: d.surface === 'dark' ? '#1f2937' : '#f7f8fa', borderRadius: 10, display: 'block' }}>
      <rect x="0" y="0" width="160" height="10" fill={d.header === 'transparent' ? 'none' : '#fff'} /><rect x={d.header === 'centered' ? 66 : 8} y="3" width="22" height="4" rx="2" fill={d.header === 'transparent' ? '#fff' : primary} />
      {d.hero === 'cover' && <><rect x="0" y="10" width="160" height="46" fill={primary} /><circle cx="130" cy="28" r="22" fill="#fff" opacity=".12" /><rect x="10" y="26" width="60" height="6" rx="2" fill="#fff" /><rect x="10" y="36" width="40" height="3" rx="1.5" fill="#fff" opacity=".7" /><rect x="10" y="44" width="22" height="7" rx={r} fill={accent} /></>}
      {d.hero === 'split' && <><rect x="0" y="10" width="160" height="46" fill={primary} fillOpacity=".08" /><rect x="88" y="10" width="72" height="46" fill={primary} /><rect x="10" y="22" width="56" height="6" rx="2" fill={primary} /><rect x="10" y="32" width="44" height="3" rx="1.5" fill="#888" /><rect x="10" y="44" width="22" height="7" rx={r} fill={accent} /></>}
      {d.hero === 'centered' && <><rect x="0" y="10" width="160" height="46" fill={d.surface === 'dark' ? primary : primary} opacity={d.surface === 'dark' ? 1 : 0.9} /><rect x="42" y="22" width="76" height="6" rx="2" fill="#fff" /><rect x="56" y="32" width="48" height="3" rx="1.5" fill="#fff" opacity=".7" /><rect x="68" y="42" width="24" height="7" rx={r} fill={accent} /></>}
      {Array.from({ length: n }).map((_, i) => { const gap = (144 - n * cw) / (n - 1 || 1); return <g key={i}><rect x={8 + i * (cw + gap)} y="64" width={cw} height="38" rx={d.cards === 'flat' ? 2 : 5} {...cardProps} /><circle cx={8 + i * (cw + gap) + 8} cy="74" r="4" fill={primary} opacity=".8" /><rect x={8 + i * (cw + gap) + 4} y="84" width={cw - 8} height="3" rx="1.5" fill="#999" /><rect x={8 + i * (cw + gap) + 4} y="91" width={cw - 16} height="3" rx="1.5" fill="#bbb" /></g>; })}
    </svg>
  );
}

/** Template gallery (plan 6.1): see it ("Try", no publishing), then adopt it ("Apply", changes only the template, never your content). */
export function TemplateGallery({ product, current, locale, primary, accent, canUsePremium, onApply, slug }: { product: string; current: string; locale: 'ar' | 'en'; primary: string; accent: string; canUsePremium: boolean; onApply: (t: TemplateDef) => void; slug: string }) {
  const ar = locale === 'ar'; const [busy, setBusy] = useState<string | null>(null); const [err, setErr] = useState('');
  async function tryIt(t: TemplateDef) {
    setBusy(t.key); setErr('');
    try { const r = await api<{ token: string }>('/tenant/site/preview', { method: 'POST', body: { templateKey: t.key, designVersion: t.legacy ? 1 : 2 } }); window.open(`/sites/${slug}?preview=${encodeURIComponent(r.data.token)}`, '_blank', 'noopener'); }
    catch (e) { setErr((e as ApiError).message); } finally { setBusy(null); }
  }
  return (
    <div className="stack">
      {err && <div className="alert error" role="alert">{err}</div>}
      <div className="tpl-grid">{templatesFor(product).map((t) => {
        const locked = t.premium && !canUsePremium; const isCurrent = t.key === current;
        return (
          <article key={t.key} className={`tpl-card${isCurrent ? ' current' : ''}`} data-testid={`tpl-${t.key}`}>
            <TemplateThumb d={t.design} primary={t.palette?.primary ?? primary} accent={t.palette?.accent ?? accent} />
            <div className="row between"><b>{ar ? t.ar : t.en}</b>{isCurrent && <span className="badge ok">{ar ? 'الحالي' : 'Current'}</span>}{t.premium && <span className="badge premium">★ {ar ? 'مميّز' : 'Premium'}</span>}</div>
            <p className="small muted" style={{ margin: 0 }}>{ar ? t.descAr : t.descEn}</p>
            <div className="row"><button type="button" className="btn sm" disabled={busy === t.key} onClick={() => tryIt(t)}>{ar ? 'جرّب' : 'Try'}</button>
              <button type="button" className="btn sm primary" disabled={isCurrent || locked} title={locked ? (ar ? 'يحتاج إضافة القوالب المميزة' : 'Needs the premium templates add-on') : undefined} onClick={() => onApply(t)}>{ar ? 'اعتمد' : 'Apply'}</button></div>
          </article>);
      })}</div>
    </div>
  );
}
