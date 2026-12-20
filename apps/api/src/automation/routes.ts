import { Router } from 'express';
import { z } from 'zod';
import { and, eq } from 'drizzle-orm';
import { memberships, roles, users, webhookEndpoints, type Db, type WorkflowStep } from '@codela/db';
import { requirePermission } from '../auth';
import { conflict, notFound } from '../errors';
import { productOf } from '../products/routes';
import { MAX_RULES, approvalsFor, decideApproval, validateRule, workflowTemplates } from './engine';
import { countRules, deleteRule, getRule, getVersion, insertRule, listInstances, listRules, listRuns, listVersions, stepLogs, updateRule, type RuleInput } from './store';

const value = z.union([z.string().max(1000), z.number(), z.boolean(), z.null()]);
const condition = z.object({ field: z.string().max(60), op: z.enum(['eq', 'neq', 'gt', 'gte', 'lt', 'lte', 'contains', 'empty', 'not_empty']), value: value.optional() });
const action = z.discriminatedUnion('type', [
  z.object({ type: z.literal('notify_team'), title: z.string().max(400), body: z.string().max(2000).optional() }),
  z.object({ type: z.literal('notify_customer'), via: z.string().max(60).optional() }),
  z.object({ type: z.literal('set_field'), field: z.string().max(60), value }),
  z.object({ type: z.literal('send_webhook'), endpointId: z.string().max(60) }),
  z.object({ type: z.literal('create_record'), entity: z.string().max(60), data: z.record(z.string().max(60), z.union([z.object({ value }), z.object({ from: z.string().max(60) })])) }),
]);
const retry = z.object({ times: z.number().int(), backoffMinutes: z.number().int() }).optional();
const id = z.string().max(40).optional();
const step: z.ZodType<WorkflowStep> = z.lazy(() => z.discriminatedUnion('type', [
  z.object({ id, type: z.literal('action'), action, retry, onError: z.array(step).max(10).optional() }),
  z.object({ id, type: z.literal('if'), conditions: z.array(condition).max(10), then: z.array(step).max(30).default([]), else: z.array(step).max(30).default([]) }),
  z.object({ id, type: z.literal('approval'), title: z.string().max(400), assignee: z.object({ role: z.string().max(60).optional(), userId: z.string().max(60).optional() }) }),
  z.object({ id, type: z.literal('delay'), amount: z.number().int(), unit: z.enum(['minutes', 'hours', 'days']) }),
  z.object({ id, type: z.literal('ai'), task: z.enum(['summarise', 'classify']), labels: z.array(z.string().max(60)).max(20).optional(), saveTo: z.string().max(60).optional(), retry, onError: z.array(step).max(10).optional() }),
])) as unknown as z.ZodType<WorkflowStep>;
const body = z.object({
  name: z.string().trim().min(1).max(120),
  entity: z.string().min(1).max(60),
  trigger: z.object({ on: z.enum(['created', 'updated', 'status_changed', 'field_matches', 'schedule']), field: z.string().max(60).optional(), from: z.string().max(60).optional(), to: z.string().max(60).optional(), every: z.enum(['hour', 'day', 'week']).optional() }),
  conditions: z.array(condition).max(20).default([]),
  actions: z.array(action).max(20).default([]),
  steps: z.array(step).max(30).nullable().optional(),
  enabled: z.boolean().default(true),
});

/** Automation rules and workflows of a business (Settings -> Automations). Managing them needs tenant.settings; each then acts with its owner's
 *  permissions. Approval requests are answered by the person or role they are assigned to (from the dashboard). */
export function automationRouter(db: Db) {
  const r = Router();
  const guard = requirePermission('tenant.settings');
  /** The business's active webhook endpoints (Settings -> Developers), the only places a rule may send a record to. */
  const endpoints = async (tenantId: string) => await db.select({ id: webhookEndpoints.id, url: webhookEndpoints.url, description: webhookEndpoints.description }).from(webhookEndpoints)
    .where(and(eq(webhookEndpoints.tenantId, tenantId), eq(webhookEndpoints.status, 'active')));
  /** Who an approval can go to: the business's roles, and its active team members. */
  const people = async (tenantId: string) => ({
    roles: (await db.select({ name: roles.name }).from(roles).where(eq(roles.tenantId, tenantId))).map((x) => x.name),
    users: await db.select({ id: users.id, name: users.name }).from(memberships).innerJoin(users, eq(users.id, memberships.userId)).where(and(eq(memberships.tenantId, tenantId), eq(memberships.status, 'active'), eq(users.status, 'active'))),
  });
  const opts = async (tenantId: string) => { const pp = await people(tenantId); return { webhooks: new Set((await endpoints(tenantId)).map((e) => e.id)), roles: new Set(pp.roles), users: new Set(pp.users.map((u) => u.id)) }; };
  const check = async (tenantId: string, input: RuleInput) => validateRule(await productOf(db, tenantId), input, await opts(tenantId));
  r.get('/automations', guard, async (req, res, next) => {
    try { const t = req.auth!.tenantId; res.json({ data: await listRules(db, t), meta: { maxRules: MAX_RULES, webhooks: (await endpoints(t)).map((e) => ({ id: e.id, label: e.description || new URL(e.url).host })), ...(await people(t)) } }); } catch (e) { next(e); }
  });
  r.get('/automations/runs', guard, async (req, res, next) => {
    try { res.json({ data: await listRuns(db, req.auth!.tenantId, typeof req.query.ruleId === 'string' ? req.query.ruleId : undefined) }); } catch (e) { next(e); }
  });
  /** Runs of workflows, each with what every step did. */
  r.get('/automations/instances', guard, async (req, res, next) => {
    try {
      const t = req.auth!.tenantId; const list = await listInstances(db, t, typeof req.query.ruleId === 'string' ? req.query.ruleId : undefined);
      const logs = await stepLogs(db, t, list.map((x) => x.id));
      res.json({ data: list.map((x) => ({ ...x, steps: logs.filter((l) => l.instanceId === x.id) })) });
    } catch (e) { next(e); }
  });
  /** Five ready-made workflows for a record type, already checked against the business's own fields. */
  r.get('/automations/templates', guard, async (req, res, next) => {
    try {
      const t = req.auth!.tenantId; const p = await productOf(db, t); const o = await opts(t);
      const def = p.entities.find((e) => e.key === String(req.query.entity ?? '')) ?? p.entities[0];
      const out = workflowTemplates(p, def, { webhooks: [...o.webhooks], roles: [...o.roles] }).flatMap((x) => { try { return [{ key: x.key, labelAr: x.labelAr, labelEn: x.labelEn, rule: validateRule(p, x.rule, o) }]; } catch { return []; } });
      res.json({ data: out });
    } catch (e) { next(e); }
  });
  r.post('/automations', guard, async (req, res, next) => {
    try {
      const t = req.auth!.tenantId; const input = await check(t, body.parse(req.body) as RuleInput);
      if ((await countRules(db, t)) >= MAX_RULES) throw conflict('This business has reached the maximum number of rules');
      res.status(201).json({ data: await insertRule(db, t, req.auth!.userId, input) });
    } catch (e) { next(e); }
  });
  r.patch('/automations/:id', guard, async (req, res, next) => {
    try {
      const t = req.auth!.tenantId; const cur = await getRule(db, t, String(req.params.id)); if (!cur) throw notFound('Rule not found');
      // switching a rule on or off alone keeps everything else; any other change is checked again as a whole rule (and is a new version)
      const onlyToggle = req.body && typeof req.body === 'object' && Object.keys(req.body).length === 1 && typeof req.body.enabled === 'boolean';
      const patch: Partial<RuleInput> = onlyToggle ? { enabled: req.body.enabled as boolean } : await check(t, body.parse({ ...cur, ...req.body }) as RuleInput);
      res.json({ data: await updateRule(db, t, req.auth!.userId, cur.id, patch) });
    } catch (e) { next(e); }
  });
  r.get('/automations/:id/versions', guard, async (req, res, next) => {
    try { const t = req.auth!.tenantId; if (!(await getRule(db, t, String(req.params.id)))) throw notFound('Rule not found'); res.json({ data: await listVersions(db, t, String(req.params.id)) }); } catch (e) { next(e); }
  });
  /** Going back to an older version saves it again as the newest one (checked against today's fields); nothing is overwritten. */
  r.post('/automations/:id/rollback', guard, async (req, res, next) => {
    try {
      const t = req.auth!.tenantId; const b = z.object({ version: z.number().int().min(1) }).parse(req.body);
      const cur = await getRule(db, t, String(req.params.id)); if (!cur) throw notFound('Rule not found');
      const v = await getVersion(db, t, cur.id, b.version); if (!v) throw notFound('Version not found');
      const input = await check(t, body.parse({ ...v.def, enabled: cur.enabled }) as RuleInput);
      res.json({ data: await updateRule(db, t, req.auth!.userId, cur.id, input) });
    } catch (e) { next(e); }
  });
  r.delete('/automations/:id', guard, async (req, res, next) => {
    try { if (!(await deleteRule(db, req.auth!.tenantId, req.auth!.userId, String(req.params.id)))) throw notFound('Rule not found'); res.json({ data: { ok: true } }); } catch (e) { next(e); }
  });
  // approvals: any signed-in member, for requests assigned to them or their role
  r.get('/automations/approvals', async (req, res, next) => {
    try { const a = req.auth!; res.json({ data: await approvalsFor(db, a.tenantId, a.userId, a.roleName) }); } catch (e) { next(e); }
  });
  r.post('/automations/approvals/:id', async (req, res, next) => {
    try {
      const a = req.auth!; const b = z.object({ approve: z.boolean() }).parse(req.body);
      res.json({ data: { status: await decideApproval(db, a.tenantId, a.userId, a.permissions, a.roleName, String(req.params.id), b.approve, productOf) } });
    } catch (e) { next(e); }
  });
  return r;
}
