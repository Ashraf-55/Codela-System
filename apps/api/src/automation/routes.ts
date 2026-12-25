import { Router } from 'express';
import { z } from 'zod';
import { and, eq } from 'drizzle-orm';
import { webhookEndpoints, type Db } from '@codela/db';
import { requirePermission } from '../auth';
import { conflict, notFound } from '../errors';
import { requireFeature } from '../feature-flags';
import { assertWithinLimit } from '../entitlements';
import { resumeAutomation } from '../products/store';
import { productOf } from '../products/routes';
import { MAX_RULES, validateRule } from './engine';
import { countRules, deleteRule, getRule, insertRule, listRules, listRuns, ruleVersions, updateRule, type RuleInput } from './store';

const value = z.union([z.string().max(1000), z.number(), z.boolean(), z.null()]);
const body = z.object({
  name: z.string().trim().min(1).max(120),
  entity: z.string().min(1).max(60),
  trigger: z.object({ on: z.enum(['created', 'status_changed', 'field_matches']), field: z.string().max(60).optional(), from: z.string().max(60).optional(), to: z.string().max(60).optional() }),
  conditions: z.array(z.object({ field: z.string().max(60), op: z.enum(['eq', 'neq', 'gt', 'gte', 'lt', 'lte', 'contains', 'empty', 'not_empty']), value: value.optional() })).max(20).default([]),
  actions: z.array(z.discriminatedUnion('type', [
    z.object({ otherwise: z.boolean().optional(), type: z.literal('notify_team'), title: z.string().max(400), body: z.string().max(2000).optional() }),
    z.object({ otherwise: z.boolean().optional(), type: z.literal('delay'), days: z.number().int() }),
    z.object({ otherwise: z.boolean().optional(), type: z.literal('approval') }),
    z.object({ otherwise: z.boolean().optional(), type: z.literal('ai_note'), prompt: z.string().max(600) }),
    z.object({ otherwise: z.boolean().optional(), type: z.literal('notify_customer'), via: z.string().max(60).optional() }),
    z.object({ otherwise: z.boolean().optional(), type: z.literal('set_field'), field: z.string().max(60), value }),
    z.object({ otherwise: z.boolean().optional(), type: z.literal('send_webhook'), endpointId: z.string().max(60) }),
    z.object({ otherwise: z.boolean().optional(), type: z.literal('create_record'), entity: z.string().max(60), data: z.record(z.string().max(60), z.union([z.object({ value }), z.object({ from: z.string().max(60) })])) }),
  ])).max(20),
  enabled: z.boolean().default(true),
});

/** Automation rules of a business (Settings -> Automations). Managing them needs tenant.settings; each rule then acts with its owner's permissions. */
export function automationRouter(db: Db) {
  const r = Router();
  const guard = requirePermission('tenant.settings');
  r.use('/automations', requireFeature(db, 'automation'));
  /** The business's active webhook endpoints (Settings -> Developers), the only places a rule may send a record to. */
  const endpoints = (tenantId: string) => db.select({ id: webhookEndpoints.id, url: webhookEndpoints.url, description: webhookEndpoints.description }).from(webhookEndpoints)
    .where(and(eq(webhookEndpoints.tenantId, tenantId), eq(webhookEndpoints.status, 'active')));
  const check = async (tenantId: string, input: RuleInput) => validateRule(await productOf(db, tenantId), input, { webhooks: new Set((await endpoints(tenantId)).map((e) => e.id)) });
  r.get('/automations', guard, async (req, res, next) => {
    try { res.json({ data: await listRules(db, req.auth!.tenantId), meta: { maxRules: MAX_RULES, webhooks: (await endpoints(req.auth!.tenantId)).map((e) => ({ id: e.id, label: e.description || new URL(e.url).host })) } }); } catch (e) { next(e); }
  });
  r.get('/automations/runs', guard, async (req, res, next) => {
    try { res.json({ data: await listRuns(db, req.auth!.tenantId, typeof req.query.ruleId === 'string' ? req.query.ruleId : undefined) }); } catch (e) { next(e); }
  });
  for (const decision of ['retry', 'approve', 'reject'] as const) r.post(`/automations/runs/:id/${decision}`, guard, async (req, res, next) => {
    try {
      const t = req.auth!.tenantId; await resumeAutomation({ db, tenantId: t, userId: req.auth!.userId, product: await productOf(db, t) }, db, String(req.params.id), decision);
      res.json({ data: { ok: true } });
    } catch (e) { next(e); }
  });
  r.post('/automations', guard, async (req, res, next) => {
    try {
      const t = req.auth!.tenantId; const input = await check(t, body.parse(req.body) as RuleInput);
      if ((await countRules(db, t)) >= MAX_RULES) throw conflict('This business has reached the maximum number of rules');
      await assertWithinLimit(db, t, 'maxAutomationRules'); // the plan's own limit, when it sets one
      res.status(201).json({ data: await insertRule(db, t, req.auth!.userId, input) });
    } catch (e) { next(e); }
  });
  r.patch('/automations/:id', guard, async (req, res, next) => {
    try {
      const t = req.auth!.tenantId; const cur = await getRule(db, t, String(req.params.id)); if (!cur) throw notFound('Rule not found');
      // switching a rule on or off alone keeps everything else; any other change is checked again as a whole rule
      const onlyToggle = req.body && typeof req.body === 'object' && Object.keys(req.body).length === 1 && typeof req.body.enabled === 'boolean';
      const patch: Partial<RuleInput> = onlyToggle ? { enabled: req.body.enabled as boolean } : await check(t, body.parse({ ...cur, ...req.body }) as RuleInput);
      res.json({ data: await updateRule(db, t, req.auth!.userId, cur.id, patch) });
    } catch (e) { next(e); }
  });
  r.get('/automations/:id/versions', guard, async (req, res, next) => {
    try { res.json({ data: await ruleVersions(db, req.auth!.tenantId, String(req.params.id)) }); } catch (e) { next(e); }
  });
  r.post('/automations/:id/restore', guard, async (req, res, next) => {
    try {
      const t = req.auth!.tenantId; const cur = await getRule(db, t, String(req.params.id)); if (!cur) throw notFound('Rule not found');
      const versions = await ruleVersions(db, t, cur.id); const want = z.object({ versionId: z.string().optional() }).parse(req.body ?? {}).versionId;
      const old = (want ? versions.find((v) => v.id === want) : versions[0])?.rule; if (!old) throw conflict('This rule has no earlier version');
      // checked again like a new save (fields may have changed since); on / off stays as it is now
      res.json({ data: await updateRule(db, t, req.auth!.userId, cur.id, await check(t, { ...old, enabled: cur.enabled })) });
    } catch (e) { next(e); }
  });
  r.delete('/automations/:id', guard, async (req, res, next) => {
    try { if (!(await deleteRule(db, req.auth!.tenantId, req.auth!.userId, String(req.params.id)))) throw notFound('Rule not found'); res.json({ data: { ok: true } }); } catch (e) { next(e); }
  });
  return r;
}
