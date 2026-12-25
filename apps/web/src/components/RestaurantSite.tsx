'use client';
import { Icon } from '@/components/site2/Icon';
import { useMemo, useState } from 'react';
import { ApiError, api } from '@/lib/api';
import { fmtMoney, type Locale } from '@/lib/i18n';

interface Extra { name: string; price: number }
export interface MCat { id: string; name: string; sortOrder?: number }
export interface MGroup { id: string; name: string; minSelect?: number; maxSelect?: number; options: Extra[] }
export interface MItem { id: string; name: string; categoryId: string; description?: string; price: number; image?: string; extras?: Extra[]; prepTimeMin?: number; sizes?: Extra[]; groupIds?: { groupId: string }[]; isCombo?: boolean; onlinePrice?: number | null }
interface Line { key: string; item: MItem; qty: number; extras: string[]; size?: string; mods: string[] }
const L = (locale: Locale) => (ar: string, en: string) => (locale === 'ar' ? ar : en);
const safeImg = (u?: string) => (u && (/^https:\/\//.test(u) || /^\/api\/v1\/public\/files\/[0-9a-f-]{36}$/.test(u)) ? u : undefined);
/** What the page shows as the base price: the chosen (or first) size, else the online price, else the normal price. The server prices the real order again. */
const baseOf = (i: MItem, size?: string) => (i.sizes?.length ? (i.sizes.find((z) => z.name === size) ?? i.sizes[0]).price : i.onlinePrice ?? i.price);

/** Public digital menu with extras, a cart and online ordering (takeaway / delivery). The server prices the order again from the real menu. */
export function RestaurantMenu({ cats, items, groups = [], locale, currency, site, table }: { cats: MCat[]; items: MItem[]; groups?: MGroup[]; locale: Locale; currency: string; site?: string; /** ordering from a table's QR code */ table?: { token: string; number: string } }) {
  const t = L(locale); const [cat, setCat] = useState(''); const [open, setOpen] = useState(''); const [pickExtras, setPickExtras] = useState<string[]>([]); const [pickSize, setPickSize] = useState(''); const [pickMods, setPickMods] = useState<string[]>([]); const [cart, setCart] = useState<Line[]>([]);
  const [type, setType] = useState<'takeaway' | 'delivery' | 'pickup'>('takeaway'); const [busy, setBusy] = useState(false); const [err, setErr] = useState(''); const [done, setDone] = useState<{ orderCode: string; total: number } | null>(null);
  const ordered = useMemo(() => [...cats].sort((a, b) => Number(a.sortOrder ?? 0) - Number(b.sortOrder ?? 0)), [cats]);
  const shown = ordered.filter((c) => !cat || c.id === cat);
  const groupsOf = (i: MItem) => (i.groupIds ?? []).flatMap((g) => groups.filter((x) => x.id === g.groupId));
  const unitOf = (l: Line) => baseOf(l.item, l.size) + l.extras.reduce((a, n) => a + (l.item.extras?.find((e) => e.name === n)?.price ?? 0), 0) + l.mods.reduce((a, n) => a + (groupsOf(l.item).flatMap((g) => g.options).find((o) => o.name === n)?.price ?? 0), 0);
  const total = cart.reduce((a, l) => a + unitOf(l) * l.qty, 0);
  const needsPick = (i: MItem) => !!(i.extras?.length || i.sizes?.length || groupsOf(i).length);
  const reset = () => { setOpen(''); setPickExtras([]); setPickMods([]); setPickSize(''); };
  const valid = (i: MItem) => groupsOf(i).every((g) => { const n = g.options.filter((o) => pickMods.includes(o.name)).length; return n >= Number(g.minSelect ?? 0) && n <= Number(g.maxSelect ?? 1); });
  function add(item: MItem, extras: string[], size?: string, mods: string[] = []) {
    const key = `${item.id}|${size ?? ''}|${[...extras].sort().join(',')}|${[...mods].sort().join(',')}`;
    setCart((c) => (c.some((l) => l.key === key) ? c.map((l) => (l.key === key ? { ...l, qty: Math.min(99, l.qty + 1) } : l)) : [...c, { key, item, qty: 1, extras, ...(size ? { size } : {}), mods }])); reset();
  }
  async function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault(); const f = new FormData(e.currentTarget); setBusy(true); setErr('');
    try {
      const lines = cart.map((l) => ({ itemId: l.item.id, qty: l.qty, extras: l.extras.join(', '), ...(l.size ? { size: l.size } : {}), ...(l.mods.length ? { modifiers: l.mods.join(', ') } : {}) }));
      const r = table ? await api<{ orderCode: string; total: number }>('/public/actions/tableOrder', { method: 'POST', site, body: { t: table.token, name: f.get('name') || undefined, lines } })
        : await api<{ orderCode: string; total: number }>('/public/actions/order', { method: 'POST', site, body: { type, customer: { name: f.get('name'), phone: f.get('phone') }, address: type === 'delivery' ? f.get('address') : undefined, pickupAt: type === 'pickup' ? f.get('pickupAt') : undefined, lines } });
      setDone(r.data); setCart([]);
    } catch (x) { setErr((x as ApiError).message); } finally { setBusy(false); }
  }
  return (
    <section id="menu" className="block"><div className="container stack"><h2>{t('المنيو', 'Menu')}</h2>
      <div className="row" style={{ flexWrap: 'wrap' }} role="group" aria-label={t('أقسام المنيو', 'Menu categories')}><button className={`btn sm${!cat ? ' primary' : ''}`} onClick={() => setCat('')}>{t('الكل', 'All')}</button>{ordered.map((c) => <button key={c.id} className={`btn sm${cat === c.id ? ' primary' : ''}`} aria-pressed={cat === c.id} onClick={() => setCat(c.id)}>{c.name}</button>)}</div>
      <div className="grid" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(300px, 1fr))', alignItems: 'start' }}>
        <div className="stack" style={{ gridColumn: 'span 2' }}>
          {!items.length && <p className="muted">{t('المنيو قيد التحديث.', 'The menu is being updated.')}</p>}
          {shown.map((c) => { const list = items.filter((i) => i.categoryId === c.id); if (!list.length) return null; return (
            <div key={c.id} className="stack"><h3>{c.name}</h3><div className="grid g2">{list.map((i) => { const img = safeImg(i.image); const exs = i.extras ?? []; return (
              <article key={i.id} className="card cat-card stack" style={{ textAlign: 'start' }}>
                <div className="row" style={{ alignItems: 'flex-start' }}>{img && <img src={img} alt={i.name} loading="lazy" width={84} height={84} style={{ objectFit: 'cover', borderRadius: 12 }} />}<div className="grow"><b>{i.name}</b>{i.description && <p className="small muted" style={{ margin: '4px 0' }}>{i.description}</p>}<b className="mono">{i.sizes?.length ? t('من ', 'from ') : ''}{fmtMoney(i.sizes?.length ? Math.min(...i.sizes.map((z) => z.price)) : baseOf(i), currency, locale)}</b>{i.isCombo && <span className="badge" style={{ marginInlineStart: 8 }}>{t('كومبو', 'Combo')}</span>}</div></div>
                {open === i.id && !!i.sizes?.length && <fieldset className="stack" style={{ border: 0, padding: 0 }}><legend className="small muted">{t('الحجم', 'Size')}</legend>{i.sizes.map((z) => <label key={z.name} className="row small"><input type="radio" name={`size-${i.id}`} checked={pickSize === z.name} onChange={() => setPickSize(z.name)} /> {z.name} <span className="muted">{fmtMoney(z.price, currency, locale)}</span></label>)}</fieldset>}
                {open === i.id && groupsOf(i).map((g) => { const n = g.options.filter((o) => pickMods.includes(o.name)).length; return <fieldset key={g.id} className="stack" style={{ border: 0, padding: 0 }}><legend className="small muted">{g.name} — {Number(g.minSelect ?? 0) > 0 ? t(`اختر ${g.minSelect} على الأقل`, `choose at least ${g.minSelect}`) : t('اختياري', 'optional')}{t(` (حتى ${g.maxSelect ?? 1})`, ` (up to ${g.maxSelect ?? 1})`)}</legend>{g.options.map((o) => <label key={o.name} className="row small"><input type="checkbox" checked={pickMods.includes(o.name)} disabled={!pickMods.includes(o.name) && n >= Number(g.maxSelect ?? 1)} onChange={(ev) => setPickMods((p) => (ev.target.checked ? [...p, o.name] : p.filter((x) => x !== o.name)))} /> {o.name} {o.price ? <span className="muted">+{fmtMoney(o.price, currency, locale)}</span> : null}</label>)}</fieldset>; })}
                {open === i.id && exs.length > 0 && <div className="stack">{exs.map((x) => <label key={x.name} className="row small"><input type="checkbox" checked={pickExtras.includes(x.name)} onChange={(ev) => setPickExtras((p) => (ev.target.checked ? [...p, x.name] : p.filter((n) => n !== x.name)))} /> {x.name} <span className="muted">+{fmtMoney(x.price, currency, locale)}</span></label>)}</div>}
                <div className="row">{open === i.id ? <><button className="btn sm primary" disabled={!valid(i)} onClick={() => add(i, pickExtras, pickSize || undefined, pickMods)}>{t('أضف للسلة', 'Add to cart')}</button><button className="btn sm" onClick={reset}>{t('إلغاء', 'Cancel')}</button></> : <button className="btn sm primary" onClick={() => (needsPick(i) ? (setOpen(i.id), setPickExtras([]), setPickMods([]), setPickSize(i.sizes?.[0]?.name ?? '')) : add(i, []))}>{needsPick(i) ? t('اختر الحجم والإضافات', 'Customise') : t('أضف للسلة', 'Add to cart')}</button>}</div>
              </article>); })}</div></div>); })}
        </div>
        <aside className="card stack" aria-label={t('سلة الطلب', 'Your order')} style={{ position: 'sticky', top: 88 }}><h3>{t('طلبك', 'Your order')}</h3>
          {done && <div className="alert ok stack" role="status"><b>{t('تم استلام طلبك ✔', 'Order received ✔')}</b><span>{t('رقم الطلب', 'Order code')}: <b className="mono">{done.orderCode}</b></span><span>{t('الإجمالي (شامل الضريبة)', 'Total (incl. tax)')}: <b>{fmtMoney(done.total, currency, locale)}</b></span><span className="small">{table ? t(`سيؤكد النادل طلبك لطاولة ${table.number} خلال لحظات.`, `A waiter will confirm your order for table ${table.number} in a moment.`) : t('تابع طلبك برقمك وهاتفك من قسم التتبع.', 'Track it with the code and your phone number.')}</span></div>}
          {!cart.length ? <p className="muted small">{t('السلة فارغة.', 'Your cart is empty.')}</p> : <>
            {cart.map((l) => <div key={l.key} className="stack" style={{ gap: 2 }}><div className="row between"><b>{l.item.name}</b><span className="mono small">{fmtMoney(unitOf(l) * l.qty, currency, locale)}</span></div>{(!!l.size || !!l.extras.length || !!l.mods.length) && <span className="small muted">{[l.size, ...l.extras, ...l.mods].filter(Boolean).join(' · ')}</span>}
              <div className="row"><button className="btn sm" aria-label="−" onClick={() => setCart((c) => c.flatMap((x) => (x.key !== l.key ? [x] : x.qty > 1 ? [{ ...x, qty: x.qty - 1 }] : [])))}>−</button><b className="mono">{l.qty}</b><button className="btn sm" aria-label="+" onClick={() => setCart((c) => c.map((x) => (x.key === l.key ? { ...x, qty: Math.min(99, x.qty + 1) } : x)))}>+</button></div></div>)}
            <div className="row between"><span>{t('المجموع قبل الضريبة', 'Subtotal')}</span><b className="mono">{fmtMoney(total, currency, locale)}</b></div>
            <form className="stack" onSubmit={submit}>
              {table ? <><p className="small" style={{ margin: 0 }}><Icon name="utensils" size={16} /> {t(`الطلب لطاولة ${table.number}`, `Ordering for table ${table.number}`)}</p><label className="field">{t('اسمك (اختياري)', 'Your name (optional)')}<input name="name" maxLength={80} autoComplete="name" /></label></> : <>
              <div className="row" role="group" aria-label={t('نوع الطلب', 'Order type')}>{([['takeaway', t('استلام الآن', 'Pick up now')], ['pickup', t('استلام بموعد', 'Pick up later')], ['delivery', t('توصيل', 'Delivery')]] as const).map(([k, label]) => <button key={k} type="button" className={`btn sm${type === k ? ' primary' : ''}`} aria-pressed={type === k} onClick={() => setType(k)}>{label}</button>)}</div>
              <label className="field">{t('الاسم', 'Name')} *<input name="name" required minLength={2} autoComplete="name" /></label><label className="field">{t('الهاتف', 'Phone')} *<input name="phone" required type="tel" className="ltr" autoComplete="tel" /></label>
              {type === 'pickup' && <label className="field">{t('موعد الاستلام', 'Pickup time')} *<input name="pickupAt" type="time" required className="ltr" /></label>}</>}
              {type === 'delivery' && <label className="field">{t('العنوان', 'Address')} *<input name="address" required minLength={3} autoComplete="street-address" /></label>}
              <p className="small muted">{table ? t('الدفع عند الطاولة. الضريبة تُضاف تلقائيًا.', 'Pay at the table. Tax is added automatically.') : t('الدفع عند الاستلام. الضريبة تُضاف تلقائيًا.', 'Pay on receipt. Tax is added automatically.')}</p>
              <button className="btn primary" disabled={busy}>{busy ? '…' : t('تأكيد الطلب', 'Place order')}</button></form></>}
          {err && <div className="alert error" role="alert">{err}</div>}
        </aside>
      </div></div></section>
  );
}
