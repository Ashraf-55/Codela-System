'use client';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { api } from '@/lib/api';
import { useApp } from '@/components/app/AppShell';

type D = Record<string, unknown>;
const STEPS = [['preparedBy', 'أعدّها', 'Prepared'], ['reviewedBy', 'راجعها المحاسب', 'Reviewed'], ['approvedBy', 'اعتمدتها الإدارة', 'Approved'], ['paidBy', 'اتصرفت', 'Paid']] as const;

/** Fleet merchant settlement (plan 14.3): the sum in one line, who did each of the four steps, and the only correction there is — a reversing settlement. */
export function Settlement({ id, data }: { id: string; data: D }) {
  const app = useApp(); const router = useRouter(); const ar = app.locale === 'ar'; const [err, setErr] = useState<string | null>(null); const [busy, setBusy] = useState(false);
  const n = (k: string) => Number(data[k] ?? 0); const reversal = !!data.reversalOf;
  const terms = [['codTotal', 'التحصيل المطابق', 'Matched cash', ''], ['feesTotal', 'رسوم الشحن', 'Shipping fees', '−'], ['returnsTotal', 'رسوم المرتجعات', 'Return fees', '−']] as const;
  const reverse = async () => {
    if (!window.confirm(ar ? 'سيتم إنشاء تسوية عكسية تمر بنفس المراجعة والاعتماد، وعند صرفها ترجع الرسوم مفتوحة والنقدية متاحة لتسوية جديدة. متابعة؟' : 'A reversing settlement will be created; it goes through the same review and approval, and once paid the fees reopen and the cash is free for a new settlement. Continue?')) return;
    setBusy(true); setErr(null);
    try { const r = await api<{ id: string }>('/tenant/p/merchantSettlement', { method: 'POST', body: { customerId: data.customerId, reversalOf: id } }); router.push(`/app/e/merchantSettlement/${r.data.id}`); }
    catch (e) { setErr((e as Error).message); setBusy(false); }
  };
  const done = STEPS.filter(([k]) => data[k]).length;
  return (
    <div className="card stack">
      {reversal && <div className="alert warn" role="note">{ar ? '↩️ تسوية عكسية: عند صرفها تُلغى آثار التسوية الأصلية بقيد عكسي، ولا يُحذف شيء.' : '↩️ Reversing settlement: once paid it undoes the original by reversing entries; nothing is deleted.'}</div>}
      <div className="sum-eq" aria-label={ar ? 'حساب المستحق' : 'How the amount is worked out'}>
        {terms.map(([k, a, e, op]) => <div key={k} className="sum-term">{op && <b className="sum-op" aria-hidden>{op}</b>}<span><small className="muted">{ar ? a : e}</small><b className="mono">{app.money(Math.abs(n(k)))}</b></span></div>)}
        <div className="sum-term total"><b className="sum-op" aria-hidden>=</b><span><small>{reversal ? (ar ? 'يُسترد من التاجر' : 'Back from the merchant') : (ar ? 'صافي المستحق للتاجر' : 'Net due to the merchant')}</small><b className="mono">{app.money(Math.abs(n('payable')))}</b></span></div>
      </div>
      <ol className="route" aria-label={ar ? 'خطوات الاعتماد' : 'Approval steps'}>
        {STEPS.map(([k, a, e], i) => <li key={k} className={`route-stop ${data[k] ? 'done' : i === done && !['rejected', 'cancelled'].includes(String(data.status)) ? 'now' : ''}`}><span className="route-dot">{data[k] ? '✓' : i + 1}</span><span><b>{ar ? a : e}</b><small className="muted">{String(data[k] ?? '—')}</small></span></li>)}
      </ol>
      {data.status === 'paid' && !reversal && app.entity('merchantSettlement')?.canCreate && <div className="row between"><span className="muted small">{ar ? 'التسوية المصروفة لا تُعدّل. التصحيح يكون بتسوية عكسية فقط.' : 'A paid settlement is never edited: it is corrected by a reversing settlement only.'}</span><button className="btn" disabled={busy} onClick={() => void reverse()}>↩️ {ar ? 'قيد عكسي' : 'Reverse'}</button></div>}
      {err && <p className="error small" role="alert">{err}</p>}
    </div>
  );
}
