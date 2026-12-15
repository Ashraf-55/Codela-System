'use client';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { api } from '@/lib/api';
import { useApp } from '@/components/app/AppShell';

// Fleet (plan 7.8: one contact and one shipping request): a web request opens the shipment form already filled; saving it marks the request converted.
export function ConvertRequest({ id }: { id: string }) {
  const app = useApp(); const router = useRouter(); const [busy, setBusy] = useState(false); const [err, setErr] = useState<string | null>(null); const ar = app.locale === 'ar';
  const go = async () => { setBusy(true); setErr(null);
    try { const r = await api<{ prefill: Record<string, unknown> }>(`/tenant/fleet/shipping-requests/${id}/convert`, { method: 'POST' });
      const qs = new URLSearchParams(Object.entries(r.data.prefill).filter(([, v]) => v !== null && v !== undefined && v !== '').map(([k, v]) => [k, String(v)])); router.push(`/app/e/shipment/new?${qs}`);
    } catch (e) { setErr((e as Error).message); setBusy(false); } };
  return <div className="card flat row between"><span>{ar ? 'حوّل الطلب لشحنة: المرسل يتسجّل عميلًا (أو يُستخدم الموجود بنفس الموبايل) والبيانات تتعبّى لوحدها.' : 'Turn this request into a shipment: the sender is added as a customer (or matched by phone) and the form is filled for you.'}</span>
    <button className="btn primary" disabled={busy} onClick={() => void go()}>🚚 {ar ? 'تحويل لشحنة' : 'Convert to shipment'}</button>{err && <p className="error small" role="alert">{err}</p>}</div>;
}
