import { and, count, desc, eq, gte, inArray } from 'drizzle-orm';
import { auditLogs, automationRules, automationRuns, type AutomationAction, type AutomationCondition, type AutomationTrigger, type Db } from '@codela/db';

/** Data functions of automation rules and their runs: the only place that reads or writes these two tables.
 *  The *Now functions are called from inside a record write (the save hooks are synchronous today); the rest are async so the routes do not change
 *  when the data layer moves to PostgreSQL. */
export type RuleRow = typeof automationRules.$inferSelect;
export type RunRow = typeof automationRuns.$inferSelect;
export interface RuleInput { name: string; entity: string; trigger: AutomationTrigger; conditions: AutomationCondition[]; actions: AutomationAction[]; enabled: boolean }

/** Enabled rules of one entity of a business, oldest first (the order they run in). */
export function enabledRulesNow(db: Db, tenantId: string, entity: string): RuleRow[] {
  return db.select().from(automationRules).where(and(eq(automationRules.tenantId, tenantId), eq(automationRules.entity, entity), eq(automationRules.enabled, true))).orderBy(automationRules.createdAt, automationRules.id).all();
}
/** Runs that did work (ok or failed) in the last hour: what the per-business rate limit counts. */
export function workRunsSinceNow(db: Db, tenantId: string, since: string): number {
  return db.select({ c: count() }).from(automationRuns).where(and(eq(automationRuns.tenantId, tenantId), gte(automationRuns.createdAt, since), inArray(automationRuns.status, ['ok', 'failed']))).get()!.c;
}
/** One run of a rule, with its audit entry (acting member = the rule's owner). Written inside the record's own transaction, so it is kept or rolled back with it. */
export function recordRunNow(db: Db, run: { tenantId: string; ruleId: string; ownerId: string; entity: string; recordId: string; event: string; status: string; depth: number; detail: Record<string, unknown> }) {
  db.insert(automationRuns).values({ tenantId: run.tenantId, ruleId: run.ruleId, entity: run.entity, recordId: run.recordId, event: run.event, status: run.status, depth: run.depth, detail: run.detail }).run();
  db.insert(auditLogs).values({ action: 'automation.run', tenantId: run.tenantId, actorId: run.ownerId, entity: run.entity, entityId: run.recordId, meta: { ruleId: run.ruleId, status: run.status, depth: run.depth } }).run();
}

export async function listRules(db: Db, tenantId: string): Promise<RuleRow[]> {
  return db.select().from(automationRules).where(eq(automationRules.tenantId, tenantId)).orderBy(automationRules.createdAt, automationRules.id).all();
}
export async function getRule(db: Db, tenantId: string, id: string): Promise<RuleRow | undefined> {
  return db.select().from(automationRules).where(and(eq(automationRules.id, id), eq(automationRules.tenantId, tenantId))).get();
}
export async function countRules(db: Db, tenantId: string): Promise<number> {
  return db.select({ c: count() }).from(automationRules).where(eq(automationRules.tenantId, tenantId)).get()!.c;
}
const audit = (db: Db, action: string, tenantId: string, actorId: string, ruleId: string, meta: Record<string, unknown>) =>
  db.insert(auditLogs).values({ action, tenantId, actorId, entity: 'automationRule', entityId: ruleId, meta }).run();
export async function insertRule(db: Db, tenantId: string, actorId: string, input: RuleInput): Promise<RuleRow> {
  return db.transaction((tx) => {
    const row = tx.insert(automationRules).values({ tenantId, ownerId: actorId, ...input }).returning().get();
    audit(tx as unknown as Db, 'automation.rule_created', tenantId, actorId, row.id, { name: row.name, entity: row.entity }); return row;
  });
}
/** Saving a rule makes the person who saved it its owner: from then on it acts with their permissions. */
export async function updateRule(db: Db, tenantId: string, actorId: string, id: string, patch: Partial<RuleInput>): Promise<RuleRow | undefined> {
  return db.transaction((tx) => {
    const row = tx.update(automationRules).set({ ...patch, ownerId: actorId, updatedAt: new Date().toISOString() }).where(and(eq(automationRules.id, id), eq(automationRules.tenantId, tenantId))).returning().get();
    if (row) audit(tx as unknown as Db, patch.enabled !== undefined && Object.keys(patch).length === 1 ? (patch.enabled ? 'automation.rule_enabled' : 'automation.rule_disabled') : 'automation.rule_updated', tenantId, actorId, id, { name: row.name });
    return row;
  });
}
/** Removes the rule only; its run history stays. */
export async function deleteRule(db: Db, tenantId: string, actorId: string, id: string): Promise<boolean> {
  return db.transaction((tx) => {
    const row = tx.delete(automationRules).where(and(eq(automationRules.id, id), eq(automationRules.tenantId, tenantId))).returning().get();
    if (row) audit(tx as unknown as Db, 'automation.rule_deleted', tenantId, actorId, id, { name: row.name, entity: row.entity });
    return !!row;
  });
}
export async function listRuns(db: Db, tenantId: string, ruleId?: string, limit = 100): Promise<RunRow[]> {
  return db.select().from(automationRuns).where(and(eq(automationRuns.tenantId, tenantId), ruleId ? eq(automationRuns.ruleId, ruleId) : undefined)).orderBy(desc(automationRuns.createdAt)).limit(limit).all();
}
