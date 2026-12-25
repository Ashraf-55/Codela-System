import { and, count, desc, eq, gte, inArray, sql } from 'drizzle-orm';
import { auditLogs, automationRules, automationRuns, type AutomationAction, type AutomationCondition, type AutomationTrigger, type Db, getOne, runQuery, withTransaction } from '@codela/db';

/** Data functions of automation rules and their runs: the only place that reads or writes these two tables.
 *  The *Now functions are called from inside a record write (the save hooks are synchronous today); the rest are async so the routes do not change
 *  when the data layer moves to PostgreSQL. */
export type RuleRow = typeof automationRules.$inferSelect;
export type RunRow = typeof automationRuns.$inferSelect;
export interface RuleInput { name: string; entity: string; trigger: AutomationTrigger; conditions: AutomationCondition[]; actions: AutomationAction[]; enabled: boolean }

/** Enabled rules of one entity of a business, oldest first (the order they run in). */
export async function enabledRulesNow(db: Db, tenantId: string, entity: string): Promise<RuleRow[]> {
  return await db.select().from(automationRules).where(and(eq(automationRules.tenantId, tenantId), eq(automationRules.entity, entity), eq(automationRules.enabled, true))).orderBy(automationRules.createdAt, automationRules.id);
}
/** Runs that did work (ok or failed) in the last hour: what the per-business rate limit counts. */
export async function workRunsSinceNow(db: Db, tenantId: string, since: string): Promise<number> {
  return (await getOne(db.select({ c: count() }).from(automationRuns).where(and(eq(automationRuns.tenantId, tenantId), gte(automationRuns.createdAt, since), inArray(automationRuns.status, ['ok', 'failed'])))))!.c;
}
/** One run of a rule, with its audit entry (acting member = the rule's owner). Written inside the record's own transaction, so it is kept or rolled back with it. */
export async function recordRunNow(db: Db, run: { tenantId: string; ruleId: string; ownerId: string; entity: string; recordId: string; event: string; status: string; depth: number; detail: Record<string, unknown> }) {
  await db.insert(automationRuns).values({ tenantId: run.tenantId, ruleId: run.ruleId, entity: run.entity, recordId: run.recordId, event: run.event, status: run.status, depth: run.depth, detail: run.detail });
  await db.insert(auditLogs).values({ action: 'automation.run', tenantId: run.tenantId, actorId: run.ownerId, entity: run.entity, entityId: run.recordId, meta: { ruleId: run.ruleId, status: run.status, depth: run.depth } });
}

export async function listRules(db: Db, tenantId: string): Promise<RuleRow[]> {
  return await db.select().from(automationRules).where(eq(automationRules.tenantId, tenantId)).orderBy(automationRules.createdAt, automationRules.id);
}
export async function getRule(db: Db, tenantId: string, id: string): Promise<RuleRow | undefined> {
  return await getOne(db.select().from(automationRules).where(and(eq(automationRules.id, id), eq(automationRules.tenantId, tenantId))));
}
export async function countRules(db: Db, tenantId: string): Promise<number> {
  return (await getOne(db.select({ c: count() }).from(automationRules).where(eq(automationRules.tenantId, tenantId))))!.c;
}
const audit = async (db: Db, action: string, tenantId: string, actorId: string, ruleId: string, meta: Record<string, unknown>) =>
  await runQuery(db.insert(auditLogs).values({ action, tenantId, actorId, entity: 'automationRule', entityId: ruleId, meta }));
export async function insertRule(db: Db, tenantId: string, actorId: string, input: RuleInput): Promise<RuleRow> {
  return await withTransaction(db, async (tx) => {
    const row = await getOne(tx.insert(automationRules).values({ tenantId, ownerId: actorId, ...input }).returning());
    await audit(tx as unknown as Db, 'automation.rule_created', tenantId, actorId, row.id, { name: row.name, entity: row.entity }); return row;
  });
}
/** Saving a rule makes the person who saved it its owner: from then on it acts with their permissions. */
export async function updateRule(db: Db, tenantId: string, actorId: string, id: string, patch: Partial<RuleInput>): Promise<RuleRow | undefined> {
  return await withTransaction(db, async (tx) => {
    const before = await getRule(tx as unknown as Db, tenantId, id);
    const row = await getOne(tx.update(automationRules).set({ ...patch, ownerId: actorId, updatedAt: new Date().toISOString() }).where(and(eq(automationRules.id, id), eq(automationRules.tenantId, tenantId))).returning());
    if (row) await audit(tx as unknown as Db, patch.enabled !== undefined && Object.keys(patch).length === 1 ? (patch.enabled ? 'automation.rule_enabled' : 'automation.rule_disabled') : 'automation.rule_updated', tenantId, actorId, id, { ...{ name: row.name }, ...(before && Object.keys(patch).length > 1 ? { before: { name: before.name, entity: before.entity, trigger: before.trigger, conditions: before.conditions, actions: before.actions, enabled: before.enabled } } : {}) });
    return row;
  });
}
/** Earlier versions of a rule, newest first (the last 20 edits). Each edit keeps what it replaced in its audit entry, so there is no second history table. */
export async function ruleVersions(db: Db, tenantId: string, id: string): Promise<{ id: string; createdAt: string; rule: RuleInput }[]> {
  const rows = await db.select({ id: auditLogs.id, createdAt: auditLogs.createdAt, meta: auditLogs.meta }).from(auditLogs)
    .where(and(eq(auditLogs.tenantId, tenantId), eq(auditLogs.entityId, id), eq(auditLogs.action, 'automation.rule_updated'))).orderBy(sql`rowid desc`).limit(20);
  return rows.flatMap((x) => { const before = (x.meta as { before?: RuleInput } | null)?.before; return before ? [{ id: x.id, createdAt: x.createdAt, rule: before }] : []; });
}
/** Removes the rule only; its run history stays. */
export async function deleteRule(db: Db, tenantId: string, actorId: string, id: string): Promise<boolean> {
  return await withTransaction(db, async (tx) => {
    const row = await getOne(tx.delete(automationRules).where(and(eq(automationRules.id, id), eq(automationRules.tenantId, tenantId))).returning());
    if (row) await audit(tx as unknown as Db, 'automation.rule_deleted', tenantId, actorId, id, { name: row.name, entity: row.entity });
    return !!row;
  });
}
export async function getRun(db: Db, tenantId: string, id: string): Promise<RunRow | undefined> {
  return await getOne(db.select().from(automationRuns).where(and(eq(automationRuns.id, id), eq(automationRuns.tenantId, tenantId))));
}
/** Whether the same rule ran on the same record after this run (insert order: two runs can share a millisecond). */
export async function hasLaterRun(db: Db, run: RunRow): Promise<boolean> {
  return !!(await getOne(db.select({ id: automationRuns.id }).from(automationRuns).where(and(eq(automationRuns.tenantId, run.tenantId), eq(automationRuns.ruleId, run.ruleId), eq(automationRuns.recordId, run.recordId),
    sql`rowid > (select rowid from automation_runs where id = ${run.id})`)).limit(1)));
}
/** Delayed runs whose time has come and that nothing has handled since, across all businesses (for the scheduler). */
export async function dueRuns(db: Db, now: string, limit = 100): Promise<RunRow[]> {
  const waiting = await db.select().from(automationRuns).where(and(eq(automationRuns.status, 'waiting'),
    sql`not exists (select 1 from automation_runs n where n.tenant_id = automation_runs.tenant_id and n.rule_id = automation_runs.rule_id and n.record_id = automation_runs.record_id and n.rowid > automation_runs.rowid)`));
  return waiting.filter((r) => String(r.detail.due) <= now).slice(0, limit);
}
export async function listRuns(db: Db, tenantId: string, ruleId?: string, limit = 100): Promise<RunRow[]> {
  return await db.select().from(automationRuns).where(and(eq(automationRuns.tenantId, tenantId), ruleId ? eq(automationRuns.ruleId, ruleId) : undefined)).orderBy(desc(automationRuns.createdAt)).limit(limit);
}
