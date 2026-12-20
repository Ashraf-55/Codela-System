import { and, asc, count, desc, eq, gte, inArray, isNotNull, lte } from 'drizzle-orm';
import { auditLogs, automationInstances, automationRuleVersions, automationRules, automationRuns, automationStepLogs, type AutomationAction, type AutomationCondition, type AutomationTrigger, type Db, type WorkflowDef, type WorkflowStep, getOne, runQuery, withTransaction } from '@codela/db';

/** Data functions of automation rules and their runs: the only place that reads or writes these two tables.
 *  The *Now functions are called from inside a record write (the save hooks are synchronous today); the rest are async so the routes do not change
 *  when the data layer moves to PostgreSQL. */
export type RuleRow = typeof automationRules.$inferSelect;
export type RunRow = typeof automationRuns.$inferSelect;
export interface RuleInput { name: string; entity: string; trigger: AutomationTrigger; conditions: AutomationCondition[]; actions: AutomationAction[]; steps?: WorkflowStep[] | null; enabled: boolean }
export type InstanceRow = typeof automationInstances.$inferSelect;
const defOf = (r: { name: string; entity: string; trigger: AutomationTrigger; conditions: AutomationCondition[]; actions: AutomationAction[]; steps?: WorkflowStep[] | null }): WorkflowDef => ({ name: r.name, entity: r.entity, trigger: r.trigger, conditions: r.conditions, actions: r.actions, steps: r.steps ?? null });

/** Enabled rules of one entity of a business, oldest first (the order they run in). */
export async function enabledRulesNow(db: Db, tenantId: string, entity: string): Promise<RuleRow[]> {
  return await db.select().from(automationRules).where(and(eq(automationRules.tenantId, tenantId), eq(automationRules.entity, entity), eq(automationRules.enabled, true))).orderBy(automationRules.createdAt, automationRules.id);
}
/** Runs that did work (ok or failed) in the last hour: what the per-business rate limit counts. */
export async function workRunsSinceNow(db: Db, tenantId: string, since: string): Promise<number> {
  return (await getOne(db.select({ c: count() }).from(automationRuns).where(and(eq(automationRuns.tenantId, tenantId), gte(automationRuns.createdAt, since), inArray(automationRuns.status, ['ok', 'failed', 'started'])))))!.c;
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
    const row = await getOne(tx.insert(automationRules).values({ tenantId, ownerId: actorId, ...input, steps: input.steps ?? null, version: 1, nextRunAt: firstRun(input.trigger) }).returning());
    await runQuery(tx.insert(automationRuleVersions).values({ tenantId, ruleId: row.id, version: 1, def: defOf(row), createdBy: actorId }));
    await audit(tx as unknown as Db, 'automation.rule_created', tenantId, actorId, row.id, { name: row.name, entity: row.entity }); return row;
  });
}
/** Saving a rule makes the person who saved it its owner: from then on it acts with their permissions. */
export async function updateRule(db: Db, tenantId: string, actorId: string, id: string, patch: Partial<RuleInput>): Promise<RuleRow | undefined> {
  return await withTransaction(db, async (tx) => {
    const toggle = patch.enabled !== undefined && Object.keys(patch).length === 1;
    const cur = await getOne(tx.select({ version: automationRules.version }).from(automationRules).where(and(eq(automationRules.id, id), eq(automationRules.tenantId, tenantId))));
    if (!cur) return undefined;
    // a change of the definition is a new version; running workflows finish on the version they started with
    const row = await getOne(tx.update(automationRules).set({ ...patch, ...(toggle ? {} : { steps: patch.steps ?? null, version: cur.version + 1, nextRunAt: patch.trigger ? firstRun(patch.trigger) : null }), ownerId: actorId, updatedAt: new Date().toISOString() }).where(and(eq(automationRules.id, id), eq(automationRules.tenantId, tenantId))).returning());
    if (row && !toggle) await runQuery(tx.insert(automationRuleVersions).values({ tenantId, ruleId: id, version: row.version, def: defOf(row), createdBy: actorId }));
    if (row) await audit(tx as unknown as Db, patch.enabled !== undefined && Object.keys(patch).length === 1 ? (patch.enabled ? 'automation.rule_enabled' : 'automation.rule_disabled') : 'automation.rule_updated', tenantId, actorId, id, { name: row.name });
    return row;
  });
}
/** Removes the rule only; its run history stays. */
export async function deleteRule(db: Db, tenantId: string, actorId: string, id: string): Promise<boolean> {
  return await withTransaction(db, async (tx) => {
    const row = await getOne(tx.delete(automationRules).where(and(eq(automationRules.id, id), eq(automationRules.tenantId, tenantId))).returning());
    if (row) await runQuery(tx.update(automationInstances).set({ status: 'cancelled', wakeAt: null, updatedAt: new Date().toISOString() }) // its open runs stop with it; their history stays
      .where(and(eq(automationInstances.tenantId, tenantId), eq(automationInstances.ruleId, id), inArray(automationInstances.status, ['running', 'queued', 'waiting', 'awaiting_approval']))));
    if (row) await audit(tx as unknown as Db, 'automation.rule_deleted', tenantId, actorId, id, { name: row.name, entity: row.entity });
    return !!row;
  });
}
export async function listRuns(db: Db, tenantId: string, ruleId?: string, limit = 100): Promise<RunRow[]> {
  return await db.select().from(automationRuns).where(and(eq(automationRuns.tenantId, tenantId), ruleId ? eq(automationRuns.ruleId, ruleId) : undefined)).orderBy(desc(automationRuns.createdAt)).limit(limit);
}

// ---------- Automation Studio: versions, runs of workflows, step log ----------
/** A scheduled workflow first runs at once (next worker pass). */
const firstRun = (t: AutomationTrigger) => (t.on === 'schedule' ? new Date().toISOString() : null);
export async function listVersions(db: Db, tenantId: string, ruleId: string) {
  return await db.select().from(automationRuleVersions).where(and(eq(automationRuleVersions.tenantId, tenantId), eq(automationRuleVersions.ruleId, ruleId))).orderBy(desc(automationRuleVersions.version));
}
export async function getVersion(db: Db, tenantId: string, ruleId: string, version: number) {
  return await getOne(db.select().from(automationRuleVersions).where(and(eq(automationRuleVersions.tenantId, tenantId), eq(automationRuleVersions.ruleId, ruleId), eq(automationRuleVersions.version, version))));
}
/** Starts a run of a workflow for one event, or returns undefined when this event already started one (the unique event key). */
export async function createInstance(db: Db, v: { tenantId: string; ruleId: string; version: number; entity: string; recordId: string; eventKey: string; ownerId: string; cursor: string | null }): Promise<InstanceRow | undefined> {
  return await getOne(db.insert(automationInstances).values({ ...v, status: 'running', context: {} }).onConflictDoNothing().returning());
}
export async function getInstance(db: Db, tenantId: string, id: string): Promise<InstanceRow | undefined> {
  return await getOne(db.select().from(automationInstances).where(and(eq(automationInstances.id, id), eq(automationInstances.tenantId, tenantId))));
}
export async function saveInstance(db: Db, id: string, patch: Partial<Pick<InstanceRow, 'status' | 'cursor' | 'context' | 'wakeAt'>>) {
  await runQuery(db.update(automationInstances).set({ ...patch, updatedAt: new Date().toISOString() }).where(eq(automationInstances.id, id)));
}
/** Runs the worker picks up: queued ones (an AI step), and waiting ones (a delay or a retry) whose time has come. Oldest first. */
export async function dueInstances(db: Db, now: string, limit: number): Promise<InstanceRow[]> {
  return await db.select().from(automationInstances).where(and(inArray(automationInstances.status, ['queued', 'waiting']), lte(automationInstances.wakeAt, now))).orderBy(asc(automationInstances.wakeAt)).limit(limit);
}
export async function listInstances(db: Db, tenantId: string, ruleId?: string, limit = 50): Promise<InstanceRow[]> {
  return await db.select().from(automationInstances).where(and(eq(automationInstances.tenantId, tenantId), ruleId ? eq(automationInstances.ruleId, ruleId) : undefined)).orderBy(desc(automationInstances.createdAt)).limit(limit);
}
export async function logStep(db: Db, v: { tenantId: string; instanceId: string; stepId: string; type: string; status: string; detail?: Record<string, unknown> }) {
  await runQuery(db.insert(automationStepLogs).values({ ...v, detail: v.detail ?? {} }));
}
export async function stepLogs(db: Db, tenantId: string, instanceIds: string[]) {
  if (!instanceIds.length) return [];
  return await db.select().from(automationStepLogs).where(and(eq(automationStepLogs.tenantId, tenantId), inArray(automationStepLogs.instanceId, instanceIds))).orderBy(asc(automationStepLogs.createdAt), asc(automationStepLogs.id));
}
/** Enabled scheduled workflows whose time has come. */
export async function dueScheduledRules(db: Db, now: string, limit: number): Promise<RuleRow[]> {
  return await db.select().from(automationRules).where(and(eq(automationRules.enabled, true), isNotNull(automationRules.nextRunAt), lte(automationRules.nextRunAt, now))).orderBy(asc(automationRules.nextRunAt)).limit(limit);
}
export async function setNextRun(db: Db, ruleId: string, at: string) {
  await runQuery(db.update(automationRules).set({ nextRunAt: at }).where(eq(automationRules.id, ruleId)));
}
