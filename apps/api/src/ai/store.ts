import { and, eq, sql } from 'drizzle-orm';
import { aiProposals, aiSettings, aiUsage, auditLogs, type Db, getOne, runQuery } from '@codela/db';

/** Codela AI data access (async, store-like, so the PostgreSQL move changes only these bodies). Audit goes to the one existing audit log. */
export interface AiTenantSettings { enabled: boolean; monthlyBudgetMicros: number | null; medicalConsentAt: string | null; disabledAgents: string[] }
export const monthOf = (d = new Date()) => d.toISOString().slice(0, 7);

export async function settingsOf(db: Db, tenantId: string): Promise<AiTenantSettings> {
  const r = await getOne(db.select().from(aiSettings).where(eq(aiSettings.tenantId, tenantId)));
  return { enabled: !!r?.enabled, monthlyBudgetMicros: r?.monthlyBudgetMicros ?? null, medicalConsentAt: r?.medicalConsentAt ?? null, disabledAgents: r?.disabledAgents ?? [] };
}
export async function saveSettings(db: Db, tenantId: string, userId: string, p: { enabled?: boolean; monthlyBudgetMicros?: number | null; medicalConsent?: boolean; disabledAgents?: string[] }) {
  const cur = await getOne(db.select().from(aiSettings).where(eq(aiSettings.tenantId, tenantId)));
  const next = {
    enabled: p.enabled ?? !!cur?.enabled,
    monthlyBudgetMicros: p.monthlyBudgetMicros !== undefined ? p.monthlyBudgetMicros : cur?.monthlyBudgetMicros ?? null,
    disabledAgents: p.disabledAgents ?? cur?.disabledAgents ?? [],
    medicalConsentAt: p.medicalConsent === undefined ? cur?.medicalConsentAt ?? null : p.medicalConsent ? cur?.medicalConsentAt ?? new Date().toISOString() : null,
    medicalConsentBy: p.medicalConsent === undefined ? cur?.medicalConsentBy ?? null : p.medicalConsent ? cur?.medicalConsentBy ?? userId : null,
  };
  await db.insert(aiSettings).values({ tenantId, ...next }).onConflictDoUpdate({ target: aiSettings.tenantId, set: { ...next, updatedAt: new Date().toISOString() } });
  return settingsOf(db, tenantId);
}

export async function spentMicros(db: Db, tenantId: string, month = monthOf()): Promise<number> {
  return (await getOne(db.select({ c: aiUsage.costMicros }).from(aiUsage).where(and(eq(aiUsage.tenantId, tenantId), eq(aiUsage.month, month)))))?.c ?? 0;
}
export async function addUsage(db: Db, tenantId: string, u: { inputTokens: number; outputTokens: number; costMicros: number; requests: number }, month = monthOf()) {
  await db.insert(aiUsage).values({ tenantId, month, requests: u.requests, inputTokens: u.inputTokens, outputTokens: u.outputTokens, costMicros: u.costMicros })
    .onConflictDoUpdate({ target: [aiUsage.tenantId, aiUsage.month], set: {
      requests: sql`${aiUsage.requests} + ${u.requests}`, inputTokens: sql`${aiUsage.inputTokens} + ${u.inputTokens}`,
      outputTokens: sql`${aiUsage.outputTokens} + ${u.outputTokens}`, costMicros: sql`${aiUsage.costMicros} + ${u.costMicros}`, updatedAt: new Date().toISOString() } });
}

export type ProposalRow = typeof aiProposals.$inferSelect;
export async function createProposal(db: Db, p: { tenantId: string; userId: string; kind: 'create' | 'update' | 'create_many'; entity: string; recordId?: string | null; data: Record<string, unknown> }): Promise<ProposalRow> {
  return await getOne(db.insert(aiProposals).values({ ...p, recordId: p.recordId ?? null }).returning());
}
/** Only the user who was given the suggestion can see or decide it (another user of the same business gets "not found"). */
export async function proposalOf(db: Db, tenantId: string, userId: string, id: string): Promise<ProposalRow | undefined> {
  return await getOne(db.select().from(aiProposals).where(and(eq(aiProposals.id, id), eq(aiProposals.tenantId, tenantId), eq(aiProposals.userId, userId))));
}
/** Moves a pending suggestion on; returns false when it was already decided (a double click confirms once). */
export async function decideProposal(db: Db, id: string, status: 'confirmed' | 'dismissed' | 'failed', resultId?: string): Promise<boolean> {
  return (await runQuery(db.update(aiProposals).set({ status, resultId: resultId ?? null, decidedAt: new Date().toISOString() }).where(and(eq(aiProposals.id, id), eq(aiProposals.status, 'pending'))))).changes > 0;
}
export async function setProposalResult(db: Db, id: string, resultId: string) {
  await db.update(aiProposals).set({ resultId }).where(eq(aiProposals.id, id));
}
/** Back to pending after the route refused it (e.g. a validation error), so the user can still dismiss it. */
export async function reopenProposal(db: Db, id: string) {
  await db.update(aiProposals).set({ status: 'pending', decidedAt: null }).where(eq(aiProposals.id, id));
}

export async function aiAudit(db: Db, a: { tenantId: string; userId: string; action: string; entity?: string; entityId?: string; meta?: Record<string, unknown> }) {
  await db.insert(auditLogs).values({ tenantId: a.tenantId, actorId: a.userId, action: a.action, entity: a.entity ?? 'ai', entityId: a.entityId, meta: a.meta });
}

const DEFAULT_BUDGET_USD = 20;
/** The platform's monthly AI budget per business (AI_MONTHLY_BUDGET_USD); a business may set a lower one, never a higher one. */
export const platformBudgetMicros = (env: NodeJS.ProcessEnv = process.env) => Math.round((Number(env.AI_MONTHLY_BUDGET_USD) > 0 ? Number(env.AI_MONTHLY_BUDGET_USD) : DEFAULT_BUDGET_USD) * 1_000_000);
export const limitOf = (own: number | null) => Math.min(own ?? Infinity, platformBudgetMicros());
