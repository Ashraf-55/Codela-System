// Shared by the instalment schedule route (realestate.ts) and the price quote (realestate-more.ts): one copy of the date and split rules.
/** Same day number n months later; a 31st falls on the last day of a shorter month (never rolls into the next month). */
export function addMonths(d: string, n: number): string {
  const [y, m, day] = d.split('-').map(Number); const t = (m - 1) + n; const yy = y + Math.floor(t / 12); const mm = ((t % 12) + 12) % 12;
  const last = new Date(Date.UTC(yy, mm + 1, 0)).getUTCDate();
  return `${String(yy).padStart(4, '0')}-${String(mm + 1).padStart(2, '0')}-${String(Math.min(day, last)).padStart(2, '0')}`;
}
/** Split `total` into `n` parts in minor units; the first parts are equal and the last one absorbs the remainder, so the parts always add up exactly. */
export function splitAmount(total: number, n: number): number[] { const base = Math.floor(total / n); return Array.from({ length: n }, (_, i) => (i === n - 1 ? total - base * (n - 1) : base)); }
