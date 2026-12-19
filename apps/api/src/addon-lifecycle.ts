import { and, eq, inArray } from 'drizzle-orm';
import { runJob } from './jobs';
import { addOns, addonEvents, auditLogs, manualPayments, tenantAddOns, type Db, runQuery, getOne, withTransaction } from '@codela/db';
import { notifyTenant } from './notify';
import { enqueue } from './outbox';
import { ownerEmail } from './owner';

/** Recurring add-ons are paid per calendar month. A renewal reminder is raised this many days before the paid month ends. */
export const RENEWAL_WINDOW_DAYS = 7;
/** While a renewal receipt is waiting for review, access continues this long past the end of the month. */
export const REVIEW_GRACE_DAYS = 3;
const DAY = 86_400_000;

export const addMonths = (d: Date, n: number) => { const x = new Date(d.getTime()); const day = x.getUTCDate(); x.setUTCDate(1); x.setUTCMonth(x.getUTCMonth() + n); const last = new Date(Date.UTC(x.getUTCFullYear(), x.getUTCMonth() + 1, 0)).getUTCDate(); x.setUTCDate(Math.min(day, last)); return x; };
const event = async (db: Db, tenantId: string, key: string, action: string, meta?: Record<string, unknown>) => await runQuery(db.insert(addonEvents).values({ tenantId, addOnKey: key, action, meta }));

/**
 * Grants (or renews) an add-on after an approved payment. Recurring add-ons get a paid month: a renewal extends from the later of
 * "now" and the current end, so paying early never loses days. One-time add-ons never expire.
 */
export async function grantAddOn(db: Db, tenantId: string, ad: { key: string; billingType: string }, now: Date, via: string) {
  const ex = await getOne(db.select().from(tenantAddOns).where(and(eq(tenantAddOns.tenantId, tenantId), eq(tenantAddOns.addOnKey, ad.key))));
  const recurring = ad.billingType === 'recurring';
  const liveEnd = ex && ['active', 'renewal_due'].includes(ex.status) && ex.expiresAt ? new Date(ex.expiresAt) : null;
  const base = liveEnd && liveEnd > now ? liveEnd : now; const expiresAt = recurring ? addMonths(base, 1).toISOString() : null; const iso = now.toISOString();
  if (ex) await db.update(tenantAddOns).set({ status: 'active', startedAt: liveEnd ? ex.startedAt : iso, endedAt: null, expiresAt, renewalDueAt: null }).where(eq(tenantAddOns.id, ex.id));
  else await db.insert(tenantAddOns).values({ tenantId, addOnKey: ad.key, startedAt: iso, expiresAt });
  await event(db, tenantId, ad.key, ex ? 'renewed' : 'granted', { expiresAt, via });
}

/** Can a payment for this add-on be started now? Never while it is comfortably active (no double-buying), always when it is due / expired / canceled. */
export function addOnPurchasable(row: { status: string; expiresAt: string | null } | undefined, now = new Date()): boolean {
  if (!row || ['expired', 'canceled', 'renewal_due'].includes(row.status)) return true;
  return !!row.expiresAt && new Date(row.expiresAt).getTime() - now.getTime() <= RENEWAL_WINDOW_DAYS * DAY;
}

const tell = async (db: Db, tenantId: string, type: string, nameEn: string, nameAr: string, en: string, ar: string) => {
  await notifyTenant(db, tenantId, type, `${nameEn}: ${type === 'addon_expired' ? 'expired' : 'renewal due'}`, en);
  const to = await ownerEmail(db, tenantId); if (to) await enqueue(db, tenantId, 'email', to, 'subscription_notice', { messageEn: en, messageAr: ar });
  void nameAr;
};

/**
 * The scheduled job (run hourly and idempotent; `now` is injectable so tests use a fake clock):
 *   active + within the renewal window  -> renewal_due (owner notified once, history + audit written)
 *   past the paid month                  -> expired    (access drops at once; data is kept; owner told how to renew)
 *   past the month but a renewal receipt is under review -> stays renewal_due for a short grace, then expires
 * Renewal is always paid through the normal manual InstaPay / Vodafone Cash flow: nothing is ever charged silently.
 */
export async function runAddOnLifecycle(db: Db, now = new Date()): Promise<{ due: number; expired: number }> {
  let due = 0; let expired = 0; const nowMs = now.getTime(); const iso = now.toISOString();
  const rows = await db.select({ row: tenantAddOns, ad: addOns }).from(tenantAddOns).innerJoin(addOns, eq(addOns.key, tenantAddOns.addOnKey))
    .where(inArray(tenantAddOns.status, ['active', 'renewal_due']));
  for (const { row, ad } of rows) {
    if (!row.expiresAt) continue; const end = new Date(row.expiresAt).getTime();
    const pending = !!await getOne(db.select({ id: manualPayments.id }).from(manualPayments).where(and(eq(manualPayments.tenantId, row.tenantId), eq(manualPayments.addOnKey, row.addOnKey), eq(manualPayments.status, 'pending'))));
    if (nowMs >= end && !(pending && nowMs < end + REVIEW_GRACE_DAYS * DAY)) {
      await withTransaction(db, async (tx) => {
        const d = tx as unknown as Db;
        await d.update(tenantAddOns).set({ status: 'expired', endedAt: iso }).where(and(eq(tenantAddOns.id, row.id), inArray(tenantAddOns.status, ['active', 'renewal_due'])));
        await event(d, row.tenantId, row.addOnKey, 'expired', { expiredAt: row.expiresAt });
        await d.insert(auditLogs).values({ tenantId: row.tenantId, action: 'addon.expired', entity: 'addon', entityId: row.addOnKey, meta: { expiresAt: row.expiresAt } });
        await tell(d, row.tenantId, 'addon_expired', ad.nameEn, ad.nameAr, `Your add-on "${ad.nameEn}" has expired and its features are switched off. Your data is kept. Renew it from Billing with InstaPay or Vodafone Cash.`, `انتهت صلاحية الإضافة "${ad.nameAr}" وتم إيقاف مزاياها. بياناتك محفوظة. جدّد من صفحة الاشتراك عبر إنستاباي أو فودافون كاش.`);
      }); expired++;
    } else if (row.status === 'active' && nowMs >= end - RENEWAL_WINDOW_DAYS * DAY) {
      await withTransaction(db, async (tx) => {
        const d = tx as unknown as Db;
        await d.update(tenantAddOns).set({ status: 'renewal_due', renewalDueAt: iso }).where(and(eq(tenantAddOns.id, row.id), eq(tenantAddOns.status, 'active')));
        await event(d, row.tenantId, row.addOnKey, 'renewal_due', { expiresAt: row.expiresAt });
        await d.insert(auditLogs).values({ tenantId: row.tenantId, action: 'addon.renewal_due', entity: 'addon', entityId: row.addOnKey, meta: { expiresAt: row.expiresAt } });
        await tell(d, row.tenantId, 'addon_renewal_due', ad.nameEn, ad.nameAr, `Your add-on "${ad.nameEn}" ends on ${row.expiresAt!.slice(0, 10)}. Renew it from Billing (InstaPay / Vodafone Cash) to keep it active.`, `تنتهي الإضافة "${ad.nameAr}" في ${row.expiresAt!.slice(0, 10)}. جدّدها من صفحة الاشتراك (إنستاباي / فودافون كاش) لتبقى فعّالة.`);
      }); due++;
    }
  }
  return { due, expired };
}

/** A rejected renewal receipt is recorded (never silent) and the owner is told what to do. */
export async function recordRenewalRejected(db: Db, tenantId: string, key: string, reason: string) {
  const row = await getOne(db.select().from(tenantAddOns).where(and(eq(tenantAddOns.tenantId, tenantId), eq(tenantAddOns.addOnKey, key)))); if (!row) return;
  await event(db, tenantId, key, 'renewal_failed', { reason });
  await notifyTenant(db, tenantId, 'addon_renewal_failed', 'Add-on renewal payment was not accepted', reason);
}

export function startAddOnScheduler(db: Db, everyMs = 60 * 60_000) {
  const tick = () => { void runJob(db, 'addons.lifecycle', async () => { const r = await runAddOnLifecycle(db); return r.due + r.expired; }); }; // P1-6: recorded in job_runs, never overlapping
  tick(); const t = setInterval(tick, everyMs); t.unref?.(); return t;
}
