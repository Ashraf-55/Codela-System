import { and, eq, inArray, lt } from 'drizzle-orm';
import { notificationOutbox, records, tenants, type Db } from '@codela/db';
import { enqueue } from './outbox';
import { toE164 } from './phone';
import { tomorrowIn } from './reminders';

/* Learn automation (plan 7.4): class reminders, absence notices and overdue-fee notices to guardians.
   Child-data protection: only to a guardian whose consent for that child is recorded, and the message carries the child's first name only -
   no grades, no amounts, no teacher. Each notice is sent once (a fee notice at most once a week). Old notices are scrubbed after RETENTION_DAYS. */
export const RETENTION_DAYS = 90;
const NOTICES = ['class_reminder', 'absence_notice', 'fee_overdue'];
const LIMIT = 5000;
type Rec = typeof records.$inferSelect;
const firstName = (n: unknown) => String(n ?? '').trim().split(/\s+/)[0] ?? '';

export function queueLearningNotices(db: Db, now = new Date()): number {
  let n = 0;
  for (const t of db.select().from(tenants).where(and(eq(tenants.status, 'active'), eq(tenants.productSlug, 'learning'))).all()) {
    const all = (type: string): Rec[] => db.select().from(records).where(and(eq(records.tenantId, t.id), eq(records.entityType, type))).limit(LIMIT).all();
    const byId = (rows: Rec[]) => new Map(rows.map((r) => [r.id, r] as const));
    const students = byId(all('student')), guardians = byId(all('guardian')), links = all('guardianLink').filter((l) => l.data.consent === true);
    const done = new Set(db.select({ template: notificationOutbox.template, payload: notificationOutbox.payload }).from(notificationOutbox).where(and(eq(notificationOutbox.tenantId, t.id), inArray(notificationOutbox.template, NOTICES))).limit(20_000).all().map((r) => `${r.template}|${String((r.payload as { ref?: string }).ref)}`));
    const sent = (template: string, ref: string) => done.has(`${template}|${ref}`);
    const notify = (studentId: string, template: string, ref: string, extra: Record<string, unknown>) => {
      if (sent(template, ref)) return; const st = students.get(studentId); if (!st) return; let any = false;
      for (const l of links.filter((x) => x.data.studentId === studentId)) {
        const g = guardians.get(String(l.data.guardianId)); if (!g) continue; const email = typeof g.data.email === 'string' && g.data.email ? g.data.email : undefined; const phone = typeof g.data.phone === 'string' ? toE164(g.data.phone) ?? undefined : undefined;
        const payload = { ref, child: firstName(st.data.name), ...extra }; if (email) { enqueue(db, t.id, 'email', email, template, payload); any = true; } else if (phone) { enqueue(db, t.id, 'sms', phone, template, payload); any = true; }
      }
      if (any) n++;
    };
    const tomorrow = tomorrowIn(t.timezone, now), today = new Date(Date.parse(`${tomorrow}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10);
    const classes = all('classSession'), members = all('groupMember');
    for (const c of classes) {
      if (c.data.status !== 'scheduled' || c.data.date !== tomorrow) continue;
      const kids = c.data.studentId ? [String(c.data.studentId)] : members.filter((m) => m.data.groupId === c.data.groupId).map((m) => String(m.data.studentId));
      for (const k of kids) notify(k, 'class_reminder', `class:${c.id}:${k}`, { date: c.data.date, time: c.data.startTime });
    }
    const date = new Map(classes.map((c) => [c.id, String(c.data.date)] as const)); const yesterday = new Date(Date.parse(`${today}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10);
    for (const a of all('classAttendance')) { const d = date.get(String(a.data.classSessionId)); if (a.data.status === 'absent' && (d === today || d === yesterday)) notify(String(a.data.studentId), 'absence_notice', `absence:${a.id}`, { date: d }); }
    const week = Math.floor(now.getTime() / (7 * 86_400_000));
    for (const i of all('feeInvoice')) if (i.data.status !== 'void' && Number(i.data.dueAmount) > 0 && i.data.dueDate && String(i.data.dueDate) < today) notify(String(i.data.studentId), 'fee_overdue', `fee:${i.id}:${week}`, {});
  }
  return n;
}

/** Retention: the child's name inside old notifications is erased. Returns how many were scrubbed. */
export function scrubOldLearningNotices(db: Db, now = new Date(), days = RETENTION_DAYS): number {
  const cutoff = new Date(now.getTime() - days * 86_400_000).toISOString();
  const old = db.select().from(notificationOutbox).where(and(inArray(notificationOutbox.template, NOTICES), lt(notificationOutbox.createdAt, cutoff))).limit(5_000).all().filter((r) => (r.payload as { scrubbed?: boolean }).scrubbed !== true);
  for (const r of old) db.update(notificationOutbox).set({ payload: { scrubbed: true } }).where(eq(notificationOutbox.id, r.id)).run();
  return old.length;
}
