import { and, eq, inArray } from 'drizzle-orm';
import { notificationOutbox, notifications, records, tenants, type Db } from '@codela/db';
import { enqueue } from './outbox';
import { dateIn } from './reminders';
import { businessAlertRows } from './products/store';

/* Phase 7, step 6 (plan 7.7 "الأتمتة"): Business alerts, run with the hourly reminders (outbox.ts).
   - a task past its due date and not done: the assignee and the project manager get an e-mail, the company an in-app notice;
   - a project whose end date is within 3 days and is not completed: the project manager gets an e-mail, the company an in-app notice.
   Each alert is sent once (keyed by `ref` in the outbox, by title in-app), so running the job every hour never repeats it. */

const LIMIT = 2000; // per tenant and kind: an alert job must stay bounded however big a business grows
type Rec = typeof records.$inferSelect;

export async function queueBusinessAlerts(db: Db, now = new Date()): Promise<number> {
  let n = 0;
  for (const t of await db.select().from(tenants).where(and(eq(tenants.status, 'active'), eq(tenants.productSlug, 'business')))) {
    const today = dateIn(t.timezone, now); const soon = dateIn(t.timezone, now, 3);
    const { late, ending } = await businessAlertRows(db, t.id, today, soon, LIMIT);
    if (!late.length && !ending.length) continue;
    const sent = new Set((await db.select({ p: notificationOutbox.payload }).from(notificationOutbox).where(and(eq(notificationOutbox.tenantId, t.id), inArray(notificationOutbox.template, ['task_overdue', 'deadline_soon']))))
      .map((x) => String((x.p as Record<string, unknown>)?.ref ?? '')));
    const noticed = new Set((await db.select({ title: notifications.title }).from(notifications).where(and(eq(notifications.tenantId, t.id), inArray(notifications.type, ['task_overdue', 'deadline_soon'])))).map((x) => x.title));
    const ids = [...new Set([...late.flatMap((x) => [x.data.assigneeId, x.data.projectId]), ...ending.map((x) => x.data.managerId)].filter(Boolean).map(String))];
    const byId = new Map<string, Rec>(); for (let i = 0; i < ids.length; i += 500) for (const r of await db.select().from(records).where(and(eq(records.tenantId, t.id), inArray(records.id, ids.slice(i, i + 500))))) byId.set(r.id, r);
    // the managers of those projects (tasks point at a project, the project at its manager)
    const mgrIds = [...new Set([...byId.values()].filter((r) => r.entityType === 'project').map((p) => String(p.data.managerId ?? '')).filter((x) => x && !byId.has(x)))];
    if (mgrIds.length) for (const r of await db.select().from(records).where(and(eq(records.tenantId, t.id), inArray(records.id, mgrIds)))) byId.set(r.id, r);
    const mail = (empId: unknown) => { const e = empId ? byId.get(String(empId)) : undefined; return typeof e?.data.email === 'string' && e.data.email ? e.data.email : null; };
    const alert = async (template: 'task_overdue' | 'deadline_soon', r: Rec, to: (string | null)[], title: string, payload: Record<string, unknown>) => {
      const ref = `${template}:${r.id}`; let any = false;
      if (!sent.has(ref)) for (const addr of new Set(to.filter((x): x is string => !!x))) { await enqueue(db, t.id, 'email', addr, template, { ...payload, ref }); any = true; }
      if (!noticed.has(title)) { await db.insert(notifications).values({ tenantId: t.id, userId: null, type: template, title, body: String(payload.title ?? '') }); noticed.add(title); any = true; }
      if (any) n++;
    };
    for (const task of late) {
      const project = task.data.projectId ? byId.get(String(task.data.projectId)) : undefined;
      await alert('task_overdue', task, [mail(task.data.assigneeId), mail(project?.data.managerId)], `مهمة متأخرة ${task.code} / Task ${task.code} is overdue`, { code: task.code, title: task.data.title, due: task.data.dueDate, project: project?.data.name ?? '' });
    }
    for (const p of ending) await alert('deadline_soon', p, [mail(p.data.managerId)], `موعد تسليم المشروع ${p.code}: ${p.data.endDate} / Project ${p.code} is due on ${p.data.endDate}`, { code: p.code, title: p.data.name, due: p.data.endDate });
  }
  return n;
}
