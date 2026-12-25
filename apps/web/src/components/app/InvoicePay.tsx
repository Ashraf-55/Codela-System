'use client';
import { Icon } from '@/components/site2/Icon';
import { amountStep, minorToNumber, parseAmount } from '@codela/shared/src/money';
import Link from 'next/link';
import { useState } from 'react';
import { ApiError, api } from '@/lib/api';
import { enumLabel } from '@/lib/i18n';
import { useApp, useAsync, type Rec } from './AppShell';

const OPEN = ['issued', 'partially_paid'];
/** One invoice screen: what is due, the payments already taken (each with its receipt), and taking the next payment, in place.
 *  Same rules as anywhere else: the server checks the amount against what is left and updates the invoice status. */
export function InvoicePay({ invoice, onChanged }: { invoice: Rec; onChanged: () => void }) {
  const app = useApp(); const t = (ar: string, en: string) => (app.locale === 'ar' ? ar : en);
  const payDef = app.entity('payment'); const methods: string[] = (payDef?.fields.method?.values ?? ['cash']).filter((m: string) => !['insurance', 'settlement'].includes(m)); // insurance is paid through its claim, a courier settlement through the settlement screen
  const pays = useAsync(() => api<Rec[]>(`/tenant/p/payment?invoiceId=${invoice.id}&pageSize=50`), [invoice.id, invoice.data.paidAmount]);
  // audit M-4 (Business): a mistaken payment is reversed by a reversal entry (approve permission, with a reason), never edited or deleted
  const revDef = app.entity('paymentReversal'); const revs = useAsync(() => (revDef ? api<Rec[]>(`/tenant/p/paymentReversal?invoiceId=${invoice.id}&pageSize=50`) : Promise.resolve(null)), [invoice.id, invoice.data.paidAmount, !!revDef]);
  const reversed = new Set((revs.data?.data ?? []).map((r) => String(r.data.paymentId)));
  const total = Number(invoice.data.total ?? 0); const paid = Number(invoice.data.paidAmount ?? 0); const due = Math.max(0, total - paid);
  const [amount, setAmount] = useState(''); const [method, setMethod] = useState(methods[0]); const [busy, setBusy] = useState(false); const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const open = OPEN.includes(String(invoice.data.status)) && due > 0;
  async function pay() {
    setBusy(true); setMsg(null);
    try { await api('/tenant/p/payment', { method: 'POST', body: { invoiceId: invoice.id, amount: amount ? parseAmount(amount, app.currency) : due, method } }); setAmount(''); setMsg({ ok: true, text: t('تم تسجيل الدفعة.', 'Payment recorded.') }); onChanged(); }
    catch (e) { setMsg({ ok: false, text: (e as ApiError).message }); } finally { setBusy(false); }
  }
  return (
    <section className="card stack" aria-labelledby="inv-pay">
      <h3 id="inv-pay" style={{ margin: 0 }}><Icon name="card" size={16} /> {t('الدفع', 'Payment')}</h3>
      <div className="grid g3">
        <div className="card flat"><span className="small muted">{t('الإجمالي', 'Total')}</span><b className="mono" style={{ display: 'block', fontSize: '1.2rem' }}>{app.money(total)}</b></div>
        <div className="card flat"><span className="small muted">{t('المدفوع', 'Paid')}</span><b className="mono" style={{ display: 'block', fontSize: '1.2rem' }}>{app.money(paid)}</b></div>
        <div className="card flat"><span className="small muted">{t('المتبقي', 'Left to pay')}</span><b className="mono" style={{ display: 'block', fontSize: '1.2rem', color: due > 0 ? 'var(--color-warn, #b45309)' : 'var(--color-ok, #15803d)' }}>{app.money(due)}</b></div>
      </div>
      {total > 0 && <div className="bar" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round((paid / total) * 100)} aria-label={t('نسبة السداد', 'Paid share')}><i style={{ width: `${Math.min(100, (paid / total) * 100)}%` }} /></div>}
      {msg && <div className={`alert ${msg.ok ? 'ok' : 'error'}`} role={msg.ok ? 'status' : 'alert'}>{msg.text}</div>}
      {invoice.data.status === 'draft' && <p className="small muted" style={{ margin: 0 }}>{t('أصدر الفاتورة أولًا (زر «صادرة» بالأعلى) ثم سجّل الدفع هنا.', 'Issue the invoice first (the “Issued” button above), then take the payment here.')}</p>}
      {open && payDef?.canCreate && <div className="row" style={{ alignItems: 'end' }}>
        <label className="stack small">{t('المبلغ', 'Amount')}<input type="number" min={0} step={amountStep(app.currency)} inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} placeholder={String(minorToNumber(due, app.currency))} style={{ width: 140 }} /></label>
        <label className="stack small">{t('طريقة الدفع', 'Method')}<select value={method} onChange={(e) => setMethod(e.target.value)} style={{ width: 'auto' }}>{methods.map((m) => <option key={m} value={m}>{enumLabel(m, app.locale, payDef?.fields.method)}</option>)}</select></label>
        <button className="btn primary" disabled={busy || (amount !== '' && !(Number(amount) > 0))} onClick={pay}>{busy ? '…' : amount ? t('سجّل الدفعة', 'Record payment') : t('ادفع المتبقي', 'Pay what is left')}</button></div>}
      {pays.data && pays.data.data.length > 0 && <div className="table-wrap"><table><thead><tr><th>{t('الإيصال', 'Receipt')}</th><th>{t('التاريخ', 'Date')}</th><th>{t('الطريقة', 'Method')}</th><th>{t('المبلغ', 'Amount')}</th>{revDef && <th>{t('تصحيح', 'Correction')}</th>}</tr></thead>
        <tbody>{pays.data.data.map((p) => <tr key={p.id}><td><Link href={`/app/e/payment/${p.id}`} className="mono">{p.code ?? '—'}</Link></td><td className="mono">{String(p.data.paidAt ?? p.createdAt).slice(0, 10)}</td><td>{enumLabel(String(p.data.method), app.locale, payDef?.fields.method)}</td><td className="mono">{app.money(p.data.amount)}</td>{revDef && <td>{reversed.has(p.id) ? <span className="badge">{t('معكوسة', 'Reversed')}</span> : revDef.canCreate ? <Link className="btn sm" href={`/app/e/paymentReversal/new?paymentId=${p.id}`}>{t('عكس الدفعة', 'Reverse payment')}</Link> : null}</td>}</tr>)}</tbody></table></div>}
    </section>
  );
}
