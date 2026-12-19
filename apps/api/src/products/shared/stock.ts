/**
 * One stock-ledger module for the products that keep stock per place (restaurant branches,
 * construction warehouses, garage branches). A ledger row is { <item>, <place>, delta, kind,
 * ...source, at }; the balance of a place is the sum of its rows. Each product keeps its own
 * ledger entity and field names; the arithmetic and the two-row transfer live here once.
 * Equivalence with the per-product code it replaced: test/stock-ledger-equivalence.test.ts.
 */
import type { HookCtx } from '../framework';

/** +1 for the movement types that add stock, -1 for every other type. */
export const stockSign = (type: unknown, plus: readonly string[]): 1 | -1 => (plus.includes(String(type)) ? 1 : -1);

/** The sum of the ledger rows that match `where` (e.g. one item at one place). */
export const ledgerSum = async (ctx: HookCtx, ledger: string, where: Record<string, unknown>): Promise<number> =>
  (await ctx.find(ledger, where)).reduce((a, r) => a + Number(r.data.delta ?? 0), 0);

/** The sums of the ledger rows that match `where`, per value of `by` (e.g. one item, per place), in first-seen order. */
export async function ledgerSumBy(ctx: HookCtx, ledger: string, where: Record<string, unknown>, by: string): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  for (const r of await ctx.find(ledger, where)) out.set(String(r.data[by]), (out.get(String(r.data[by])) ?? 0) + Number(r.data.delta ?? 0));
  return out;
}

/** A move between two places: the row out of the source, then the row into the target, both at `at`. Total stock is unchanged. */
export async function postLedgerTransfer(ctx: HookCtx, ledger: string, o: { item: Record<string, unknown>; place: string; from: unknown; to: unknown; qty: number; source: Record<string, unknown>; at: string }) {
  await ctx.create(ledger, { ...o.item, [o.place]: o.from, delta: -o.qty, kind: 'transfer_out', ...o.source, at: o.at });
  await ctx.create(ledger, { ...o.item, [o.place]: o.to, delta: o.qty, kind: 'transfer_in', ...o.source, at: o.at });
}
