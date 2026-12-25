import type { Db } from '@codela/db';
import type { ProductDef } from './framework';
import { sumByBetween } from './store';
import { repoFor } from './repo';

// Forecasts and anomalies for EVERY product, worked out from the records it already keeps (nothing is stored). Plain,
// explainable arithmetic: every answer carries its sources and assumptions so a person can check it.

type Src = { entity: string; date: string };
const INCOME: Src[] = [{ entity: 'payment', date: 'paidAt' }, { entity: 'feePayment', date: 'paidAt' }, { entity: 'installmentPayment', date: 'paidOn' }, { entity: 'orderPayment', date: 'createdAt' }, { entity: 'salePayment', date: 'createdAt' }];
const SPEND: Src[] = ['expense', 'fleetExpense', 'centerExpense'].map((entity) => ({ entity, date: 'date' }));
const STOCK = [['product', 'stockMovement', 'productId'], ['sparePart', 'partMovement', 'partId'], ['ingredient', 'ingredientMovement', 'ingredientId'], ['medication', 'medicationMovement', 'medicationId'], ['material', 'materialMovement', 'materialId']] as const;
const MONTHS = 6, USAGE_DAYS = 90, DAY = 86_400_000, MAX = 20_000;

/** A payment with no business date of its own is dated by when it was recorded (the column, not the JSON). */
export const sourcesOf = (p: ProductDef) => {
  const has = (k: string) => p.entities.some((e) => e.key === k);
  const stock = STOCK.filter(([i, m]) => has(i) && has(m));
  return { income: INCOME.filter((s) => has(s.entity)), spend: SPEND.filter((s) => has(s.entity)), stock };
};

/** Least-squares trend one step past the series, never below zero. */
export function nextValue(y: number[]): number {
  const n = y.length, mx = (n - 1) / 2, my = y.reduce((a, b) => a + b, 0) / n;
  const den = y.reduce((a, _v, i) => a + (i - mx) ** 2, 0);
  const slope = den ? y.reduce((a, v, i) => a + (i - mx) * (v - my), 0) / den : 0;
  return Math.max(0, Math.round(my + slope * (n - mx)));
}
/** The last month against the ones before it: flagged when it is over 50% away from their average. Needs 3 earlier months with data. */
export function unusual(y: number[]): { average: number; changePct: number } | null {
  const before = y.slice(0, -1).filter((v) => v > 0); if (before.length < 3) return null;
  const average = Math.round(before.reduce((a, b) => a + b, 0) / before.length);
  const changePct = Math.round(((y[y.length - 1]! - average) * 100) / average);
  return Math.abs(changePct) > 50 ? { average, changePct } : null;
}

export async function outlook(db: Db, tenantId: string, p: ProductDef, today: string, now = Date.now()) {
  const src = sourcesOf(p); const repo = repoFor(db, tenantId); const def = (k: string) => p.entities.find((e) => e.key === k)!;
  // complete calendar months only: a half-finished month would look like a drop
  const first = (back: number) => new Date(Date.UTC(Number(today.slice(0, 4)), Number(today.slice(5, 7)) - 1 - back, 1)).toISOString().slice(0, 10);
  const months = Array.from({ length: MONTHS }, (_, i) => ({ month: first(MONTHS - i).slice(0, 7), from: first(MONTHS - i), to: first(MONTHS - i - 1) }));
  let truncated = false;
  const series = async (list: Src[]) => {
    const total = months.map(() => 0);
    for (const s of list) {
      if (s.date === 'createdAt') {
        const rows = await repo.each(def(s.entity), {}, MAX); truncated ||= rows.length >= MAX;
        for (const r of rows) { const i = months.findIndex((m) => r.createdAt.slice(0, 7) === m.month); if (i >= 0) total[i]! += Number(r.data.amount ?? 0); }
      } else for (const [i, m] of months.entries()) {
        const g = await sumByBetween(db, tenantId, { entity: s.entity, sum: 'amount', by: 'method', dateField: s.date, from: m.from, dayAfterTo: m.to });
        total[i]! += g.reduce((a, x) => a + Number(x.total), 0);
      }
    }
    return total;
  };
  const income = await series(src.income), spend = await series(src.spend);
  // months before the business started recording are not zeros: start the trend at the first month with anything in it
  const start = months.findIndex((_, i) => income[i]! > 0 || spend[i]! > 0);
  const used = start < 0 ? 0 : MONTHS - start;
  const forecast = used >= 3 ? { income: nextValue(income.slice(start)), spend: nextValue(spend.slice(start)), basedOnMonths: used } : null;
  const anomalies = ([['income', income], ['spend', spend]] as const).flatMap(([kind, y]) => { const u = start < 0 ? null : unusual(y.slice(start)); return u ? [{ kind, month: months[MONTHS - 1]!.month, value: y[MONTHS - 1]!, ...u }] : []; });

  const since = new Date(now - USAGE_DAYS * DAY).toISOString();
  const restock: { item: string; name: string; inStock: number; dailyUse: number; daysLeft: number }[] = [];
  for (const [itemKey, moveKey, ref] of src.stock) {
    const items = await repo.each(def(itemKey), {}, 5_000); const moves = await repo.each(def(moveKey), {}, MAX); truncated ||= moves.length >= MAX || items.length >= 5_000;
    const out = new Map<string, number>();
    for (const m of moves) if (m.createdAt >= since && ['out', 'consume'].includes(String(m.data.type))) out.set(String(m.data[ref]), (out.get(String(m.data[ref])) ?? 0) + Number(m.data.qty ?? 0));
    for (const it of items) {
      const dailyUse = (out.get(it.id) ?? 0) / USAGE_DAYS; if (dailyUse <= 0) continue;
      const inStock = Number(it.data.stock ?? 0); const daysLeft = Math.max(0, Math.floor(inStock / dailyUse));
      if (daysLeft <= 30) restock.push({ item: itemKey, name: String(it.data.name ?? it.id), inStock, dailyUse: Math.round(dailyUse * 100) / 100, daysLeft });
    }
  }
  restock.sort((a, b) => a.daysLeft - b.daysLeft);
  return {
    months: months.map((m, i) => ({ month: m.month, income: income[i]!, spend: spend[i]!, net: income[i]! - spend[i]! })),
    forecast, anomalies, restock: restock.slice(0, 20), truncated,
    sources: [...src.income, ...src.spend].map((s) => s.entity).concat(src.stock.map((s) => s[1])),
    assumptions: ['cash basis: money recorded as received and as spent, not invoices', `linear trend over up to ${MONTHS} complete months`, `daily use = stock taken out over the last ${USAGE_DAYS} days`],
  };
}
