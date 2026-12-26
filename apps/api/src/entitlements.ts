import { countActiveKeys } from './connect/api-keys';
import { and, count, eq, inArray } from 'drizzle-orm';
import { automationRules, webhookEndpoints, addOns, customers, records, memberships, plans, subscriptionEvents, subscriptions, tenantAddOns, tenants, type Db, getOne, inTransaction } from '@codela/db';
import { accessLevel, tick, type Sub, type SubStatus } from '@codela/shared';
import { HttpError } from './errors';

export const GRACE_DAYS = 7;
export type Limits = Record<string, number | boolean>;

export function toSub(r: typeof subscriptions.$inferSelect): Sub {
  return { status: r.status as SubStatus, billingPeriod: r.billingPeriod as Sub['billingPeriod'], trialEndsAt: r.trialEndsAt,
    currentPeriodStart: r.currentPeriodStart, currentPeriodEnd: r.currentPeriodEnd, graceEndsAt: r.graceEndsAt,
    cancelAtPeriodEnd: r.cancelAtPeriodEnd, canceledAt: r.canceledAt };
}
export async function saveSub(db: Db, subId: string, tenantId: string, s: Sub, eventType: string, from: string | null, meta?: Record<string, unknown>) {
  await db.update(subscriptions).set({ status: s.status, billingPeriod: s.billingPeriod, trialEndsAt: s.trialEndsAt,
    currentPeriodStart: s.currentPeriodStart, currentPeriodEnd: s.currentPeriodEnd, graceEndsAt: s.graceEndsAt,
    cancelAtPeriodEnd: s.cancelAtPeriodEnd, canceledAt: s.canceledAt }).where(eq(subscriptions.id, subId));
  await db.insert(subscriptionEvents).values({ tenantId, subscriptionId: subId, type: eventType, fromStatus: from, toStatus: s.status, meta });
}

/** Loads the tenant subscription, applying (and persisting) any time-based transition first. */
export async function loadSubscription(db: Db, tenantId: string, now = new Date()) {
  const row = await getOne(db.select().from(subscriptions).where(eq(subscriptions.tenantId, tenantId)));
  if (!row) throw new HttpError(402, 'SUBSCRIPTION_INACTIVE', 'No subscription for this business');
  const before = toSub(row);
  const after = tick(before, now, GRACE_DAYS);
  if (after.status !== before.status) await saveSub(db, row.id, tenantId, after, `auto_${after.status}`, before.status);
  const plan = (await getOne(db.select().from(plans).where(eq(plans.id, row.planId))))!;
  return { id: row.id, sub: after, plan };
}

export async function effectiveLimits(db: Db, tenantId: string, planLimits: Limits): Promise<Limits> {
  const out: Limits = { ...planLimits };
  const rows = await db.select({ grants: addOns.grants }).from(tenantAddOns).innerJoin(addOns, eq(addOns.key, tenantAddOns.addOnKey))
    .where(and(eq(tenantAddOns.tenantId, tenantId), inArray(tenantAddOns.status, ['active', 'renewal_due'])));
  for (const { grants } of rows) for (const [k, v] of Object.entries(grants)) {
    out[k] = typeof v === 'number' ? ((out[k] as number) ?? 0) + v : (out[k] === true || v);
  }
  return out;
}

type LimitKey = 'maxEmployees' | 'maxRecords' | 'maxBranches' | 'maxAutomationRules' | 'maxApiKeys' | 'maxWebhooks';
/** How a limit is named in the message a person reads (messages-ar.ts translates these words). */
const LIMIT_NAMES: Record<LimitKey, string> = { maxEmployees: 'employees', maxRecords: 'records', maxBranches: 'branches', maxAutomationRules: 'automation rules', maxApiKeys: 'API keys', maxWebhooks: 'webhook endpoints' };
/** Usage numbers. With `only`, just that one is counted (the others are 0): the write path used to count every record of the business up to four times per request (plan 4.4). */
export async function usage(db: Db, tenantId: string, only?: LimitKey | 'none') {
  const employees = !only || only === 'maxEmployees' ? (await getOne(db.select({ c: count() }).from(memberships).where(and(eq(memberships.tenantId, tenantId), eq(memberships.status, 'active')))))!.c : 0;
  let recordsUsed = 0;
  if (!only || only === 'maxRecords') {
    const customersCount = (await getOne(db.select({ c: count() }).from(customers).where(eq(customers.tenantId, tenantId))))!.c;
    recordsUsed = customersCount + (await getOne(db.select({ c: count() }).from(records).where(eq(records.tenantId, tenantId))))!.c;
  }
  // every product that has branches keeps them as `branch` records (a fleet hub is a branch too)
  const branches = !only || only === 'maxBranches' ? (await getOne(db.select({ c: count() }).from(records).where(and(eq(records.tenantId, tenantId), eq(records.entityType, 'branch')))))!.c : 0;
  const rules = !only || only === 'maxAutomationRules' ? (await getOne(db.select({ c: count() }).from(automationRules).where(eq(automationRules.tenantId, tenantId))))!.c : 0;
  const keys = !only || only === 'maxApiKeys' ? await countActiveKeys(db, tenantId) : 0;
  const hooks = !only || only === 'maxWebhooks' ? (await getOne(db.select({ c: count() }).from(webhookEndpoints).where(eq(webhookEndpoints.tenantId, tenantId))))!.c : 0;
  return { maxEmployees: employees, maxRecords: recordsUsed, maxBranches: branches, maxAutomationRules: rules, maxApiKeys: keys, maxWebhooks: hooks } as Record<string, number>;
}

export async function getEntitlements(db: Db, tenantId: string, now = new Date(), only?: LimitKey | 'none') {
  const { id, sub, plan } = await loadSubscription(db, tenantId, now);
  const limits = await effectiveLimits(db, tenantId, plan.limits);
  return { subscriptionId: id, sub, plan, limits, access: accessLevel(sub.status), usage: await usage(db, tenantId, only) };
}

export async function assertWritable(db: Db, tenantId: string) {
  const e = await getEntitlements(db, tenantId, new Date(), 'none'); // access check only: no usage counting
  if (e.access !== 'full') throw new HttpError(402, 'SUBSCRIPTION_INACTIVE', 'Subscription is not active; your data is safe and read-only until you renew');
}
/** Records used per business, between exact counts: every passed check adds to it, so it never runs behind this process's own writes.
 *  Counting every record of a big business on each write was the largest cost of a write (plan 4.4); near the limit, or after 30s, it is counted exactly again. */
/** The count under way per business: people saving at the same moment share one instead of each counting everything. */
const counting = new Map<string, Promise<unknown>>();
const recordEstimate = new Map<string, { n: number; at: number }>();
const ESTIMATE_MS = 30_000; const NEAR = 0.95;
export async function assertWithinLimit(db: Db, tenantId: string, key: LimitKey, adding = 1) {
  const e = await getEntitlements(db, tenantId, new Date(), 'none'); // limits only; the count below is the one that matters
  const limit = e.limits[key];
  if (typeof limit !== 'number') return;
  const fits = () => {
    const est = key === 'maxRecords' ? recordEstimate.get(tenantId) : undefined;
    if (!est || Date.now() - est.at >= ESTIMATE_MS || est.n + adding > limit * NEAR) return false;
    est.n += adding; return true;
  };
  if (fits()) return;
  const underWay = key === 'maxRecords' && !inTransaction(db) ? counting.get(tenantId) : undefined;
  if (underWay) { await underWay.catch(() => undefined); if (fits()) return; } // near the limit everybody still counts exactly
  const counted = usage(db, tenantId, key).then((u) => {
    const n = u[key]!; if (key === 'maxRecords' && n + adding <= limit) recordEstimate.set(tenantId, { n: n + adding, at: Date.now() });
    return n;
  });
  if (key === 'maxRecords' && !counting.has(tenantId)) { counting.set(tenantId, counted); const done = () => { counting.delete(tenantId); }; counted.then(done, done); }
  if ((await counted) + adding > limit) throw new HttpError(403, 'PLAN_LIMIT_EXCEEDED', `Plan limit reached for ${LIMIT_NAMES[key]} (${limit}). Upgrade your plan or add an add-on.`);
}
export const tenantProduct = async (db: Db, tenantId: string) => (await getOne(db.select({ p: tenants.productSlug }).from(tenants).where(eq(tenants.id, tenantId))))?.p;

/** Advanced reports (scheduled exports): part of the Professional and Business plans, or the add-on once it is on sale. */
export const advancedReportsOn = async (db: Db, tenantId: string) => (await getEntitlements(db, tenantId, new Date(), 'none')).limits.advancedReports === true;
export async function requireAdvancedReports(db: Db, tenantId: string) {
  if (!(await advancedReportsOn(db, tenantId))) throw new HttpError(403, 'PLAN_LIMIT_EXCEEDED', 'Scheduled reports are part of Advanced reports, which your plan does not include');
}
