'use client';
import { Icon } from '@/components/site2/Icon';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { api } from '@/lib/api';
import { useApp } from '@/components/app/AppShell';

/** One request, one contact (plan 7.8 / 14.2): a website request opens the next record's form already filled. The contact is found by phone or added;
 *  saving that form moves the request along on the server. Fleet: shipping request -> shipment. Build: quote / inspection / question -> quotation. */
const KINDS = {
  shipment: { endpoint: (id: string) => `/tenant/fleet/shipping-requests/${id}/convert`, icon: 'truck', ar: ['حوّل الطلب لشحنة: المرسل يتسجّل عميلًا (أو يُستخدم الموجود بنفس الموبايل) والبيانات تتعبّى لوحدها.', 'تحويل لشحنة'], en: ['Turn this request into a shipment: the sender is added as a customer (or matched by phone) and the form is filled for you.', 'Convert to shipment'] },
  quotation: { endpoint: (id: string) => `/tenant/build/quote-requests/${id}/convert`, icon: 'receipt', ar: ['جهّز عرض سعر لهذا الطلب: صاحب الطلب يُسجَّل عميلًا (أو يُستخدم الموجود بنفس الموبايل) والبيانات تُملأ تلقائيًا.', 'إعداد عرض سعر'], en: ['Prepare a quotation for this request: the requester is added as a client (or matched by phone) and the form is filled for you.', 'Prepare quotation'] },
} as const;
export function ConvertRequest({ id, to = 'shipment' }: { id: string; to?: keyof typeof KINDS }) {
  const app = useApp(); const router = useRouter(); const [busy, setBusy] = useState(false); const [err, setErr] = useState<string | null>(null); const k = KINDS[to]; const [text, label] = app.locale === 'ar' ? k.ar : k.en;
  const go = async () => { setBusy(true); setErr(null);
    try { const r = await api<{ prefill: Record<string, unknown> }>(k.endpoint(id), { method: 'POST' });
      const qs = new URLSearchParams(Object.entries(r.data.prefill).filter(([, v]) => v !== null && v !== undefined && v !== '').map(([key, v]) => [key, String(v)])); router.push(`/app/e/${to}/new?${qs}`);
    } catch (e) { setErr((e as Error).message); setBusy(false); } };
  return <div className="card flat row between"><span>{text}</span>
    <button className="btn primary" disabled={busy} onClick={() => void go()}><Icon name={k.icon} size={18} /> {label}</button>{err && <p className="error small" role="alert">{err}</p>}</div>;
}
