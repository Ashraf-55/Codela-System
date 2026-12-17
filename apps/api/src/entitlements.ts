import { and, count, eq, inArray } from 'drizzle-orm';
import { addOns, customers, records, memberships, plans, subscriptionEvents, subscriptions, tenantAddOns, tenants, type Db } from '@codela/db';
import { accessLevel, tick, type Sub, type SubStatus } from '@codela/shared';
import { HttpError } from './errors';

export const GRACE_DAYS = 7;
export type Limits = Record<string, number | boolean>;

export function toSub(r: typeof subscriptions.$inferSelect): Sub {
  return { status: r.status as SubStatus, billingPeriod: r.billingPeriod as Sub['billingPeriod'], trialEndsAt: r.trialEndsAt,
    currentPeriodStart: r.currentPeriodStart, currentPeriodEnd: r.currentPeriodEnd, graceEndsAt: r.graceEndsAt,
    cancelAtPeriodEnd: r.cancelAtPeriodEnd, canceledAt: r.canceledAt };
}
export function saveSub(db: Db, subId: string, tenantId: string, s: Sub, eventType: string, from: string | null, meta?: Record<string, unknown>) {
  db.update(subscriptions).set({ status: s.status, billingPeriod: s.billingPeriod, trialEndsAt: s.trialEndsAt,
    currentPeriodStart: s.currentPeriodStart, currentPeriodEnd: s.currentPeriodEnd, graceEndsAt: s.graceEndsAt,
    cancelAtPeriodEnd: s.cancelAtPeriodEnd, canceledAt: s.canceledAt }).where(eq(subscriptions.id, subId)).run();
  db.insert(subscriptionEvents).values({ tenantId, subscriptionId: subId, type: eventType, fromStatus: from, toStatus: s.status, meta }).run();
}

/** Loads the tenant subscription, applying (and persisting) any time-based transition first. */
export function loadSubscription(db: Db, tenantId: string, now = new Date()) {
  const row = db.select().from(subscriptions).where(eq(subscriptions.tenantId, tenantId)).get();
  if (!row) throw new HttpError(402, 'SUBSCRIPTION_INACTIVE', 'No subscription for this business');
  const before = toSub(row);
  const after = tick(before, now, GRACE_DAYS);
  if (after.status !== before.status) saveSub(db, row.id, tenantId, after, `auto_${after.status}`, before.status);
  const plan = db.select().from(plans).where(eq(plans.id, row.planId)).get()!;
  return { id: row.id, sub: after, plan };
}

export function effectiveLimits(db: Db, tenantId: string, planLimits: Limits): Limits {
  const out: Limits = { ...planLimits };
  const rows = db.select({ grants: addOns.grants }).from(tenantAddOns).innerJoin(addOns, eq(addOns.key, tenantAddOns.addOnKey))
    .where(and(eq(tenantAddOns.tenantId, tenantId), inArray(tenantAddOns.status, ['active', 'renewal_due']))).all();
  for (const { grants } of rows) for (const [k, v] of Object.entries(grants)) {
    out[k] = typeof v === 'number' ? ((out[k] as number) ?? 0) + v : (out[k] === true || v);
  }
  return out;
}

type LimitKey = 'maxEmployees' | 'maxRecords' | 'maxBranches';
/** How a limit is named in the message a person reads (messages-ar.ts translates these words). */
const LIMIT_NAMES: Record<LimitKey, string> = { maxEmployees: 'employees', maxRecords: 'records', maxBranches: 'branches' };
/** Usage numbers. With `only`, just that one is counted (the others are 0): the write path used to count every record of the business up to four times per request (plan 4.4). */
export function usage(db: Db, tenantId: string, only?: LimitKey | 'none') {
  const employees = !only || only === 'maxEmployees' ? db.select({ c: count() }).from(memberships).where(and(eq(memberships.tenantId, tenantId), eq(memberships.status, 'active'))).get()!.c : 0;
  let recordsUsed = 0;
  if (!only || only === 'maxRecords') {
    const customersCount = db.select({ c: count() }).from(customers).where(eq(customers.tenantId, tenantId)).get()!.c;
    recordsUsed = customersCount + db.select({ c: count() }).from(records).where(eq(records.tenantId, tenantId)).get()!.c;
  }
  // every product that has branches keeps them as `branch` records (a fleet hub is a branch too)
  const branches = !only || only === 'maxBranches' ? db.select({ c: count() }).from(records).where(and(eq(records.tenantId, tenantId), eq(records.entityType, 'branch'))).get()!.c : 0;
  return { maxEmployees: employees, maxRecords: recordsUsed, maxBranches: branches } as Record<string, number>;
}

export function getEntitlements(db: Db, tenantId: string, now = new Date(), only?: LimitKey | 'none') {
  const { id, sub, plan } = loadSubscription(db, tenantId, now);
  const limits = effectiveLimits(db, tenantId, plan.limits);
  return { subscriptionId: id, sub, plan, limits, access: accessLevel(sub.status), usage: usage(db, tenantId, only) };
}

export function assertWritable(db: Db, tenantId: string) {
  const e = getEntitlements(db, tenantId, new Date(), 'none'); // access check only: no usage counting
  if (e.access !== 'full') throw new HttpError(402, 'SUBSCRIPTION_INACTIVE', 'Subscription is not active; your data is safe and read-only until you renew');
}
/** Records used per business, between exact counts: every passed check adds to it, so it never runs behind this process's own writes.
 *  Counting every record of a big business on each write was the largest cost of a write (plan 4.4); near the limit, or after 30s, it is counted exactly again. */
const recordEstimate = new Map<string, { n: number; at: number }>();
const ESTIMATE_MS = 30_000; const NEAR = 0.95;
export function assertWithinLimit(db: Db, tenantId: string, key: 'maxEmployees' | 'maxRecords' | 'maxBranches', adding = 1) {
  const e = getEntitlements(db, tenantId, new Date(), 'none'); // limits only; the count below is the one that matters
  const limit = e.limits[key];
  if (typeof limit !== 'number') return;
  const est = key === 'maxRecords' ? recordEstimate.get(tenantId) : undefined; const now = Date.now();
  if (est && now - est.at < ESTIMATE_MS && est.n + adding <= limit * NEAR) { est.n += adding; return; }
  const used = usage(db, tenantId, key)[key];
  if (used + adding > limit) throw new HttpError(403, 'PLAN_LIMIT_EXCEEDED', `Plan limit reached for ${LIMIT_NAMES[key]} (${limit}). Upgrade your plan or add an add-on.`);
  if (key === 'maxRecords') recordEstimate.set(tenantId, { n: used + adding, at: now });
}
export const tenantProduct = (db: Db, tenantId: string) => db.select({ p: tenants.productSlug }).from(tenants).where(eq(tenants.id, tenantId)).get()?.p;
