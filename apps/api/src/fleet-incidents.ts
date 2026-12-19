import { and, eq } from 'drizzle-orm';
import { tenants, type Db } from '@codela/db';
import { dateIn } from './reminders';
import { getProduct } from './products/registry';
import { createRecord, fleetIncidentRows, makeHookCtx } from './products/store';
import { teamNotice } from './products/defs/fleet-incidents';

/* Phase 8 step 5 (plan 7.8 incidents with escalation), run with the hourly reminders (outbox.ts):
   - a shipment past its expected date and not delivered gets one "delay" incident (operations), opened by the system;
   - an incident still open after its deadline (Settings -> incidents) is escalated once: marked, timed and announced to the team.
   Both are bounded per tenant and idempotent, so running every hour never repeats them. */
const LIMIT = 500;

export async function runFleetIncidents(db: Db, now = new Date()): Promise<{ opened: number; escalated: number }> {
  let opened = 0, escalated = 0; const p = getProduct('fleet'); if (!p) return { opened, escalated };
  const def = p.entities.find((e) => e.key === 'incident')!;
  for (const t of await db.select().from(tenants).where(and(eq(tenants.status, 'active'), eq(tenants.productSlug, 'fleet')))) {
    const c = { db, tenantId: t.id, userId: null, product: p }; const ctx = makeHookCtx(c, db); ctx.now = now;
    const { late, overdue } = await fleetIncidentRows(db, t.id, dateIn(t.timezone, now), now.toISOString(), LIMIT);
    for (const s of late) {
      const r = await createRecord(c, def, { shipmentId: s.id, type: 'delay', description: `تأخرت عن موعد التسليم المتوقع ${s.data.expectedDate} / Past its expected delivery date ${s.data.expectedDate}` }, { system: true });
      await ctx.patch(r.id, { source: 'auto' }); opened++;
    }
    for (const i of overdue) {
      await ctx.patch(i.id, { escalated: true, escalatedAt: now.toISOString() }); escalated++;
      await teamNotice(ctx, 'incident_escalated', `⚠️ تصعيد: الحادثة ${i.code} تعدّت مهلتها / Escalated: incident ${i.code} is past its deadline`, String(i.data.description ?? ''));
    }
  }
  return { opened, escalated };
}
