'use client';
import { Icon } from '@/components/site2/Icon';
import { intlTag } from '@codela/shared/src/locales';
import 'leaflet/dist/leaflet.css';
import { useEffect, useMemo, useRef, useState } from 'react';
import { ApiError, api } from '@/lib/api';
import { ErrorBox, Loading, useApp, useAsync } from '@/components/app/AppShell';

interface Stop { shipmentId: string; code: string | null; lat: number; lng: number; eta: string; km: number; recipientName: string; window: string | null }
interface Route { driverId: string; driverName: string; vehicleId: string; plate: string; km: number; backKm: number; minutes: number; cost: number; loadPct: number; end: string; stops: Stop[] }
interface Plan { branch: { id: string; name: string; lat: number; lng: number }; start: string; km: number; naiveKm: number; ms: number; vehicles: number; routes: Route[]; unplanned: { id: string; code: string | null; why: string }[] }
interface Day { date: string; weekday: number; expected: number; low: number; high: number }
interface BranchRow { id: string; name: string; kind: string; waiting: number; drivers: number }
interface Forecast { trendPct: number; days: Day[]; history: { date: string; count: number }[]; total: number }

// categorical slots in fixed order (validated palette); a ninth route folds into the neutral "other" colour, never a generated hue
const SLOTS = ['#257de0', '#f47230', '#00b894', '#f2a600', '#ee7fac', '#008a17', '#6a4ce2', '#ec4647'];
const colorOf = (i: number) => SLOTS[i] ?? '#8a8f98';
const WHY: Record<string, [string, string]> = { 'no location': ['لا يوجد موقع على الخريطة للعنوان أو لمنطقته', 'No map location for the address or its area'], 'too heavy': ['أثقل من سعة كل المركبات', 'Heavier than every vehicle can carry'],
  window: ['لا يمكن الوصول داخل موعد التسليم المحدد', 'Cannot arrive inside its delivery window'], shift: ['أبعد من أن يُسلَّم ويعود المندوب قبل نهاية ورديته', 'Too far to deliver and return before the shift ends'], full: ['المركبات المتاحة ممتلئة أو ستتجاوز نهاية الوردية', 'The free vehicles are full or would pass the shift end'], 'no vehicle': ['لا يوجد مندوب بمركبة متاحة في هذا الفرع', 'No driver with a free vehicle at this branch'] };

/** Route planning (fleet): today's delivery routes for one branch on a map, approved route by route, and the expected demand of the coming week. */
export default function RoutesPage() {
  const app = useApp(); const ar = app.locale === 'ar'; const t = (a: string, e: string) => (ar ? a : e);
  const branches = useAsync(() => api<BranchRow[]>('/tenant/fleet/or/branches').then((r) => r.data), []);
  const [branchId, setBranchId] = useState(''); const [plan, setPlan] = useState<Plan | null>(null); const [busy, setBusy] = useState(''); const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [applied, setApplied] = useState<Record<string, string>>({});
  const fc = useAsync(() => api<Forecast>(`/tenant/fleet/or/forecast?days=7${branchId ? `&branchId=${branchId}` : ''}`).then((r) => r.data), [branchId]);
  const placed = branches.data ?? []; // on the map, the busiest first
  const first = placed[0]?.id; useEffect(() => { if (!branchId && first) setBranchId(first); }, [first, branchId]);
  if (!app.can('dispatch.create')) return <div className="alert warn" role="alert">{t('لا تملك صلاحية توزيع الشحنات.', 'You cannot dispatch shipments.')}</div>;
  if (branches.error) return <ErrorBox error={branches.error} retry={branches.reload} />; if (!branches.data) return <Loading />;
  const fail = (e: unknown) => setMsg({ ok: false, text: (e as ApiError).message });
  async function run() { setBusy('plan'); setMsg(null); setApplied({}); try { const r = (await api<Plan>(`/tenant/fleet/or/plan?branchId=${branchId}`)).data; setPlan(r); if (!r.routes.length && !r.unplanned.length) setMsg({ ok: true, text: t('لا توجد شحنات تنتظر التوصيل من هذا الفرع الآن.', 'No shipment is waiting for delivery from this branch now.') }); } catch (e) { fail(e); } finally { setBusy(''); } }
  async function apply(r: Route) {
    setBusy(r.driverId); setMsg(null);
    try { const out = (await api<{ route: { code: string; km: number } | null; failed: { error: string }[] }>('/tenant/fleet/or/apply', { method: 'POST', body: { branchId, driverId: r.driverId, shipmentIds: r.stops.map((s) => s.shipmentId) } })).data;
      if (out.route) { setApplied((p) => ({ ...p, [r.driverId]: out.route!.code })); branches.reload(); }
      setMsg({ ok: !out.failed.length, text: `${out.route ? `${t('تم اعتماد المسار', 'Route approved')} ${out.route.code} — ${r.driverName}` : ''}${out.failed.length ? ` · ${t('لم تُكلَّف', 'not assigned')} ${out.failed.length}: ${out.failed.map((f) => f.error).join('، ')}` : ''}` });
    } catch (e) { fail(e); } finally { setBusy(''); }
  }
  async function applyAll() { for (const r of plan?.routes ?? []) if (!applied[r.driverId]) await apply(r); }
  const saved = plan && plan.naiveKm > 0 ? Math.round((1 - plan.km / plan.naiveKm) * 100) : 0;
  const cost = plan?.routes.reduce((a, r) => a + r.cost, 0) ?? 0; const stops = plan?.routes.reduce((a, r) => a + r.stops.length, 0) ?? 0;
  return (
    <div className="stack" style={{ gap: 16 }}>
      <div className="row between" style={{ flexWrap: 'wrap', gap: 12 }}>
        <div><h1 style={{ fontSize: '1.6rem', margin: 0 }}><Icon name="map" size={16} /> {t('تخطيط مسارات التوصيل', 'Delivery route planning')}</h1>
          <p className="muted small" style={{ margin: 0 }}>{t('يقسّم الشحنات المنتظرة على المناديب بأقصر مسافة مع احترام سعة المركبة ومواعيد التسليم ونهاية الوردية.', 'Splits waiting shipments between drivers with the shortest distance, within vehicle capacity, delivery windows and shift end.')}</p></div>
        {placed.length > 0 && <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
          <select value={branchId} onChange={(e) => { setBranchId(e.target.value); setPlan(null); }} aria-label={t('الفرع', 'Branch')} style={{ width: 'auto', minWidth: 180 }} data-testid="or-branch">{placed.map((b) => <option key={b.id} value={b.id}>{b.name} — {b.waiting} {t('شحنة تنتظر', 'waiting')} · {b.drivers} {t('مندوب', 'drivers')}</option>)}</select>
          <button className="btn primary" disabled={!branchId || busy === 'plan'} onClick={() => void run()} data-testid="or-plan">{busy === 'plan' ? t('جارٍ الحساب…', 'Working…') : t('خطّط مسارات اليوم', "Plan today's routes")}</button></div>}
      </div>
      {placed.length === 0 && <div className="alert warn" role="alert">{t('حدّد موقع الفرع على الخريطة أولًا (الفروع ← تعديل ← الموقع على الخريطة) ليبدأ منه التخطيط.', 'Set a branch location on the map first (Branches → Edit → Location on the map) so planning can start from it.')}</div>}
      {msg && <div className={`alert ${msg.ok ? 'ok' : 'error'}`} role={msg.ok ? 'status' : 'alert'} data-testid="or-msg">{msg.text}</div>}
      {plan && plan.routes.length > 0 && <>
        <div className="grid" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))' }} data-testid="or-summary">
          <Tile label={t('المسارات', 'Routes')} value={`${plan.routes.length} / ${plan.vehicles}`} hint={t('مستخدمة / متاحة', 'used / available')} />
          <Tile label={t('محطات التسليم', 'Stops')} value={String(stops)} hint={`${t('الخروج', 'Leaving')} ${plan.start}`} />
          <Tile label={t('إجمالي المسافة', 'Total distance')} value={`${plan.km} ${t('كم', 'km')}`} hint={saved > 0 ? `${t('أقل بنسبة', 'saves')} ${saved}% ${t('من رحلة لكل شحنة', 'vs one trip each')}` : ''} good={saved > 0} />
          <Tile label={t('التكلفة التقديرية', 'Estimated cost')} value={app.money(cost)} hint={t('من تكلفة الكيلومتر لكل مركبة', 'from each vehicle cost per km')} />
        </div>
        <section className="card" style={{ padding: 0, overflow: 'hidden' }}><RouteMap plan={plan} label={t('خريطة المسارات', 'Routes map')} /></section>
        <div className="row between" style={{ flexWrap: 'wrap', gap: 8 }}><span className="muted small">{t(`حُسبت في ${plan.ms} مللي ثانية · المسافات تقديرية على الطريق (الخط المستقيم × معامل الطريق من الإعدادات)`, `Worked out in ${plan.ms} ms · distances are road estimates (straight line × road factor in Settings)`)}</span>
          <button className="btn primary" disabled={!!busy || plan.routes.every((r) => applied[r.driverId])} onClick={() => void applyAll()} data-testid="or-apply-all">✓ {t('اعتمد كل المسارات', 'Approve all routes')}</button></div>
        <div className="grid" style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(min(100%, 320px), 1fr))', alignItems: 'start' }}>
          {plan.routes.map((r, i) => (
            <section key={r.driverId} className="card stack" style={{ gap: 10, borderInlineStart: `5px solid ${colorOf(i)}` }} data-testid={`or-route-${i + 1}`} aria-label={`${t('مسار', 'Route')} ${i + 1}`}>
              <div className="row between" style={{ gap: 8 }}>
                <div className="row" style={{ gap: 8 }}><span aria-hidden style={{ width: 28, height: 28, borderRadius: 999, background: colorOf(i), color: '#fff', display: 'grid', placeItems: 'center', fontWeight: 800, flex: 'none' }}>{i + 1}</span>
                  <div><b>{r.driverName}</b><div className="muted small mono">{r.plate}</div></div></div>
                {applied[r.driverId] ? <span className="badge" style={{ color: 'var(--ok)', borderColor: 'var(--ok)' }}>✓ {applied[r.driverId]}</span>
                  : <button className="btn sm primary" disabled={!!busy} onClick={() => void apply(r)} data-testid={`or-apply-${i + 1}`}>{busy === r.driverId ? '…' : t('اعتمد', 'Approve')}</button>}
              </div>
              <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
                <span className="badge">{r.stops.length} {t('محطة', 'stops')}</span><span className="badge">{r.km} {t('كم', 'km')}</span><span className="badge">{Math.floor(r.minutes / 60)}{t('س', 'h')} {r.minutes % 60}{t('د', 'm')} · {t('العودة', 'back')} {r.end}</span><span className="badge">{app.money(r.cost)}</span>
              </div>
              <div title={t('حمولة المركبة', 'Vehicle load')}><div className="muted small">{t('حمولة المركبة', 'Vehicle load')} {r.loadPct}%</div>
                <div style={{ height: 6, borderRadius: 4, background: 'var(--surface-2)', overflow: 'hidden' }}><div style={{ width: `${Math.min(100, r.loadPct)}%`, height: '100%', background: colorOf(i), borderRadius: 4 }} /></div></div>
              <ol className="stack" style={{ gap: 6, margin: 0, paddingInlineStart: 0, listStyle: 'none' }}>
                {r.stops.map((s, k) => <li key={s.shipmentId} className="row between" style={{ gap: 8, alignItems: 'flex-start' }}>
                  <span className="row" style={{ gap: 8, alignItems: 'flex-start' }}><span className="mono small" style={{ minWidth: 22, textAlign: 'center', fontWeight: 700 }}>{k + 1}</span>
                    <span><b className="mono">{s.code}</b> · {s.recipientName}{s.window && <div className="muted small">⏱ {t('موعد التسليم', 'Window')} <bdi dir="ltr">{s.window}</bdi></div>}</span></span>
                  <span className="mono small" style={{ whiteSpace: 'nowrap' }}>{s.eta} · {s.km} {t('كم', 'km')}</span></li>)}
              </ol>
            </section>))}
        </div>
      </>}
      {plan && plan.unplanned.length > 0 && <section className="alert warn stack" style={{ gap: 4 }} data-testid="or-unplanned"><b>{t('شحنات لم تدخل أي مسار', 'Shipments left out')} ({plan.unplanned.length})</b>
        {plan.unplanned.map((u) => <div key={u.id} className="small"><b className="mono">{u.code}</b>: {(WHY[u.why] ?? [u.why, u.why])[ar ? 0 : 1]}</div>)}</section>}
      <ForecastCard f={fc.data} error={fc.error} ar={ar} />
    </div>
  );
}

function Tile({ label, value, hint, good }: { label: string; value: string; hint?: string; good?: boolean }) {
  return <div className="card stack" style={{ gap: 2, padding: 14 }}><span className="muted small">{label}</span><b style={{ fontSize: '1.45rem' }}>{value}</b>{hint && <span className="small" style={{ color: good ? 'var(--ok)' : 'var(--color-muted-foreground)' }}>{hint}</span>}</div>;
}

/** Leaflet map: the branch, every route as a coloured line from the branch through its stops and back, each stop numbered "route·stop". */
function RouteMap({ plan, label }: { plan: Plan; label: string }) {
  const el = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!el.current) return; let map: import('leaflet').Map | undefined; let dead = false;
    void import('leaflet').then((L) => {
      if (dead || !el.current) return; const b = plan.branch; map = L.map(el.current, { scrollWheelZoom: false });
      L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, attribution: '© OpenStreetMap contributors' }).addTo(map);
      const pts: [number, number][] = [[b.lat, b.lng]];
      L.marker([b.lat, b.lng], { icon: L.divIcon({ className: 'or-depot', html: '<span>🏢</span>', iconSize: [34, 34], iconAnchor: [17, 17] }), keyboard: false, title: b.name }).addTo(map);
      plan.routes.forEach((r, i) => { const c = colorOf(i); const line: [number, number][] = [[b.lat, b.lng], ...r.stops.map((s) => [s.lat, s.lng] as [number, number]), [b.lat, b.lng]];
        L.polyline(line, { color: c, weight: 3, opacity: 0.9 }).addTo(map!);
        r.stops.forEach((s, k) => { pts.push([s.lat, s.lng]); L.marker([s.lat, s.lng], { icon: L.divIcon({ className: 'or-stop', html: `<span style="background:${c}">${i + 1}·${k + 1}</span>`, iconSize: [34, 22], iconAnchor: [17, 11] }), keyboard: false, title: `${s.code} · ${s.recipientName} · ${s.eta}` }).addTo(map!); }); });
      map.fitBounds(L.latLngBounds(pts), { padding: [28, 28], maxZoom: 15 });
    });
    return () => { dead = true; map?.remove(); };
  }, [plan]);
  return <div ref={el} role="img" aria-label={label} data-testid="or-map" style={{ height: 'clamp(280px, 48vh, 460px)' }} />;
}

/** Expected shipments per day for the coming week next to the last two weeks: one measure, so one colour; the forecast is hatched with its likely range. */
function ForecastCard({ f, error, ar }: { f: Forecast | null; error: ApiError | null; ar: boolean }) {
  const t = (a: string, e: string) => (ar ? a : e); const [hover, setHover] = useState<number | null>(null);
  const bars = useMemo(() => (f ? [...f.history.slice(-14).map((h) => ({ date: h.date, v: h.count, lo: h.count, hi: h.count, future: false })), ...f.days.map((d) => ({ date: d.date, v: d.expected, lo: d.low, hi: d.high, future: true }))] : []), [f]);
  if (error) return <div className="alert error" role="alert">{error.message}</div>; if (!f) return null;
  const max = Math.max(1, ...bars.map((b) => b.hi)); const W = 100 / bars.length; const day = (d: string) => new Date(`${d}T00:00:00Z`).toLocaleDateString(intlTag(ar ? 'ar' : 'en', 'date'), { weekday: 'short', day: 'numeric', timeZone: 'UTC' });
  const H = 160;
  return (
    <section className="card stack" style={{ gap: 10 }} data-testid="or-forecast" aria-label={t('توقع الطلب', 'Demand forecast')}>
      <div className="row between" style={{ flexWrap: 'wrap', gap: 8 }}><div><b><Icon name="chart" size={16} /> {t('توقع عدد الشحنات للأيام السبعة القادمة', 'Expected shipments, next 7 days')}</b>
        <div className="muted small">{t('من نفس اليوم في آخر 8 أسابيع (الأحدث أهم) مع اتجاه آخر 4 أسابيع', 'From the same weekday over the last 8 weeks (recent weeks count more) with the last 4 weeks trend')}</div></div>
        <div className="row" style={{ gap: 6 }}><span className="badge">{t('المتوقع', 'Expected')}: {f.total}</span><span className="badge" style={{ color: f.trendPct >= 0 ? 'var(--ok)' : 'var(--danger)' }}>{f.trendPct >= 0 ? '▲' : '▼'} {Math.abs(f.trendPct)}% {t('اتجاه', 'trend')}</span></div></div>
      <div className="row" style={{ gap: 14, fontSize: '.8rem' }} aria-hidden><span className="row" style={{ gap: 6 }}><i style={{ width: 12, height: 12, borderRadius: 3, background: 'var(--or-series)' }} />{t('فعلي', 'Actual')}</span>
        <span className="row" style={{ gap: 6 }}><i className="or-hatch" style={{ width: 12, height: 12, borderRadius: 3 }} />{t('متوقع (مع المدى المحتمل)', 'Expected (with likely range)')}</span></div>
      <div style={{ position: 'relative' }} onMouseLeave={() => setHover(null)}>
        <svg viewBox={`0 0 100 ${H}`} preserveAspectRatio="none" width="100%" height={H} role="img" aria-label={t('عمود لكل يوم', 'One bar per day')} style={{ display: 'block', overflow: 'visible' }}>
          <defs><pattern id="or-hatch" width="3" height="3" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><rect width="3" height="3" fill="var(--or-series-soft)" /><line x1="0" y1="0" x2="0" y2="3" stroke="var(--or-series)" strokeWidth="1.2" /></pattern></defs>
          <line x1="0" x2="100" y1={H} y2={H} stroke="var(--border)" strokeWidth="1" vectorEffect="non-scaling-stroke" />
          {bars.map((b, i) => { const h = (b.v / max) * (H - 8); const slot = ar ? bars.length - 1 - i : i; const x = slot * W + W * 0.15, w = W * 0.7; return <g key={b.date} onMouseEnter={() => setHover(i)}>
            <rect x={slot * W} y={0} width={W} height={H} fill="transparent" />
            <rect x={x} y={H - h} width={w} height={Math.max(h, 0.5)} rx="0.6" fill={b.future ? 'url(#or-hatch)' : 'var(--or-series)'} opacity={hover === null || hover === i ? 1 : 0.55} />
            {b.future && b.hi > b.lo && <line x1={x + w / 2} x2={x + w / 2} y1={H - (b.hi / max) * (H - 8)} y2={H - (b.lo / max) * (H - 8)} stroke="var(--color-foreground)" strokeWidth="1.5" vectorEffect="non-scaling-stroke" opacity=".6" />}
          </g>; })}
        </svg>
        {hover !== null && bars[hover] && <div className="or-tip" style={{ insetInlineStart: `clamp(0px, calc(${(ar ? 100 - (hover + 0.5) * W : (hover + 0.5) * W)}% - 70px), calc(100% - 140px))` }} role="status">
          <b>{day(bars[hover].date)}</b><div>{bars[hover].future ? `${t('متوقع', 'Expected')} ${bars[hover].v} (${bars[hover].lo}–${bars[hover].hi})` : `${t('فعلي', 'Actual')} ${bars[hover].v}`}</div></div>}
        <div className="row between muted" style={{ fontSize: '.75rem', marginTop: 4 }}><span>{day(bars[0].date)}</span><span>{t('اليوم', 'Today')}: {day(f.days[0].date)}</span><span>{day(bars[bars.length - 1].date)}</span></div>
      </div>
      <details><summary className="small" style={{ padding: '8px 0', cursor: 'pointer' }}>{t('عرض كجدول', 'Show as a table')}</summary>
        <div className="table-wrap" style={{ marginTop: 8 }}><table><thead><tr><th>{t('اليوم', 'Day')}</th><th>{t('المتوقع', 'Expected')}</th><th>{t('المدى المحتمل', 'Likely range')}</th></tr></thead>
          <tbody>{f.days.map((d) => <tr key={d.date}><td>{day(d.date)}</td><td className="mono">{d.expected}</td><td className="mono">{d.low} – {d.high}</td></tr>)}</tbody></table></div></details>
    </section>
  );
}
