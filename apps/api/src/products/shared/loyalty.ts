import type { EntityDef, HookCtx } from '../framework';

/* Loyalty, shared by every product that keeps customers (salon visits, restaurant orders): one rule, one points ledger, the balance kept on the customer.
   Each product names what earns or spends points (an appointment, an order) through `refField`. */

export const loyaltyRule: EntityDef = { key: 'loyaltyRule', module: 'loyalty', labelEn: 'Loyalty rule', labelAr: 'قاعدة الولاء', titleField: 'name',
  fields: { name: { type: 'string', required: true }, earnPer: { type: 'money', min: 1, required: true }, earnPoints: { type: 'int', min: 1, max: 1000, default: 1 }, pointValue: { type: 'money', min: 0, default: 0 }, active: { type: 'bool', default: true } } };

const PTS_PLUS = ['earn', 'refund', 'adjust_up'];
export const pointsOf = async (ctx: HookCtx, customerId: string) => Number((await ctx.get(customerId))?.data.points ?? 0);
export const activeLoyalty = async (ctx: HookCtx) => (await ctx.find('loyaltyRule', { active: true })).sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0];

/** The points ledger: never edited or deleted. Earning, redeeming and refunds happen by themselves; staff can only adjust by hand, with a reason. */
export function loyaltyEntryDef(refField: string, refEntity: string): EntityDef {
  return { key: 'loyaltyEntry', module: 'loyaltyLedger', labelEn: 'Loyalty entry', labelAr: 'حركة نقاط', titleField: '$code', subtitleField: 'type', autoCode: 'LP-', noUpdate: true, noDelete: true, filterable: ['customerId', 'type', refField],
    fields: { customerId: { type: 'ref', entity: 'customer', required: true }, type: { type: 'enum', values: ['earn', 'redeem', 'refund', 'adjust_up', 'adjust_down'], required: true }, points: { type: 'int', min: 1, required: true },
      balanceAfter: { type: 'int', readonly: true }, reason: { type: 'string' }, [refField]: { type: 'ref', entity: refEntity, readonly: true } },
    beforeSave: async (ctx, { data }) => {
      if (!['adjust_up', 'adjust_down'].includes(String(data.type))) ctx.fail(400, 'VALIDATION_ERROR', 'Points are earned and redeemed automatically with visits; only manual adjustments can be added', 'type');
      if (!String(data.reason ?? '').trim()) ctx.fail(400, 'VALIDATION_ERROR', 'A reason is required for a manual points adjustment', 'reason');
      const bal = await pointsOf(ctx, String(data.customerId)); const delta = data.type === 'adjust_up' ? Number(data.points) : -Number(data.points);
      if (bal + delta < 0) ctx.fail(409, 'INSUFFICIENT_POINTS', `Only ${bal} points available`);
      return { ...data, balanceAfter: bal + delta };
    },
    afterSave: async (ctx, { record }) => { await ctx.patch(String(record.data.customerId), { points: Number(record.data.balanceAfter) }); } };
}

/** Writes one automatic ledger row (earn / redeem / refund) and moves the customer's balance. */
export async function pointsEntry(ctx: HookCtx, customerId: string, type: 'earn' | 'redeem' | 'refund', points: number, ref: Record<string, string>, reason: string) {
  if (points <= 0) return; const bal = await pointsOf(ctx, customerId) + (PTS_PLUS.includes(type) ? points : -points);
  await ctx.create('loyaltyEntry', { customerId, type, points, balanceAfter: bal, reason, ...ref }); await ctx.patch(customerId, { points: bal });
}
/** Points earned on `amount` actually paid under the active rule (0 when there is no rule). */
export const pointsFor = async (ctx: HookCtx, amount: number) => { const r = await activeLoyalty(ctx); return r ? Math.floor(amount / Number(r.data.earnPer)) * Number(r.data.earnPoints ?? 1) : 0; };
/** Checks a redemption and returns what the points are worth. */
export async function redeemValue(ctx: HookCtx, customerId: string, points: number, left: number) {
  const rule = await activeLoyalty(ctx); if (!rule || !Number(rule.data.pointValue)) ctx.fail(409, 'LOYALTY_OFF', 'Points cannot be redeemed right now');
  if (points > await pointsOf(ctx, customerId)) ctx.fail(409, 'INSUFFICIENT_POINTS', `Only ${await pointsOf(ctx, customerId)} points available`);
  const value = points * Number(rule!.data.pointValue); if (value > left) ctx.fail(409, 'REDEEM_TOO_HIGH', 'The points are worth more than what is left to pay');
  return value;
}
