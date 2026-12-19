'use client';
import { intlTag } from '@codela/shared/src/locales';
import { useEffect, useRef, useState, type ReactNode } from 'react';

const reduced = () => typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

/** Sections fade/slide in once as they scroll into view (transform + opacity only). Without JavaScript, or with "reduce motion", everything is simply visible. */
export function RevealRoot() {
  useEffect(() => {
    if (reduced() || !('IntersectionObserver' in window)) return;
    // measured after the first paint (H-4 stage 2): the page paints first, then the sections below the fold are set up off the critical path
    let io: IntersectionObserver | null = null; let idle = 0; let tmo = 0; let dead = false;
    const run = () => {
      if (dead) return;
      const els = [...document.querySelectorAll<HTMLElement>('.tsite[data-dv="2"] .reveal')];
      const later = els.filter((el) => { const r = el.getBoundingClientRect(); if (r.top < window.innerHeight * 0.95) { el.classList.add('in'); return false; } return true; });
      io = new IntersectionObserver((entries) => { for (const e of entries) if (e.isIntersecting) { e.target.classList.add('in'); io?.unobserve(e.target); } }, { rootMargin: '0px 0px -8% 0px', threshold: 0.05 });
      document.documentElement.setAttribute('data-rv', '1'); // after the visible sections are marked, so nothing already on screen moves
      later.forEach((el) => io!.observe(el));
    };
    const raf = requestAnimationFrame(() => { if ('requestIdleCallback' in window) idle = window.requestIdleCallback(run, { timeout: 500 }); else tmo = setTimeout(run, 1) as unknown as number; });
    return () => { dead = true; cancelAnimationFrame(raf); if (idle) window.cancelIdleCallback(idle); clearTimeout(tmo); io?.disconnect(); document.documentElement.removeAttribute('data-rv'); };
  }, []);
  return null;
}

/** A real number that counts up when first seen (never an invented figure: the caller passes a count from the business's own data). */
export function CountUp({ value, locale }: { value: number; locale: 'ar' | 'en' }) {
  const [n, setN] = useState(value); const ref = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    const el = ref.current; if (!el || reduced() || !('IntersectionObserver' in window) || value < 2) return;
    let raf = 0; // the real number stays as rendered until it is on screen; only then does it count up from 0
    const io = new IntersectionObserver(([e]) => { if (!e.isIntersecting) return; io.disconnect(); setN(0); const t0 = performance.now(); const tick = (t: number) => { const k = Math.min(1, (t - t0) / 900); setN(Math.round(value * (1 - Math.pow(1 - k, 3)))); if (k < 1) raf = requestAnimationFrame(tick); }; raf = requestAnimationFrame(tick); });
    io.observe(el); return () => { io.disconnect(); cancelAnimationFrame(raf); };
  }, [value]);
  return <span ref={ref}>{n.toLocaleString(intlTag(locale))}</span>;
}

export function Reveal({ children, delay = 0, className = '' }: { children: ReactNode; delay?: number; className?: string }) {
  return <div className={`reveal ${className}`} style={delay ? { transitionDelay: `${delay}ms` } : undefined}>{children}</div>;
}
