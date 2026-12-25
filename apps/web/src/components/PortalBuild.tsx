'use client';
import { Icon } from '@/components/site2/Icon';
import { intlTag } from '@codela/shared/src/locales';
import { enumLabel, fmtMoney, type Locale } from '@/lib/i18n';

type Row = Record<string, any>;
const safeImg = (u?: string) => (u && (/^https:\/\//.test(u) || /^\/api\/v1\/public\/files\/[0-9a-f-]{36}$/.test(u)) ? u : undefined);

/** Build client portal (plan 14.2): each project's progress, its submitted progress claims, and the site photos the company shared. Invoices and payments are in the payments card below. */
export function PortalBuild({ items, locale, currency }: { items: Record<string, Row[]>; locale: Locale; currency: string }) {
  const t = (ar: string, en: string) => (locale === 'ar' ? ar : en); const money = (n: unknown) => fmtMoney(Number(n ?? 0), currency, locale);
  const date = (d?: string) => (d ? new Date(`${d.slice(0, 10)}T12:00:00`).toLocaleDateString(intlTag(locale, 'date'), { dateStyle: 'medium' }) : '—');
  const projects = items.project ?? [], claims = items.progressClaim ?? [], reports = items.siteReport ?? [];
  const nameOf = (id: string) => projects.find((p) => p.id === id)?.name ?? '';
  if (!projects.length) return <section className="card stack"><h3>{t('مشروعاتي', 'My projects')}</h3><p className="muted">{t('لا توجد مشروعات مرتبطة بحسابك بعد.', 'No projects are linked to your account yet.')}</p></section>;
  return (
    <>
      <section className="card stack" aria-labelledby="b-projects"><h3 id="b-projects"><Icon name="hammer" size={16} /> {t('مشروعاتي', 'My projects')}</h3>
        <div className="grid g2">{projects.map((p) => { const pct = Math.max(0, Math.min(100, Number(p.progressPct ?? 0))); return (
          <article key={p.id} className="card flat stack">
            <div className="row between"><b>{p.name}</b><span className={`badge ${p.status === 'completed' ? 'ok' : p.status === 'on_hold' ? 'warn' : 'info'}`}>{enumLabel(String(p.status), locale)}</span></div>
            {p.location && <span className="muted small"><Icon name="pin" size={16} /> {p.location}</span>}
            <div className="stack" style={{ gap: 4 }}><div className="row between small"><span>{t('نسبة الإنجاز', 'Progress')}</span><b>{pct}%</b></div>
              <div className="bar" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100} aria-label={t('نسبة الإنجاز', 'Progress')}><i style={{ width: `${pct}%` }} /></div></div>
            <div className="row small muted" style={{ flexWrap: 'wrap', gap: 12 }}><span>{t('البدء', 'Start')}: {date(p.startDate)}</span><span>{t('التسليم المتوقع', 'Expected handover')}: {date(p.endDate)}</span>{p.handoverDate && <span className="badge ok">{t('تم التسليم', 'Handed over')} {date(p.handoverDate)}</span>}</div>
            {Number(p.contractValue) > 0 && <span className="small">{t('قيمة العقد', 'Contract value')}: <b className="mono">{money(p.contractValue)}</b></span>}
          </article>); })}</div>
      </section>
      <section className="card stack" aria-labelledby="b-claims"><h3 id="b-claims"><Icon name="receipt" size={16} /> {t('المستخلصات', 'Progress claims')}</h3>
        {!claims.length ? <p className="muted">{t('لا توجد مستخلصات بعد.', 'No progress claims yet.')}</p> : <div className="table-wrap"><table><thead><tr><th scope="col">{t('رقم', 'No.')}</th><th scope="col">{t('المشروع', 'Project')}</th><th scope="col">{t('حتى تاريخ', 'Up to')}</th><th scope="col">{t('قيمة الأعمال التراكمية', 'Work to date')}</th><th scope="col">{t('المستحق', 'Due')}</th><th scope="col">{t('الحالة', 'Status')}</th></tr></thead>
          <tbody>{claims.map((c) => <tr key={c.id}><td className="mono">{c.no}</td><td>{nameOf(String(c.projectId))}</td><td>{date(c.periodTo)}</td><td className="mono">{money(c.cumulativeValue)}</td><td className="mono"><b>{money(c.netAmount)}</b></td>
            <td><span className={`badge ${c.status === 'paid' ? 'ok' : c.status === 'approved' ? 'warn' : 'info'}`}>{c.status === 'approved' ? t('معتمد، بانتظار الدفع', 'Approved, awaiting payment') : enumLabel(String(c.status), locale)}</span></td></tr>)}</tbody></table></div>}
      </section>
      <section className="card stack" aria-labelledby="b-site"><h3 id="b-site"><Icon name="camera" size={16} /> {t('من الموقع', 'From the site')}</h3>
        {!reports.length ? <p className="muted">{t('ستظهر هنا تقارير الموقع وصوره.', 'Site reports and photos will appear here.')}</p> : reports.map((r) => (
          <article key={r.id} className="stack" style={{ borderTop: '1px solid var(--border)', paddingTop: 10 }}>
            <div className="row between small"><b>{date(r.date)}</b><span className="muted">{nameOf(String(r.projectId))}{r.progressPct != null ? ` · ${r.progressPct}%` : ''}</span></div>
            <p style={{ margin: 0 }}>{r.notes}</p>
            {Array.isArray(r.photos) && r.photos.length > 0 && <div className="grid" style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(min(220px, 100%), 280px))' }}>{(r.photos as { url: string; caption?: string }[]).map((ph, i) => safeImg(ph.url) && <a key={i} href={safeImg(ph.url)} target="_blank" rel="noopener noreferrer"><figure style={{ margin: 0 }}><img src={safeImg(ph.url)} alt={ph.caption ?? ''} loading="lazy" style={{ width: '100%', aspectRatio: '4 / 3', objectFit: 'cover', borderRadius: 10 }} />{ph.caption && <figcaption className="small muted">{ph.caption}</figcaption>}</figure></a>)}</div>}
          </article>))}
      </section>
    </>
  );
}
