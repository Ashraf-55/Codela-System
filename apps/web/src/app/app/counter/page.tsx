'use client';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { minorToNumber, toMinor } from '@codela/shared/src/money';
import { intlTag } from '@codela/shared/src/locales';
import { ApiError, api } from '@/lib/api';
import { fmtMoney } from '@/lib/i18n';
import { Loading, useApp, useAsync, type Rec } from '@/components/app/AppShell';
import { dropQueued, enqueueSale, findOffline, isNetworkError, loadCatalog, namedLike, queued, refreshCatalog, searchParts, syncQueued, type CatalogPart, type QueuedSale } from '@/lib/offline-counter';

interface Alt { id: string; sku: string; name: string; price: number; inStock: boolean }
interface Found { id: string; sku: string; name: string; price: number; wholesalePrice: number | null; stock: number; shelf?: string; alternatives?: Alt[] }
interface Line { part: Found; qty: number }
type Method = 'cash' | 'card' | 'transfer' | 'wallet';
const SHOWN = 60; // parts drawn at once; typing narrows the list
const newKey = () => (typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : `k-${Date.now()}-${Math.random().toString(36).slice(2)}`);

/** Spare-parts point of sale: scan or type a barcode / SKU / OEM number, or find the part by name in the list (the copy kept on the device, so it works offline too), pick retail or wholesale, take payment (or sell on credit to a customer). Prices, stock and totals are always decided by the server; a retried sale carries the same key, so it can never be recorded twice. */
export default function Counter() {
  const app = useApp(); const { locale, currency } = app; const t = (a: string, e: string) => (locale === 'ar' ? a : e); const money = (n: number) => fmtMoney(n, currency, locale);
  const [code, setCode] = useState(''); const [lines, setLines] = useState<Line[]>([]); const [tier, setTier] = useState<'retail' | 'wholesale'>('retail'); const [cust, setCust] = useState(''); const [q, setQ] = useState('');
  const [discount, setDiscount] = useState(''); const [method, setMethod] = useState<Method>('cash'); const [paid, setPaid] = useState(''); const [busy, setBusy] = useState(false); const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [branch, setBranch] = useState(''); const key = useRef(newKey());
  const branches = useAsync(() => (app.entity('branch') ? api<Rec[]>('/tenant/p/branch?pageSize=100').then((r) => r.data) : Promise.resolve([] as Rec[])), []); const input = useRef<HTMLInputElement>(null);
  const slug = app.me.tenant.slug; const [online, setOnline] = useState(true); const [queue, setQueue] = useState<QueuedSale[]>([]); const [cat, setCat] = useState<{ at: string; parts: CatalogPart[] } | null>(null); const [syncing, setSyncing] = useState(false);
  const sync = useCallback(async () => {
    if (!queued(slug).length) { setQueue([]); return; } setSyncing(true);
    try { const r = await syncQueued(slug); if (r.sent) setMsg({ ok: true, text: t(`تمت مزامنة ${r.sent} فاتورة بيع سُجّلت بدون إنترنت.`, `${r.sent} offline sale(s) synced.`) }); if (r.failed) setMsg({ ok: false, text: t('رفض الخادم بعض الفواتير المحفوظة — راجعها في قائمة الانتظار.', 'Some saved sales were refused — check them in the queue.') }); if (r.offline) setOnline(false); }
    finally { setQueue(queued(slug)); setSyncing(false); }
  }, [slug]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});
    const c = loadCatalog(slug); if (c) setCat(c); setQueue(queued(slug)); setOnline(navigator.onLine);
    refreshCatalog(slug).then((x) => { setCat(x); setOnline(true); return sync(); }).catch(() => setOnline(false));
    const on = () => { setOnline(true); refreshCatalog(slug).then(setCat).catch(() => {}); void sync(); }, off = () => setOnline(false);
    window.addEventListener('online', on); window.addEventListener('offline', off); return () => { window.removeEventListener('online', on); window.removeEventListener('offline', off); };
  }, [slug, sync]);
  const custs = useAsync(() => (q.trim().length >= 2 ? api<Rec[]>(`/tenant/p/customer?q=${encodeURIComponent(q.trim())}&pageSize=6`).then((r) => r.data) : Promise.resolve([] as Rec[])), [q]);
  const found = useMemo(() => searchParts(cat?.parts ?? [], code), [cat, code]);
  if (!app.entity('sale')?.canCreate) return <div className="alert error" role="alert">403</div>;
  if (!app.entity('sparePart')) return <Loading />;
  const priceOf = (p: Found) => (tier === 'wholesale' && p.wholesalePrice ? p.wholesalePrice : p.price);
  const subtotal = lines.reduce((a, l) => a + priceOf(l.part) * l.qty, 0); const disc = Math.min(subtotal, discount ? toMinor(discount, currency) : 0); const total = subtotal - disc;
  const payNow = paid === '' ? total : Math.min(total, toMinor(paid, currency));
  const add = (p: Found) => setLines((ls) => (ls.some((l) => l.part.id === p.id) ? ls.map((l) => (l.part.id === p.id ? { ...l, qty: l.qty + 1 } : l)) : [...ls, { part: p, qty: 1 }]));
  /** From the list: the server's current price, stock and alternatives when it can be reached, the saved copy otherwise. */
  async function pick(p: CatalogPart) {
    setMsg(null); if (!navigator.onLine) return add(p);
    try { const x = (await api<Found>(`/tenant/auto/lookup?code=${encodeURIComponent(p.sku)}`)).data; add(x.id === p.id ? x : p); } catch (x) { if (isNetworkError(x)) { setOnline(false); add(p); } else setMsg({ ok: false, text: (x as Error).message }); }
  }
  async function scan(e: React.FormEvent) {
    e.preventDefault(); const c = code.trim(); if (!c) return; setMsg(null); const clear = () => { setCode((x) => (x.trim() === c ? '' : x)); input.current?.focus(); }; // whatever was typed or scanned meanwhile stays
    const done = (p: Found) => { add(p); clear(); };
    const local = () => { const p = findOffline(slug, c); if (p) { setOnline(false); done(p); return true; } return false; };
    // not a code: the one part with this name is added, anything less certain stays in the list to choose from
    const byName = () => { if (found.length === 1 && namedLike(found[0], c)) { void pick(found[0]); clear(); return true; } if (found.length) { setMsg({ ok: true, text: t('اختر القطعة من القائمة.', 'Choose the part from the list.') }); return true; } return false; };
    if (!navigator.onLine && (local() || byName())) return;
    // the copy on this device knows the code or the name: no need to ask the server whether it exists. Digits may be a new barcode, so those are asked first
    const known = findOffline(slug, c); if (known) { void pick(known); return clear(); }
    if (!/\p{N}/u.test(c) && byName()) return;
    try {
      done((await api<Found>(`/tenant/auto/lookup?code=${encodeURIComponent(c)}`)).data);
    } catch (x) { const missing = x instanceof ApiError && x.status === 404; if (isNetworkError(x) && local()) return; if ((missing || isNetworkError(x)) && byName()) return; setMsg({ ok: false, text: missing ? /^PM-\d+$/i.test(c) ? t(`${c} رقم حركة مخزون وليس كود قطعة. ابحث باسم القطعة أو كودها.`, `${c} is a stock movement number, not a part code. Search by the part's name or code.`) : t('لا توجد قطعة بهذا الاسم أو الكود.', 'No part with this name or code.') : (x as Error).message }); }
  }
  async function sell() {
    setBusy(true); setMsg(null);
    try {
      const body = { tier, idempotencyKey: key.current, ...(branch ? { branchId: branch } : {}), ...(cust ? { customerId: cust } : {}), ...(disc ? { discount: disc } : {}), lines: lines.map((l) => ({ partId: l.part.id, qty: l.qty })), ...(payNow > 0 ? { payments: [{ method, amount: payNow }] } : {}) };
      const r = (await api<Rec>('/tenant/p/sale', { method: 'POST', body })).data;
      setMsg({ ok: true, text: `${String(r.code)} — ${t('تم البيع', 'Sold')} · ${money(Number(r.data.total))}${Number(r.data.dueAmount) > 0 ? ` · ${t('آجل', 'On credit')}: ${money(Number(r.data.dueAmount))}` : ''}` });
      setLines([]); setCust(''); setQ(''); setDiscount(''); setPaid(''); key.current = newKey(); input.current?.focus(); refreshCatalog(slug).then(setCat).catch(() => {});
    } catch (x) {
      if (isNetworkError(x)) { // no connection: keep the sale on this device with its key; it is sent (once) when the connection is back
        const body = { tier, ...(branch ? { branchId: branch } : {}), ...(cust ? { customerId: cust } : {}), ...(disc ? { discount: disc } : {}), lines: lines.map((l) => ({ partId: l.part.id, qty: l.qty })), ...(payNow > 0 ? { payments: [{ method, amount: payNow }] } : {}) };
        enqueueSale(slug, { key: key.current, at: new Date().toISOString(), total, body }); setQueue(queued(slug)); setCat(loadCatalog(slug)); setOnline(false);
        setMsg({ ok: true, text: `${t('لا يوجد اتصال — حُفظت الفاتورة على هذا الجهاز وستُرسل تلقائيًا عند عودة الإنترنت', 'Offline — the sale is saved on this device and is sent automatically when the connection is back')} · ${money(total)}` });
        setLines([]); setCust(''); setQ(''); setDiscount(''); setPaid(''); key.current = newKey(); input.current?.focus(); return;
      }
      setMsg({ ok: false, text: x instanceof ApiError && x.status === 409 && x.code === 'CONFLICT' ? t('هذه الفاتورة سُجّلت من قبل — راجع المبيعات قبل المحاولة مجددًا.', 'This sale was already recorded — check the sales list before trying again.') : (x as Error).message }); } finally { setBusy(false); }
  }
  return (
    <div className="stack">
      <h1 style={{ fontSize: '1.6rem', margin: 0 }}>{t('نقطة البيع', 'Point of sale')}</h1>
      <div className="row" style={{ flexWrap: 'wrap', gap: 8 }}>
        <span data-testid="net-status" className={`badge ${online ? 'ok' : 'warn'}`}>{online ? t('● متصل', '● Online') : t('● بدون إنترنت — البيع مستمر', '● Offline — still selling')}</span>
        {cat && <span className="small muted">{t(`الكتالوج محفوظ للعمل بدون إنترنت: ${cat.parts.length} قطعة`, `Catalog saved for offline use: ${cat.parts.length} parts`)}</span>}
      </div>
      {!!queue.length && <div className="card stack" data-testid="offline-queue" style={{ borderInlineStart: '4px solid var(--warn, #d97706)' }}>
        <div className="row between" style={{ flexWrap: 'wrap' }}><b>{t(`فواتير بانتظار المزامنة: ${queue.length}`, `Sales waiting to sync: ${queue.length}`)}</b><button className="btn sm primary" disabled={syncing} onClick={() => void sync()}>{syncing ? '…' : t('⟳ مزامنة الآن', '⟳ Sync now')}</button></div>
        {queue.map((q) => <div key={q.key} className="row between small" style={{ flexWrap: 'wrap' }}><span>{new Date(q.at).toLocaleTimeString(intlTag(locale, 'date'), { hour: '2-digit', minute: '2-digit' })} · <b className="mono">{money(q.total)}</b>{q.error && <span className="badge danger" style={{ marginInlineStart: 6 }}>{q.error}</span>}</span>
          {q.error && <button className="btn sm" onClick={() => { if (confirm(t('حذف هذه الفاتورة من قائمة الانتظار؟ لن تُسجَّل.', 'Remove this sale from the queue? It will not be recorded.'))) { dropQueued(slug, q.key); setQueue(queued(slug)); } }}>{t('حذف', 'Remove')}</button>}</div>)}
      </div>}
      {msg && <div className={`alert ${msg.ok ? 'ok' : 'error'}`} role={msg.ok ? 'status' : 'alert'}>{msg.text}</div>}
      <div className="grid" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(min(320px, 100%), 1fr))', alignItems: 'start' }}>
      <section className="card stack pos-wide" aria-label={t('القطع', 'Parts')}>
      <form className="row" onSubmit={scan}><label className="field grow">{t('اسم القطعة أو الباركود أو الكود أو رقم OEM', 'Part name, barcode, SKU or OEM number')}<input ref={input} autoFocus value={code} onChange={(e) => setCode(e.target.value)} dir="auto" autoComplete="off" /></label><button className="btn primary" style={{ alignSelf: 'end' }}>{t('إضافة', 'Add')}</button></form>
      {!cat ? <Loading /> : !found.length ? <p className="muted">{code.trim() ? t('لا توجد قطعة بهذا الاسم أو الكود.', 'No part with this name or code.') : t('لا توجد قطع بعد. أضف قطع الغيار أولًا.', 'No parts yet. Add your spare parts first.')}</p> : <>
        <div className="grid" data-testid="part-list" style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(min(150px, 100%), 1fr))', maxHeight: '58vh', overflowY: 'auto', padding: 4 }}>{found.slice(0, SHOWN).map((p) => (
          <button key={p.id} type="button" className="card stack" style={{ textAlign: 'start', cursor: 'pointer', minHeight: 84, gap: 4 }} onClick={() => void pick(p)}><b>{p.name}</b><span className="mono small">{money(priceOf(p))}</span><span className="small muted">{p.sku}{!branch && ` · ${p.stock > 0 ? t(`المتاح ${p.stock}`, `${p.stock} left`) : t('غير متوفر', 'out of stock')}`}</span></button>))}</div>
        {found.length > SHOWN && <p className="small muted" style={{ margin: 0 }}>{t(`يظهر ${SHOWN} من ${found.length} — اكتب جزءًا من الاسم للوصول أسرع.`, `Showing ${SHOWN} of ${found.length} — type part of the name to narrow the list.`)}</p>}</>}
      </section>
      <section className="card stack" aria-label={t('الفاتورة الحالية', 'Current sale')}><h3>{t('الفاتورة الحالية', 'Current sale')}</h3>
      {!!branches.data?.length && <label className="field">{t('الفرع', 'Branch')}<select value={branch} onChange={(e) => setBranch(e.target.value)}><option value="">{t('بدون فرع (المخزون العام)', 'No branch (general stock)')}</option>{branches.data.map((b) => <option key={b.id} value={b.id}>{String(b.data.name)}</option>)}</select></label>}
      <div className="row" role="group" aria-label={t('الشريحة', 'Price tier')}>{(['retail', 'wholesale'] as const).map((x) => <button key={x} className={`btn sm${tier === x ? ' primary' : ''}`} aria-pressed={tier === x} onClick={() => setTier(x)}>{x === 'retail' ? t('تجزئة', 'Retail') : t('جملة', 'Wholesale')}</button>)}</div>
      {!lines.length ? <p className="muted small">{t('اختر قطعة من القائمة أو امسح الباركود.', 'Choose a part from the list or scan a barcode.')}</p> : <div className="stack">
        {lines.map((l) => <div key={l.part.id} className="row between"><span><b>{l.part.name}</b> <span className="muted small">{l.part.sku}{l.part.shelf ? ` · ${l.part.shelf}` : ''}</span>{!branch && l.qty > l.part.stock && <span className="badge danger" style={{ marginInlineStart: 6 }}>{t(`المتاح ${l.part.stock}`, `Only ${l.part.stock}`)}</span>}{!!l.part.alternatives?.length && <span className="small muted" style={{ display: 'block' }}>{t('بدائل: ', 'Alternatives: ')}{l.part.alternatives.map((a) => <button key={a.id} className="btn sm" style={{ marginInlineEnd: 4 }} onClick={() => { setCode(a.sku); input.current?.focus(); }}>{a.name} · {money(a.price)}{a.inStock ? '' : ` (${t('غير متوفر', 'out')})`}</button>)}</span>}</span>
          <span className="row"><button className="btn sm" aria-label="−" onClick={() => setLines((ls) => ls.flatMap((x) => (x.part.id !== l.part.id ? [x] : x.qty > 1 ? [{ ...x, qty: x.qty - 1 }] : [])))}>−</button><b className="mono">{l.qty}</b><button className="btn sm" aria-label="+" onClick={() => setLines((ls) => ls.map((x) => (x.part.id === l.part.id ? { ...x, qty: x.qty + 1 } : x)))}>+</button><b className="mono">{money(priceOf(l.part) * l.qty)}</b></span></div>)}
        <label className="field">{t('خصم', 'Discount')}<input className="ltr" inputMode="decimal" value={discount} onChange={(e) => setDiscount(e.target.value)} placeholder="0" /></label>
        <div className="row between"><b>{t('الإجمالي', 'Total')}</b><b className="mono">{money(total)}</b></div>
        <div className="row" style={{ flexWrap: 'wrap', alignItems: 'end' }}><label className="field">{t('طريقة الدفع', 'Payment method')}<select value={method} onChange={(e) => setMethod(e.target.value as Method)}><option value="cash">{t('نقدي', 'Cash')}</option><option value="card">{t('بطاقة', 'Card')}</option><option value="transfer">{t('تحويل / إنستا باي', 'Transfer')}</option><option value="wallet">{t('محفظة', 'Wallet')}</option></select></label>
          <label className="field">{t('المدفوع الآن', 'Paid now')}<input className="ltr" inputMode="decimal" value={paid} onChange={(e) => setPaid(e.target.value)} placeholder={String(minorToNumber(total, currency))} /></label></div>
        {payNow < total && <div className="stack"><p className="small" style={{ margin: 0 }}>{t('المتبقي', 'Left to pay')}: <b>{money(total - payNow)}</b> — {t('اختر عميلًا للبيع بالآجل.', 'pick a customer to sell on credit.')}</p>
          <label className="field">{t('ابحث عن العميل', 'Find the customer')}<input value={q} onChange={(e) => setQ(e.target.value)} /></label>{(custs.data ?? []).map((c) => <button key={c.id} className={`btn sm${cust === c.id ? ' primary' : ''}`} onClick={() => setCust(c.id)}>{String(c.data.name)} · {String(c.data.phone ?? '')}</button>)}</div>}
        {!online && payNow < total && <p className="small muted" style={{ margin: 0 }}>{t('البيع الآجل يحتاج اتصالًا بالإنترنت لاختيار العميل.', 'A credit sale needs a connection to pick the customer.')}</p>}
        {!online && lines.some((l) => l.qty > l.part.stock) && <p className="small" role="alert" style={{ margin: 0, color: 'var(--danger)' }}>{t('الكمية أكبر من المتاح في آخر نسخة محفوظة من المخزون — لا يمكن البيع بدون إنترنت.', 'More than the last saved stock — this cannot be sold offline.')}</p>}
        <button className="btn primary" disabled={busy || (payNow < total && !cust) || (!online && lines.some((l) => l.qty > l.part.stock))} onClick={sell}>{busy ? '…' : t('تأكيد البيع', 'Complete sale')}</button></div>}
      </section></div>
    </div>
  );
}
