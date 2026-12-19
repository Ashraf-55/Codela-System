'use client';
import { amountStep, minorToNumber, parseAmount } from '@codela/shared/src/money';
import Link from 'next/link';
import { useMemo, useState } from 'react';
import { ApiError, api } from '@/lib/api';
import { ErrorBox, Loading, useApp, useAsync } from '@/components/app/AppShell';
import { useI18n } from '@/components/Providers';
import { MONEY_PAGES } from '@/lib/money-pages';

interface Rec { id: string; code: string | null; data: Record<string, any>; createdAt?: string }

/** Fleet: the cash drivers collected on delivery (COD), per driver; receiving it records one handover (counted vs expected). Settled collections are final. */
export default function Cash() {
  const app = useApp(); const { locale } = useI18n(); const t = (ar: string, en: string) => (locale === 'ar' ? ar : en);
  const [status, setStatus] = useState('collected'); const [msg, setMsg] = useState<{ ok: boolean; warn?: boolean; text: string } | null>(null); const [busy, setBusy] = useState(''); const [forms, setForms] = useState<Record<string, { counted?: string; receipt?: string }>>({});
  const rows = useAsync(() => api<Rec[]>(`/tenant/p/cashCollection?pageSize=100&status=${status}&sort=createdAt&dir=desc`).then((r) => r.data), [status]);
  const drivers = useAsync(() => api<Rec[]>('/tenant/p/driver?pageSize=100').then((r) => r.data).catch(() => [] as Rec[]), []);
  const name = useMemo(() => new Map((drivers.data ?? []).map((d) => [d.id, String(d.data.name)])), [drivers.data]);
  const groups = useMemo(() => { const m = new Map<string, Rec[]>(); for (const r of rows.data ?? []) m.set(String(r.data.driverId), [...(m.get(String(r.data.driverId)) ?? []), r]); return [...m.entries()]; }, [rows.data]);
  if (!app.can('collections.read')) return <div className="alert warn" role="alert">{t('لا تملك صلاحية عرض التحصيلات.', 'You cannot view collections.')}</div>;
  if (rows.error) return <ErrorBox error={rows.error} retry={rows.reload} />; if (!rows.data) return <Loading />;
  // the driver hands over all the cash he holds at once: the counted amount is checked against the system; a difference opens a finance incident
  const handover = async (driverId: string, who: string, expected: number) => {
    const f = forms[driverId] ?? {}; const counted = f.counted === undefined ? expected : parseAmount(f.counted, app.currency);
    if (!Number.isFinite(counted) || counted < 0) return setMsg({ ok: false, text: t('اكتب المبلغ المستلم.', 'Enter the amount received.') });
    if (counted !== expected && !window.confirm(t(`المبلغ المستلم ${app.money(counted)} لا يساوي المتوقع ${app.money(expected)}. سيتم تسجيل الفرق وفتح حادثة لقسم الحسابات. متابعة؟`, `Received ${app.money(counted)} but ${app.money(expected)} was expected. The difference will be recorded and a finance incident opened. Continue?`))) return;
    setBusy(who); setMsg(null);
    try {
      const r = await api<Rec>('/tenant/p/cashHandover', { method: 'POST', body: { driverId, countedAmount: counted, ...(f.receipt ? { receiptNo: f.receipt } : {}) } });
      const d = r.data.data; setMsg(d.status === 'matched' ? { ok: true, text: t(`تم استلام عهدة ${who} (${r.data.code}) مطابقة.`, `${who}'s cash received (${r.data.code}): it matches.`) }
        : { ok: false, warn: true, text: t(`تم استلام عهدة ${who} (${r.data.code}) ${Number(d.difference) < 0 ? 'بعجز' : 'بزيادة'} ${app.money(Math.abs(Number(d.difference)))}، وفُتحت حادثة لقسم الحسابات لمتابعتها.`, `${who}'s cash received (${r.data.code}), ${app.money(Math.abs(Number(d.difference)))} ${Number(d.difference) < 0 ? 'short' : 'over'}; a finance incident was opened to follow it up.`) });
      setForms((m) => ({ ...m, [driverId]: {} }));
    } catch (e) { setMsg({ ok: false, text: (e as ApiError).message }); } finally { setBusy(''); rows.reload(); }
  };
  return (
    <>
      <div className="row between"><h1 style={{ fontSize: '1.6rem', margin: 0 }}>{t(...MONEY_PAGES['/app/cash'])}</h1>
        <div className="row" role="tablist" aria-label={t('الحالة', 'Status')}>{(['collected', 'settled'] as const).map((s) => <button key={s} role="tab" aria-selected={status === s} className={`btn sm ${status === s ? 'primary' : ''}`} onClick={() => setStatus(s)}>{s === 'collected' ? t('مع المناديب', 'With drivers') : t('تم استلامها', 'Received')}</button>)}</div></div>
      {msg && <div className={`alert ${msg.ok ? 'ok' : msg.warn ? 'warn' : 'error'}`} role="alert">{msg.text}</div>}
      {!groups.length ? <div className="card" style={{ textAlign: 'center' }}><p className="muted">{status === 'collected' ? t('لا توجد نقدية مع المناديب الآن.', 'No cash is with the drivers now.') : t('لم تُستلم أي نقدية بعد.', 'No cash received yet.')}</p></div> : groups.map(([id, list]) => { const who = name.get(id) ?? id.slice(0, 8); const total = list.reduce((a, r) => a + Number(r.data.amount ?? 0), 0); return (
        <section key={id} className="card stack"><div className="row between"><h3>{who} <span className="badge">{list.length}</span></h3><div className="row"><b className="mono">{app.money(total)}</b></div></div>
          {status === 'collected' && app.can('collections.create') && <div className="row" style={{ alignItems: 'end' }}>
            <label className="field" style={{ margin: 0 }}><span className="small">{t('المبلغ المستلم فعليًا', 'Amount received')}</span><input type="number" inputMode="decimal" min={0} step={amountStep(app.currency)} style={{ maxWidth: 160 }} value={forms[id]?.counted ?? String(minorToNumber(total, app.currency))} onChange={(e) => setForms((m) => ({ ...m, [id]: { ...m[id], counted: e.target.value } }))} /></label>
            <label className="field" style={{ margin: 0 }}><span className="small">{t('رقم الإيصال (اختياري)', 'Receipt no. (optional)')}</span><input style={{ maxWidth: 160 }} value={forms[id]?.receipt ?? ''} onChange={(e) => setForms((m) => ({ ...m, [id]: { ...m[id], receipt: e.target.value } }))} /></label>
            <button className="btn primary" disabled={busy === who} onClick={() => handover(id, who, total)}>{busy === who ? '…' : t('💵 استلام العهدة', '💵 Receive the cash')}</button></div>}
          <div className="table-wrap"><table><thead><tr><th scope="col">{t('الكود', 'Code')}</th><th scope="col">{t('المبلغ', 'Amount')}</th><th scope="col">{t('وقت التحصيل', 'Collected')}</th>{status === 'settled' && <><th scope="col">{t('وقت التسوية', 'Settled')}</th><th /></>}</tr></thead>
            <tbody>{list.map((r) => <tr key={r.id}><td className="mono">{r.code}</td><td className="mono">{app.money(Number(r.data.amount))}</td><td className="mono small">{String(r.data.collectedAt ?? '').slice(0, 16).replace('T', ' ')}</td>{status === 'settled' && <td className="mono small">{String(r.data.settledAt ?? '').slice(0, 16).replace('T', ' ')}</td>}{status === 'settled' && <td>{r.data.handoverId ? <Link className="mono small" href={`/app/e/cashHandover/${r.data.handoverId}`}>{t('التسليم', 'Handover')}</Link> : null}</td>}</tr>)}</tbody></table></div></section>); })}
    </>
  );
}
