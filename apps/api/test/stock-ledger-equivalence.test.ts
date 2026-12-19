/**
 * A-2 equivalence: the shared stock-ledger module gives exactly the balances and ledger rows the
 * per-product code gave. The "old" functions below are copied verbatim from restaurant-ext.ts,
 * construction.ts and automotive-ext.ts as they were before the unification, and are run on the
 * same random ledgers as the shared functions. (The products' own API tests cover the same
 * balances end to end and stay green.)
 */
import { describe, expect, it } from 'vitest';
import type { HookCtx, RecordRow } from '../src/products/framework';
import { ledgerSum, ledgerSumBy, postLedgerTransfer, stockSign } from '../src/products/shared/stock';

function fakeCtx(rows: { entity: string; data: Record<string, unknown> }[]): HookCtx & { created: { entity: string; data: Record<string, unknown> }[] } {
  const created: { entity: string; data: Record<string, unknown> }[] = [];
  const row = (r: { entity: string; data: Record<string, unknown> }, i: number) => ({ id: `r${i}`, entityType: r.entity, data: r.data } as unknown as RecordRow);
  return {
    created, db: undefined as never, tenantId: 't', userId: 'u', now: new Date('2026-12-19T10:00:00Z'),
    find: async (entity, where = {}) => rows.map(row).filter((r) => r.entityType === entity && Object.entries(where).every(([k, v]) => r.data[k] === v)),
    create: async (entity, data) => { created.push({ entity, data }); rows.push({ entity, data }); return row({ entity, data }, rows.length); },
    get: async () => undefined, createFull: async () => { throw new Error('unused'); }, byCode: async () => undefined, patch: async () => { throw new Error('unused'); }, remove: async () => undefined,
    fail: (s, c, m) => { throw new Error(`${s} ${c} ${m}`); },
  };
}

let seed = 7; const rnd = (n: number) => { seed = (seed * 1103515245 + 12345) % 2 ** 31; return seed % n; };
const ledgers = [
  { ledger: 'branchStockLedger', item: 'ingredientId', place: 'branchId' },     // restaurant
  { ledger: 'warehouseStockLedger', item: 'materialId', place: 'warehouseId' }, // construction
  { ledger: 'partBranchLedger', item: 'partId', place: 'branchId' },            // automotive
];
const randomRows = (ledger: string, item: string, place: string) => Array.from({ length: 200 }, () => {
  const data: Record<string, unknown> = { [item]: `i${rnd(4)}`, [place]: `p${rnd(5)}`, kind: 'movement' };
  if (rnd(10)) data.delta = rnd(50) - 25; else if (rnd(2)) data.delta = String(rnd(9)); // a few rows with no delta or a text delta
  return { entity: rnd(8) ? ledger : 'other', data };
});

describe('A-2 shared stock ledger equals the per-product ledgers', () => {
  for (const { ledger, item, place } of ledgers) {
    it(`${ledger}: balance of an item at a place, per place, and the unassigned rest`, async () => {
      const ctx = fakeCtx(randomRows(ledger, item, place));
      // old (verbatim shape): restaurant-ext/automotive-ext branchBalance, construction warehouseBalance
      const oldBalance = async (i: string, p: string) => (await ctx.find(ledger, { [item]: i, [place]: p })).reduce((a, r) => a + Number(r.data.delta ?? 0), 0);
      // old: construction refreshBalances
      const oldBy = async (i: string) => { const by = new Map<string, number>(); for (const r of await ctx.find(ledger, { [item]: i })) by.set(String(r.data[place]), (by.get(String(r.data[place])) ?? 0) + Number(r.data.delta ?? 0)); return by; };
      // old: automotive unassignedQty's ledger part
      const oldTotal = async (i: string) => (await ctx.find(ledger, { [item]: i })).reduce((a, r) => a + Number(r.data.delta ?? 0), 0);
      for (let i = 0; i < 5; i++) {
        expect([...await ledgerSumBy(ctx, ledger, { [item]: `i${i}` }, place)]).toEqual([...await oldBy(`i${i}`)]);
        expect(await ledgerSum(ctx, ledger, { [item]: `i${i}` })).toBe(await oldTotal(`i${i}`));
        for (let p = 0; p < 6; p++) expect(await ledgerSum(ctx, ledger, { [item]: `i${i}`, [place]: `p${p}` })).toBe(await oldBalance(`i${i}`, `p${p}`));
      }
    });
  }

  it('a transfer writes the same two rows, in the same order, as the old code', async () => {
    const at = '2026-12-19T10:00:00.000Z';
    const oldCtx = fakeCtx([]), newCtx = fakeCtx([]);
    const d = { ingredientId: 'i1', fromBranchId: 'b1', toBranchId: 'b2', qty: 7 };
    // old: restaurant ingredientTransfer.afterSave
    await oldCtx.create('branchStockLedger', { ingredientId: d.ingredientId, branchId: d.fromBranchId, delta: -Number(d.qty), kind: 'transfer_out', transferId: 'T1', at });
    await oldCtx.create('branchStockLedger', { ingredientId: d.ingredientId, branchId: d.toBranchId, delta: Number(d.qty), kind: 'transfer_in', transferId: 'T1', at });
    // old: construction material movement of type transfer
    await oldCtx.create('warehouseStockLedger', { materialId: 'm1', warehouseId: 'w1', delta: -3, kind: 'transfer_out', movementId: 'M1', at });
    await oldCtx.create('warehouseStockLedger', { materialId: 'm1', warehouseId: 'w2', delta: 3, kind: 'transfer_in', movementId: 'M1', at });
    await postLedgerTransfer(newCtx, 'branchStockLedger', { item: { ingredientId: d.ingredientId }, place: 'branchId', from: d.fromBranchId, to: d.toBranchId, qty: Number(d.qty), source: { transferId: 'T1' }, at });
    await postLedgerTransfer(newCtx, 'warehouseStockLedger', { item: { materialId: 'm1' }, place: 'warehouseId', from: 'w1', to: 'w2', qty: 3, source: { movementId: 'M1' }, at });
    expect(newCtx.created).toEqual(oldCtx.created);
    for (const c of newCtx.created) expect(Object.keys(c.data)).toEqual(Object.keys(oldCtx.created[newCtx.created.indexOf(c)].data));
  });

  it('the sign of a movement type is the old PLUS rule of every product', () => {
    const lists = [['in', 'return', 'adjust_up'], ['in', 'adjust_up'], ['in', 'adjust_up', 'transfer_in', 'return']];
    for (const PLUS of lists) for (const t of ['in', 'out', 'return', 'adjust_up', 'adjust_down', 'damaged', 'consume', 'transfer_in', 'transfer', undefined])
      expect(stockSign(t, PLUS)).toBe(PLUS.includes(String(t)) ? 1 : -1);
  });
});
