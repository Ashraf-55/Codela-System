'use client';
import { Icon } from '@/components/site2/Icon';
import { useEffect, useMemo, useState } from 'react';
import { fromMinor, toMinor } from '@codela/shared/src/money';
import { localeDir } from '@codela/shared/src/locales';
import { ApiError, api, listAll } from '@/lib/api';
import { enumLabel, fmtMoney } from '@/lib/i18n';
import { printSlip } from '@/lib/print';
import { ErrorBox, Loading, useApp, useAsync, type Rec } from '@/components/app/AppShell';

interface Extra { name: string; price: number }
interface Line { key: string; itemId: string; name: string; unit: number; qty: number; extras: string[]; extraPrice: number; note: string; size?: string; modifiers: string[] }
interface Size { name: string; price: number }
interface Group { id: string; name: string; min: number; max: number; options: Extra[] }
type OType = 'dine_in' | 'takeaway' | 'delivery' | 'pickup' | 'drive_thru';
interface Item { name: string; qty: number; extras?: string[]; lineTotal: number }
const all = (entity: string) => listAll<Rec>(entity);

/** Cashier point-of-sale: pick items (with extras), choose dine-in / takeaway / delivery, send to the kitchen, take payment. Prices, tax and totals are always computed by the server. */
export default function Pos() {
  const app = useApp(); const { locale, currency } = app; const t = (ar: string, en: string) => (locale === 'ar' ? ar : en);
  const menu = useAsync(async () => ({ cats: await all('menuCategory'), items: await all('menuItem'), tables: await all('restaurantTable'), groups: app.entity('modifierGroup') ? await all('modifierGroup') : [], branches: app.entity('branch') ? await all('branch') : [] }), []);
  const unpaid = useAsync(() => api<Rec[]>('/tenant/p/order?paymentStatus=unpaid&pageSize=50'), []);
  const [cat, setCat] = useState(''); const [q, setQ] = useState(''); const [cart, setCart] = useState<Line[]>([]); const [pick, setPick] = useState<Rec | null>(null); const [chosen, setChosen] = useState<string[]>([]); const [psize, setPsize] = useState(''); const [pmods, setPmods] = useState<string[]>([]);
  const [type, setType] = useState<OType>('takeaway'); const [tableId, setTableId] = useState(''); const [name, setName] = useState(''); const [phone, setPhone] = useState(''); const [address, setAddress] = useState(''); const [discount, setDiscount] = useState(''); const [pickupAt, setPickupAt] = useState(''); const [car, setCar] = useState(''); const [branchId, setBranchId] = useState(''); const [redeem, setRedeem] = useState(''); const [points, setPoints] = useState<number | null>(null); const [openId, setOpenId] = useState('');
  const [split, setSplit] = useState<{ o: Rec; parts: { amount: string; method: 'cash' | 'card' | 'online' }[] } | null>(null); const [busy, setBusy] = useState(false); const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null); const [placed, setPlaced] = useState<Rec | null>(null);
  useEffect(() => { const i = setInterval(() => unpaid.reload(), 20000); return () => clearInterval(i); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { const tq = new URLSearchParams(window.location.search).get('table'); if (tq) { setType('dine_in'); setTableId(tq); } }, []); // opened from the floor plan on a table
  useEffect(() => { // the diner's points, by phone, so the cashier can offer to redeem them
    const p = phone.replace(/\D/g, ''); if (p.length < 10 || !app.entity('customer')) { setPoints(null); return; } let live = true;
    api<Rec[]>(`/tenant/p/customer?q=${encodeURIComponent(p)}&pageSize=1`).then((r) => live && setPoints(r.data[0] ? Number(r.data[0].data.points ?? 0) : 0)).catch(() => live && setPoints(null)); return () => { live = false; };
  }, [phone, app]);
  const items = useMemo(() => (menu.data?.items ?? []).filter((i) => i.data.available !== false && (!cat || i.data.categoryId === cat) && (!q || String(i.data.name).toLowerCase().includes(q.toLowerCase()))), [menu.data, cat, q]);
  if (!app.entity('order')?.canCreate) return <div className="alert error">403</div>;
  if (menu.error) return <ErrorBox error={menu.error} retry={menu.reload} />; if (!menu.data) return <Loading />;
  const tables = menu.data.tables.filter((x) => x.data.status !== 'out_of_service');
  const subtotal = cart.reduce((a, l) => a + (l.unit + l.extraPrice) * l.qty, 0); const disc = Math.min(subtotal, discount ? toMinor(discount, currency) : 0);

  const sizesOf = (it: Rec) => (it.data.sizes as Size[] | undefined) ?? [];
  const groupsOf = (it: Rec): Group[] => ((it.data.groupIds as { groupId: string }[] | undefined) ?? []).flatMap((g) => { const r = menu.data!.groups.find((x) => x.id === g.groupId); return r && r.data.active !== false ? [{ id: r.id, name: String(r.data.name), min: Number(r.data.minSelect ?? 0), max: Number(r.data.maxSelect ?? 1), options: (r.data.options as Extra[]) ?? [] }] : []; });
  function add(it: Rec, extras: string[], size?: string, mods: string[] = []) {
    const defs = (it.data.extras as Extra[] | undefined) ?? []; const sizes = sizesOf(it); const sz = sizes.find((x) => x.name === size) ?? sizes[0]; const allOpts = groupsOf(it).flatMap((g) => g.options);
    const extraPrice = extras.reduce((a, n) => a + (defs.find((d) => d.name === n)?.price ?? 0), 0) + mods.reduce((a, n) => a + (allOpts.find((d) => d.name === n)?.price ?? 0), 0);
    const key = `${it.id}|${sz?.name ?? ''}|${[...extras].sort().join(',')}|${[...mods].sort().join(',')}`;
    setCart((c) => (c.some((l) => l.key === key) ? c.map((l) => (l.key === key ? { ...l, qty: Math.min(99, l.qty + 1) } : l)) : [...c, { key, itemId: it.id, name: String(it.data.name), unit: sz ? sz.price : Number(it.data.price), qty: 1, extras, extraPrice, note: '', ...(sz ? { size: sz.name } : {}), modifiers: mods }]));
    setPick(null); setChosen([]); setPmods([]); setPsize('');
  }
  const click = (it: Rec) => { const ex = (it.data.extras as Extra[] | undefined) ?? []; if (ex.length || sizesOf(it).length || groupsOf(it).length) { setPick(it); setChosen([]); setPmods([]); setPsize(sizesOf(it)[0]?.name ?? ''); } else add(it, []); };
  async function send(hold = false) {
    setMsg(null); setBusy(true);
    try {
      const body: Record<string, unknown> = { type, channel: 'pos', lines: cart.map((l) => ({ itemId: l.itemId, qty: l.qty, ...(l.extras.length ? { extras: l.extras.join(', ') } : {}), ...(l.size ? { size: l.size } : {}), ...(l.modifiers.length ? { modifiers: l.modifiers.join(', ') } : {}), ...(l.note ? { note: l.note } : {}) })) };
      if (type === 'dine_in') body.tableId = tableId; if (name) body.customerName = name; if (phone) body.customerPhone = phone; if (type === 'delivery') body.address = address; if (disc > 0) body.discount = disc; if (type === 'pickup') body.pickupAt = pickupAt; if (type === 'drive_thru' && car) body.carNote = car; if (branchId) body.branchId = branchId; if (Number(redeem) > 0) body.redeemPoints = Number(redeem); if (hold) body.hold = true;
      const r = await api<Rec>('/tenant/p/order', { method: 'POST', body }); setPlaced(r.data); setCart([]); setDiscount(''); setName(''); setPhone(''); setAddress(''); setTableId(''); setPickupAt(''); setCar(''); setRedeem(''); if (hold) setMsg({ ok: true, text: `${r.data.code} — ${t('عُلّق الطلب، أرسله للمطبخ من قائمة الطلبات غير المدفوعة عندما يكون جاهزًا.', 'Order parked — send it to the kitchen from the unpaid list when ready.')}` }); unpaid.reload(); menu.reload();
    } catch (e) { setMsg({ ok: false, text: (e as ApiError).message }); } finally { setBusy(false); }
  }
  async function pay(o: Rec, method: 'cash' | 'card') {
    setMsg(null);
    try { await api(`/tenant/p/order/${o.id}`, { method: 'PATCH', body: { paymentStatus: 'paid', paymentMethod: method } }); setMsg({ ok: true, text: `${o.code} — ${t('تم تسجيل الدفع', 'payment recorded')}` }); if (placed?.id === o.id) setPlaced(null); unpaid.reload(); }
    catch (e) { setMsg({ ok: false, text: (e as ApiError).message }); }
  }
  const canSend = cart.length > 0 && !busy && (type !== 'dine_in' || !!tableId) && (type !== 'delivery' || (phone.trim().length >= 7 && address.trim().length >= 3)) && (type !== 'pickup' || (phone.trim().length >= 7 && !!pickupAt));
  const typeLabel: Record<OType, string> = { dine_in: t('في المطعم', 'Dine-in'), takeaway: t('تيك أواي', 'Takeaway'), delivery: t('توصيل', 'Delivery'), pickup: t('استلام بموعد', 'Pickup'), drive_thru: t('درايف ثرو', 'Drive-thru') };
  const st = (o: Rec) => enumLabel(String(o.data.status), locale, app.entity('order')?.fields.status);

  const dir = localeDir(locale);
  const lines = (o: Rec) => ((o.data.items as { name: string; qty: number; extras?: string[]; lineTotal: number }[] | undefined) ?? []);
  const kitchenTicket = (o: Rec) => printSlip(`${t('تذكرة مطبخ', 'Kitchen ticket')} ${String(o.code)}`, [{ left: `${typeLabel[o.data.type as OType]}${o.data.tableId ? ' · ' + (menu.data!.tables.find((x) => x.id === o.data.tableId)?.data.number ?? '') : ''}`, bold: true }, ...lines(o).flatMap((l) => [{ left: `${l.qty} × ${l.name}`, bold: true }, ...(l.extras?.length ? [{ left: `  + ${l.extras.join(', ')}` }] : [])])], dir);
  const receipt = (o: Rec) => printSlip(`${t('إيصال', 'Receipt')} ${String(o.code)}`, [...lines(o).map((l) => ({ left: `${l.qty} × ${l.name}`, right: fmtMoney(l.lineTotal, currency, locale) })), { left: t('الإجمالي الفرعي', 'Subtotal'), right: fmtMoney(Number(o.data.subtotal), currency, locale) }, ...(Number(o.data.discount) ? [{ left: t('خصم', 'Discount'), right: '-' + fmtMoney(Number(o.data.discount), currency, locale) }] : []), ...(Number(o.data.serviceCharge) ? [{ left: t('خدمة', 'Service'), right: fmtMoney(Number(o.data.serviceCharge), currency, locale) }] : []), ...(Number(o.data.tax) ? [{ left: t('ضريبة', 'Tax'), right: fmtMoney(Number(o.data.tax), currency, locale) }] : []), { left: t('الإجمالي', 'Total'), right: fmtMoney(Number(o.data.total), currency, locale), bold: true }], dir);
  const openSplit = (o: Rec, n = 2) => { const total = Number(o.data.total); const base = Math.floor(total / n); setSplit({ o, parts: Array.from({ length: n }, (_, i) => ({ amount: fromMinor(i === n - 1 ? total - base * (n - 1) : base, currency), method: 'cash' as const })) }); };
  async function paySplit() {
    if (!split) return; setMsg(null);
    try { for (const p of split.parts) await api('/tenant/p/orderPayment', { method: 'POST', body: { orderId: split.o.id, amount: toMinor(p.amount, currency), method: p.method } }); setMsg({ ok: true, text: `${split.o.code} — ${t('تم تسجيل الدفعات', 'payments recorded')}` }); if (placed?.id === split.o.id) setPlaced(null); setSplit(null); unpaid.reload(); }
    catch (e) { setMsg({ ok: false, text: (e as ApiError).message }); unpaid.reload(); }
  }
  async function act(o: Rec, path: string, body: object, ok: string) {
    setMsg(null); try { await api(path, { method: path.startsWith('/tenant/p/') ? 'PATCH' : 'POST', body }); setMsg({ ok: true, text: `${o.code} — ${ok}` }); unpaid.reload(); menu.reload(); } catch (e) { setMsg({ ok: false, text: (e as ApiError).message }); unpaid.reload(); }
  }
  async function moveTable(o: Rec, tableId: string) {
    setMsg(null); try { await api(`/tenant/p/order/${o.id}`, { method: 'PATCH', body: { tableId } }); setMsg({ ok: true, text: `${o.code} — ${t('تم نقل الطاولة', 'table changed')}` }); unpaid.reload(); menu.reload(); } catch (e) { setMsg({ ok: false, text: (e as ApiError).message }); }
  }
  return (
    <>
      <div className="row between"><h1 style={{ fontSize: '1.6rem', margin: 0 }}>{t('نقطة البيع', 'Point of sale')}</h1><button className="btn sm" onClick={() => { menu.reload(); unpaid.reload(); }}>{t('تحديث', 'Refresh')}</button></div>
      {msg && <div className={`alert ${msg.ok ? 'ok' : 'error'}`} role={msg.ok ? 'status' : 'alert'}>{msg.text}</div>}
      <div className="grid" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(min(320px, 100%), 1fr))', alignItems: 'start' }}>
        <section className="card stack pos-wide" aria-label={t('المنيو', 'Menu')}>
          <div className="row" style={{ flexWrap: 'wrap' }}><input type="search" placeholder={t('ابحث عن صنف…', 'Search items…')} value={q} onChange={(e) => setQ(e.target.value)} style={{ maxWidth: 240 }} aria-label={t('بحث', 'Search')} />
            <button className={`btn sm${!cat ? ' primary' : ''}`} onClick={() => setCat('')}>{t('الكل', 'All')}</button>{menu.data.cats.filter((c) => c.data.active !== false).sort((a, b) => Number(a.data.sortOrder ?? 0) - Number(b.data.sortOrder ?? 0)).map((c) => <button key={c.id} className={`btn sm${cat === c.id ? ' primary' : ''}`} aria-pressed={cat === c.id} onClick={() => setCat(c.id)}>{String(c.data.name)}</button>)}</div>
          {pick && (() => { const groups = groupsOf(pick); const sizes = sizesOf(pick); const per = (g: Group) => g.options.filter((o) => pmods.includes(o.name)).length; const ok = groups.every((g) => per(g) >= g.min && per(g) <= g.max);
            return <div className="card flat stack" role="dialog" aria-label={String(pick.data.name)}><b>{String(pick.data.name)}</b>
              {!!sizes.length && <fieldset className="stack" style={{ border: 0, padding: 0 }}><legend className="small muted">{t('الحجم', 'Size')}</legend><div className="row">{sizes.map((z) => <label key={z.name} className="row small"><input type="radio" name="size" checked={psize === z.name} onChange={() => setPsize(z.name)} /> {z.name} <span className="muted">{fmtMoney(z.price, currency, locale)}</span></label>)}</div></fieldset>}
              {groups.map((g) => <fieldset key={g.id} className="stack" style={{ border: 0, padding: 0 }}><legend className="small muted">{g.name} — {g.min > 0 ? t(`اختر ${g.min} على الأقل`, `choose at least ${g.min}`) : t('اختياري', 'optional')}{t(` (حتى ${g.max})`, ` (up to ${g.max})`)}</legend>
                {g.options.map((o) => <label key={o.name} className="row small"><input type="checkbox" checked={pmods.includes(o.name)} disabled={!pmods.includes(o.name) && per(g) >= g.max} onChange={(ev) => setPmods((c) => (ev.target.checked ? [...c, o.name] : c.filter((x) => x !== o.name)))} /> {o.name} {o.price ? <span className="muted">+{fmtMoney(o.price, currency, locale)}</span> : null}</label>)}</fieldset>)}
              {!!((pick.data.extras as Extra[] | undefined) ?? []).length && <fieldset className="stack" style={{ border: 0, padding: 0 }}><legend className="small muted">{t('الإضافات', 'Extras')}</legend>
                {(pick.data.extras as Extra[]).map((e) => <label key={e.name} className="row small"><input type="checkbox" checked={chosen.includes(e.name)} onChange={(ev) => setChosen((c) => (ev.target.checked ? [...c, e.name] : c.filter((x) => x !== e.name)))} /> {e.name} <span className="muted">+{fmtMoney(e.price, currency, locale)}</span></label>)}</fieldset>}
              <div className="row"><button className="btn sm primary" disabled={!ok} onClick={() => add(pick, chosen, psize || undefined, pmods)}>{t('إضافة للطلب', 'Add to order')}</button><button className="btn sm" onClick={() => { setPick(null); setPmods([]); }}>{t('إلغاء', 'Cancel')}</button></div></div>; })()}
          {!items.length ? <p className="muted">{t('لا أصناف متاحة.', 'No available items.')}</p> : <div className="grid" style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(min(150px, 100%), 1fr))' }}>{items.map((i) => (
            <button key={i.id} className="card stack" style={{ textAlign: 'start', cursor: 'pointer', minHeight: 84 }} onClick={() => click(i)}><b>{String(i.data.name)}</b><span className="mono small">{sizesOf(i).length ? t('من ', 'from ') : ''}{fmtMoney(sizesOf(i).length ? Math.min(...sizesOf(i).map((z) => z.price)) : Number(i.data.price), currency, locale)}</span>{i.data.isCombo === true && <span className="badge">{t('كومبو', 'Combo')}</span>}</button>))}</div>}
        </section>

        <section className="card stack" aria-label={t('الطلب الحالي', 'Current order')}><h3>{t('الطلب الحالي', 'Current order')}</h3>
          <div className="row" role="group" aria-label={t('نوع الطلب', 'Order type')}>{(['dine_in', 'takeaway', 'pickup', 'drive_thru', 'delivery'] as OType[]).map((x) => <button key={x} className={`btn sm${type === x ? ' primary' : ''}`} aria-pressed={type === x} onClick={() => setType(x)}>{typeLabel[x]}</button>)}</div>
          {menu.data.branches.length > 1 && <label className="field">{t('الفرع', 'Branch')}<select value={branchId} onChange={(e) => setBranchId(e.target.value)} data-testid="pos-branch"><option value="">{t('السعر الأساسي', 'Menu price')}</option>{menu.data.branches.map((b) => <option key={b.id} value={b.id}>{String(b.data.name)}</option>)}</select></label>}
          {type === 'pickup' && <label className="field">{t('موعد الاستلام', 'Pickup time')} *<input type="time" className="ltr" value={pickupAt} onChange={(e) => setPickupAt(e.target.value)} /></label>}
          {type === 'drive_thru' && <label className="field">{t('وصف السيارة (اختياري)', 'Car (optional)')}<input value={car} maxLength={60} onChange={(e) => setCar(e.target.value)} placeholder={t('مثال: كيا بيضاء', 'e.g. white Kia')} /></label>}
          {type === 'dine_in' && <label className="field">{t('الطاولة', 'Table')}<select value={tableId} onChange={(e) => setTableId(e.target.value)}><option value="">{t('اختر…', 'Choose…')}</option>{tables.map((x) => <option key={x.id} value={x.id}>{String(x.data.number)} · {x.data.seats} · {enumLabel(String(x.data.status), locale, app.entity('restaurantTable')?.fields.status)}</option>)}</select></label>}
          {type !== 'dine_in' && <div className="grid g2"><label className="field">{t('الاسم', 'Name')}<input value={name} onChange={(e) => setName(e.target.value)} /></label><label className="field">{t('الهاتف', 'Phone')}<input className="ltr" value={phone} onChange={(e) => setPhone(e.target.value)} /></label></div>}
          {type === 'delivery' && <label className="field">{t('العنوان', 'Address')}<input value={address} onChange={(e) => setAddress(e.target.value)} /></label>}
          {!cart.length ? <p className="muted small">{t('اختر أصنافًا من المنيو.', 'Pick items from the menu.')}</p> : cart.map((l) => (
            <div key={l.key} className="stack" style={{ gap: 4 }}><div className="row between"><b>{l.name}</b><span className="mono small">{fmtMoney((l.unit + l.extraPrice) * l.qty, currency, locale)}</span></div>
              {(l.size || !!l.extras.length || !!l.modifiers.length) && <div className="small muted">{[l.size, ...l.extras, ...l.modifiers].filter(Boolean).join(' · ')}</div>}
              <div className="row"><button className="btn sm" aria-label="−" onClick={() => setCart((c) => c.flatMap((x) => (x.key !== l.key ? [x] : x.qty > 1 ? [{ ...x, qty: x.qty - 1 }] : [])))}>−</button><b className="mono">{l.qty}</b><button className="btn sm" aria-label="+" onClick={() => setCart((c) => c.map((x) => (x.key === l.key ? { ...x, qty: Math.min(99, x.qty + 1) } : x)))}>+</button>
                <input placeholder={t('ملاحظة', 'Note')} maxLength={120} value={l.note} onChange={(e) => setCart((c) => c.map((x) => (x.key === l.key ? { ...x, note: e.target.value } : x)))} /><button className="btn sm danger" onClick={() => setCart((c) => c.filter((x) => x.key !== l.key))}>✕</button></div></div>))}
          {points !== null && points > 0 && <label className="field" data-testid="pos-points">{t(`نقاط العميل: ${points} — استبدل`, `Customer points: ${points} — redeem`)}<input type="number" min={1} max={points} className="ltr" value={redeem} onChange={(e) => setRedeem(e.target.value)} placeholder="0" /></label>}
          <label className="field">{t('خصم', 'Discount')}<input className="ltr" inputMode="decimal" value={discount} onChange={(e) => setDiscount(e.target.value)} placeholder="0" /></label>
          <div className="row between"><span>{t('الإجمالي الفرعي', 'Subtotal')}</span><b className="mono">{fmtMoney(subtotal - disc, currency, locale)}</b></div>
          <p className="small muted">{t('الضريبة والإجمالي النهائي يحسبهما النظام عند الإرسال.', 'Tax and the final total are calculated by the system when you send.')}</p>
          <div className="row"><button className="btn primary grow" disabled={!canSend} onClick={() => void send()}>{busy ? '…' : t('إرسال للمطبخ', 'Send to kitchen')}</button><button className="btn" disabled={!canSend} onClick={() => void send(true)} title={t('احفظ الطلب دون إرساله للمطبخ', 'Save without sending to the kitchen')}>⏸ {t('تعليق', 'Park')}</button></div>
          {placed && <div className="alert ok stack" role="status"><b>{String(placed.code)} — {fmtMoney(Number(placed.data.total), currency, locale)}</b>
            <div className="row"><button className="btn sm primary" onClick={() => void pay(placed, 'cash')}>{t('دفع نقدي', 'Pay cash')}</button><button className="btn sm" onClick={() => void pay(placed, 'card')}>{t('دفع بالبطاقة', 'Pay card')}</button><button className="btn sm" onClick={() => openSplit(placed)}>{t('تقسيم الدفع', 'Split payment')}</button><button className="btn sm" onClick={() => setPlaced(null)}>{t('دفع لاحقًا', 'Pay later')}</button></div><div className="row"><button className="btn sm" onClick={() => kitchenTicket(placed)}>{t('طباعة تذكرة المطبخ', 'Print kitchen ticket')}</button><button className="btn sm" onClick={() => receipt(placed)}>{t('طباعة الإيصال', 'Print receipt')}</button></div></div>}
        </section>

        {split && <section className="card stack" role="dialog" aria-label={t('تقسيم الدفع', 'Split payment')}><h3>{t('تقسيم الدفع', 'Split payment')} — {String(split.o.code)} · {fmtMoney(Number(split.o.data.total), currency, locale)}</h3>
          <div className="row"><span className="small">{t('عدد الأشخاص', 'People')}</span>{[2, 3, 4, 5].map((n) => <button key={n} className={`btn sm${split.parts.length === n ? ' primary' : ''}`} onClick={() => openSplit(split.o, n)}>{n}</button>)}</div>
          {split.parts.map((p, i) => <div key={i} className="row"><input className="ltr" inputMode="decimal" value={p.amount} aria-label={`${t('مبلغ', 'Amount')} ${i + 1}`} onChange={(e) => setSplit({ ...split, parts: split.parts.map((x, j) => (j === i ? { ...x, amount: e.target.value } : x)) })} /><select value={p.method} onChange={(e) => setSplit({ ...split, parts: split.parts.map((x, j) => (j === i ? { ...x, method: e.target.value as 'cash' | 'card' } : x)) })}><option value="cash">{t('نقدي', 'Cash')}</option><option value="card">{t('بطاقة', 'Card')}</option></select></div>)}
          {(() => { const sum = split.parts.reduce((a, p) => a + toMinor(p.amount || '0', currency), 0); const ok = sum === Number(split.o.data.total); return <><p className={`small ${ok ? 'muted' : ''}`} role="status">{ok ? t('المجموع يطابق الإجمالي.', 'Parts match the total.') : `${t('المجموع الحالي', 'Current sum')}: ${fmtMoney(sum, currency, locale)}`}</p><div className="row"><button className="btn primary" disabled={!ok} onClick={() => void paySplit()}>{t('تسجيل الدفعات', 'Record payments')}</button><button className="btn" onClick={() => setSplit(null)}>{t('إلغاء', 'Cancel')}</button></div></>; })()}</section>}

        <section className="card stack" aria-label={t('طلبات غير مدفوعة', 'Unpaid orders')}><h3>{t('طلبات غير مدفوعة', 'Unpaid orders')}</h3>
          {!unpaid.data?.data.filter((o) => o.data.status !== 'cancelled').length ? <p className="muted small">{t('لا طلبات مفتوحة.', 'No open bills.')}</p> : unpaid.data.data.filter((o) => o.data.status !== 'cancelled').map((o) => (
            <div key={o.id} className="row between"><span><b className="mono">{o.code}</b> <span className="small muted">{typeLabel[o.data.type as OType]} · {st(o)}{o.data.channel === 'qr' ? ' · QR' : ''}</span></span><span className="row"><b className="mono">{fmtMoney(Number(o.data.total), currency, locale)}</b><button className="btn sm primary" onClick={() => void pay(o, 'cash')}>{t('نقدي', 'Cash')}</button><button className="btn sm" onClick={() => void pay(o, 'card')}>{t('بطاقة', 'Card')}</button><button className="btn sm" onClick={() => openSplit(o)}>{t('تقسيم', 'Split')}</button><button className="btn sm" aria-label={t('طباعة', 'Print')} onClick={() => receipt(o)}><Icon name="printer" size={16} /></button></span>
              {o.data.type === 'dine_in' && ['new', 'preparing', 'ready', 'served'].includes(String(o.data.status)) && <select aria-label={t('نقل لطاولة', 'Move to table')} value="" onChange={(e) => e.target.value && void moveTable(o, e.target.value)} style={{ width: 'auto' }}><option value="">{t('نقل لطاولة…', 'Move to table…')}</option>{tables.filter((x) => x.data.status === 'free').map((x) => <option key={x.id} value={x.id}>{String(x.data.number)}</option>)}</select>}
              {o.data.status === 'held' && <button className="btn sm primary" data-testid={`send-${o.code}`} onClick={() => void act(o, `/tenant/p/order/${o.id}`, { status: 'new' }, t('أُرسل للمطبخ', 'sent to the kitchen'))}><Icon name="flame" size={16} /> {t('إرسال للمطبخ', 'Send to kitchen')}</button>}
              <button className="btn sm" aria-expanded={openId === o.id} data-testid={`tools-${o.code}`} onClick={() => setOpenId(openId === o.id ? '' : o.id)}>{t('إلغاء صنف / دمج', 'Void / merge')}</button>
              {openId === o.id && <BillTools o={o} others={unpaid.data!.data.filter((x) => x.id !== o.id && x.data.status !== 'cancelled')} t={t} money={(n) => fmtMoney(n, currency, locale)}
                onVoid={(index, qty, reason) => act(o, `/tenant/restaurant/orders/${o.id}/void`, { index, qty, reason }, t('أُلغي الصنف وأعيد حساب الإجمالي', 'item voided, total updated'))}
                onMerge={(intoId) => act(o, '/tenant/restaurant/orders/merge', { fromId: o.id, intoId }, t('دُمجت الفاتورة', 'bill merged'))} />}</div>))}
        </section>
      </div>
    </>
  );
}

/** Void part of a line with a reason, or move this whole bill onto another one. The server re-checks everything and recalculates the totals. */
function BillTools({ o, others, t, money, onVoid, onMerge }: { o: Rec; others: Rec[]; t: (ar: string, en: string) => string; money: (n: number) => string; onVoid: (index: number, qty: number, reason: string) => Promise<void>; onMerge: (intoId: string) => Promise<void> }) {
  const items = (o.data.items as Item[] | undefined) ?? []; const [index, setIndex] = useState(0); const [qty, setQty] = useState(1); const [reason, setReason] = useState(''); const [into, setInto] = useState('');
  const line = items[index]; const voids = (o.data.voids as { name: string; qty: number; reason: string }[] | undefined) ?? [];
  return <div className="card flat stack" style={{ flexBasis: '100%' }} data-testid="bill-tools">
    <form className="stack" onSubmit={(e) => { e.preventDefault(); void onVoid(index, qty, reason.trim()).then(() => { setReason(''); setQty(1); }); }}>
      <b className="small">{t('إلغاء صنف بسبب', 'Void an item with a reason')}</b>
      <div className="row" style={{ flexWrap: 'wrap' }}>
        <select value={index} onChange={(e) => { setIndex(Number(e.target.value)); setQty(1); }} aria-label={t('الصنف', 'Item')}>{items.map((l, i) => <option key={i} value={i}>{l.qty} × {l.name} — {money(l.lineTotal)}</option>)}</select>
        <input type="number" min={1} max={line?.qty ?? 1} value={qty} onChange={(e) => setQty(Math.max(1, Math.min(line?.qty ?? 1, Number(e.target.value) || 1)))} aria-label={t('الكمية', 'Quantity')} style={{ width: 80 }} />
        <input required minLength={2} maxLength={200} value={reason} onChange={(e) => setReason(e.target.value)} placeholder={t('السبب (مطلوب)', 'Reason (required)')} aria-label={t('السبب', 'Reason')} />
        <button className="btn sm danger" disabled={reason.trim().length < 2}>{t('إلغاء الصنف', 'Void')}</button></div></form>
    {voids.length > 0 && <p className="small muted" style={{ margin: 0 }}>{t('أُلغي سابقًا: ', 'Voided before: ')}{voids.map((v) => `${v.qty} × ${v.name} (${v.reason})`).join('، ')}</p>}
    {others.length > 0 && <div className="row" style={{ flexWrap: 'wrap' }}><b className="small">{t('دمج هذه الفاتورة في:', 'Merge this bill into:')}</b>
      <select value={into} onChange={(e) => setInto(e.target.value)} aria-label={t('الفاتورة الهدف', 'Target bill')}><option value="">{t('اختر…', 'Choose…')}</option>{others.map((x) => <option key={x.id} value={x.id}>{x.code} — {money(Number(x.data.total))}</option>)}</select>
      <button className="btn sm" disabled={!into} onClick={() => { if (confirm(t('ستنتقل أصناف هذه الفاتورة إلى الفاتورة المختارة وتُغلق هذه. هل تريد المتابعة؟', 'This bill\'s items move to the chosen bill and this one is closed. Continue?'))) void onMerge(into); }}>{t('دمج', 'Merge')}</button></div>}
  </div>;
}
