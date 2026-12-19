import { and, eq } from 'drizzle-orm';
import { logLine } from './request-log';
import { tenants, type Db } from '@codela/db';
import { getProduct } from './products/registry';
import { expiredHoldRows, updateRecord } from './products/store';

/* Plan 14.1 (stock is held when an order is placed): an order that waits for a manual payment past its hold time
   (Settings -> Orders & stock) is cancelled through the order's own rules, which free the held stock. Runs with the hourly reminders (outbox.ts),
   bounded per tenant; an order with a payment receipt waiting for review is never touched. */
const LIMIT = 500;

export async function runStoreHolds(db: Db, now = new Date()): Promise<{ cancelled: number }> {
  let cancelled = 0; const p = getProduct('ecommerce'); if (!p) return { cancelled };
  const def = p.entities.find((e) => e.key === 'order')!;
  for (const t of await db.select().from(tenants).where(and(eq(tenants.status, 'active'), eq(tenants.productSlug, 'ecommerce')))) {
    const c = { db, tenantId: t.id, userId: null, product: p };
    for (const o of await expiredHoldRows(db, t.id, now.toISOString(), LIMIT)) {
      try { await updateRecord(c, def, o.id, { status: 'cancelled', notes: [String(o.data.notes ?? ''), t.locale === 'en' ? 'Cancelled automatically: not paid in time.' : 'أُلغي تلقائيًا: لم يتم الدفع في المهلة.'].filter(Boolean).join('\n') }); cancelled++; }
      catch (e) { logLine({ level: 'error', msg: 'store hold release failed', id: o.id, error: String((e as Error)?.message ?? e).slice(0, 300) }); }
    }
  }
  return { cancelled };
}
