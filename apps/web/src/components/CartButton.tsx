'use client';
import { Icon } from '@/components/site2/Icon';
import { useEffect, useState } from 'react';

/** Header cart button of the store (plan 6.2: the cart is always visible). It shows the count the store page announces and opens the cart drawer. */
export function CartButton({ label, storeKey }: { label: string; storeKey: string }) {
  const [n, setN] = useState(0);
  useEffect(() => {
    try { const c = JSON.parse(localStorage.getItem(storeKey) ?? '[]'); if (Array.isArray(c)) setN(c.reduce((a: number, l: { qty?: number }) => a + (Number(l?.qty) || 0), 0)); } catch { /* ignore */ }
    const on = (e: Event) => setN(Number((e as CustomEvent).detail) || 0); window.addEventListener('codela:cart-count', on); return () => window.removeEventListener('codela:cart-count', on);
  }, [storeKey]);
  return <button type="button" className="cta cart-btn" onClick={() => window.dispatchEvent(new Event('codela:open-cart'))} aria-label={`${label} (${n})`}><Icon name="cart" size={16} /> {label}{n > 0 && <span className="cart-count" aria-hidden="true">{n}</span>}</button>;
}
