'use client';
import { useState, type ReactNode } from 'react';

export const ymd = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

/** One month grid (used by the projects page for task due dates and by production & marketing for the publishing calendar). `items` are grouped by their `date` (YYYY-MM-DD). */
export function MonthCalendar<T extends { id: string }>({ items, dateOf, render, locale, max = 3, onDayClick }: { items: T[]; dateOf: (x: T) => string | undefined; render: (x: T) => ReactNode; locale: 'ar' | 'en'; max?: number; onDayClick?: (day: string) => void }) {
  const [month, setMonth] = useState(() => { const n = new Date(); return new Date(n.getFullYear(), n.getMonth(), 1); });
  const days = new Date(month.getFullYear(), month.getMonth() + 1, 0).getDate(); const lead = month.getDay(); const today = ymd(new Date());
  const byDay = new Map<string, T[]>(); for (const x of items) { const d = dateOf(x); if (d) byDay.set(d, [...(byDay.get(d) ?? []), x]); }
  const names = Array.from({ length: 7 }, (_, i) => new Date(2024, 0, 7 + i).toLocaleDateString(locale === 'ar' ? 'ar-EG' : 'en-US', { weekday: 'short' })); // 7 Jan 2024 is a Sunday
  return (
    <section className="card cal" aria-label={month.toLocaleDateString(locale === 'ar' ? 'ar-EG' : 'en-US', { month: 'long', year: 'numeric' })}>
      <div className="row between">
        <button className="btn sm" aria-label={locale === 'ar' ? 'الشهر السابق' : 'Previous month'} onClick={() => setMonth(new Date(month.getFullYear(), month.getMonth() - 1, 1))}>{locale === 'ar' ? '›' : '‹'}</button>
        <b>{month.toLocaleDateString(locale === 'ar' ? 'ar-EG' : 'en-US', { month: 'long', year: 'numeric' })}</b>
        <button className="btn sm" aria-label={locale === 'ar' ? 'الشهر التالي' : 'Next month'} onClick={() => setMonth(new Date(month.getFullYear(), month.getMonth() + 1, 1))}>{locale === 'ar' ? '‹' : '›'}</button>
      </div>
      <div className="cal-grid">
        {names.map((n) => <div key={n} className="cal-head">{n}</div>)}
        {Array.from({ length: lead }).map((_, i) => <div key={`b${i}`} />)}
        {Array.from({ length: days }).map((_, i) => { const day = ymd(new Date(month.getFullYear(), month.getMonth(), i + 1)); const here = byDay.get(day) ?? []; return (
          <div key={day} className={`cal-day${day === today ? ' today' : ''}${onDayClick ? ' clickable' : ''}`} onClick={onDayClick ? () => onDayClick(day) : undefined}>
            <div className="cal-num">{(i + 1).toLocaleString(locale === 'ar' ? 'ar-EG' : 'en-US')}</div>
            {here.slice(0, max).map((x) => <div key={x.id}>{render(x)}</div>)}{here.length > max && <div className="muted small">+{here.length - max}</div>}
          </div>); })}
      </div>
    </section>
  );
}
