/** A row of numbered steps (done ✓ / current / later), used wherever a record moves through fixed stages: store orders, merchant settlements… */
export interface Step { key: string; label: string; sub?: string; state: 'done' | 'now' | 'todo' }
export function Steps({ steps, label }: { steps: Step[]; label: string }) {
  return (
    <ol className="route" aria-label={label}>
      {steps.map((s, i) => <li key={s.key} className={`route-stop ${s.state === 'todo' ? '' : s.state}`} aria-current={s.state === 'now' ? 'step' : undefined}><span className="route-dot">{s.state === 'done' ? '✓' : i + 1}</span><span><b>{s.label}</b>{s.sub && <small className="muted">{s.sub}</small>}</span></li>)}
    </ol>
  );
}
/** Store order stages (plan 14.1). Cash on delivery skips the payment steps; cancelled / returned are shown apart. */
const ORDER_STEPS = { manual: ['pending', 'awaiting_payment', 'paid', 'processing', 'shipped', 'delivered'], cod: ['pending', 'confirmed', 'processing', 'shipped', 'delivered'] };
const ORDER_LABEL: Record<string, [string, string]> = { pending: ['جديد', 'New'], awaiting_payment: ['بانتظار الدفع', 'Awaiting payment'], paid: ['مدفوع', 'Paid'], confirmed: ['مؤكد', 'Confirmed'], processing: ['تجهيز', 'Preparing'], shipped: ['شحن', 'Shipped'], delivered: ['تسليم', 'Delivered'] };
export function orderSteps(status: string, manual: boolean, ar: boolean): Step[] {
  const keys = manual || ['awaiting_payment', 'paid'].includes(status) ? ORDER_STEPS.manual : ORDER_STEPS.cod; const at = keys.indexOf(status);
  return keys.map((k, i) => ({ key: k, label: ORDER_LABEL[k][ar ? 0 : 1], state: at < 0 ? 'todo' : i < at || (i === at && status === 'delivered') ? 'done' : i === at ? 'now' : 'todo' }));
}
