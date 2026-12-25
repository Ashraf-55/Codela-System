import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import { getOne, webhookEndpoints } from '@codela/db';
import type { AutomationAction, AutomationCondition, AutomationTrigger, AutomationValue, Db } from '@codela/db';
import { hasPermission } from '@codela/shared';
import { HttpError } from '../errors';
import { activeRole } from '../access';
import { notifyTenant } from '../notify';
import { assertWithinLimit } from '../entitlements';
import { validateData, type EntityDef, type FieldDef, type HookCtx, type ProductDef, type RecordRow } from '../products/framework';
import { messageAboutRecord } from '../products/status-notify';
import { withCustomFields } from '../products/custom-fields';
import { enqueueWebhook } from '../outbox';
import { eventData } from '../connect/events';
import { enabledRulesNow, getRule, getRun, hasLaterRun, recordRunNow, workRunsSinceNow, type RuleInput, type RuleRow } from './store';
import { withTransaction } from '@codela/db';
import { mapSeq } from '../async-seq';

/* Automation rules ("when X happens, do Y") written by a business. They run on the one record-event point, products/store.ts `recordEvent`,
 * which also queues the webhooks (Codela Connect): every create and update, inside the record's own transaction. Each rule's actions run in a savepoint, so a failing rule is logged and rolled back alone
 * and never undoes the save that triggered it. Actions go through the normal create / update paths (validation, flows, hooks, audit) with the
 * permissions of the rule's owner, checked at run time. */

export const MAX_DEPTH = 3; // a rule's action may trigger rules, which may trigger rules - no further
export const MAX_ACTIONS = 5;
export const MAX_CONDITIONS = 5;
export const MAX_RULES = 50;
export const runsPerHour = () => Math.max(1, Number(process.env.AUTOMATION_RUNS_PER_HOUR) || 500);
const OPS = ['eq', 'neq', 'gt', 'gte', 'lt', 'lte', 'contains', 'empty', 'not_empty'] as const;

type Op = { action: 'create' | 'update'; record: RecordRow; previous?: RecordRow };
type Ctx = { db: Db; tenantId: string; userId: string | null; product: ProductDef };
/** The normal create / update paths (products/store.ts), handed in by the event point so this module never imports the store back. */
export interface Writes { create: (c: Ctx, def: EntityDef, input: unknown) => Promise<RecordRow>; update: (c: Ctx, def: EntityDef, id: string, input: unknown) => Promise<RecordRow> }
interface Chain { depth: number; fired: Set<string> }
const chain = new AsyncLocalStorage<Chain>();

// ---------- matching ----------
const isEmpty = (v: unknown) => v === undefined || v === null || v === '';
function condHolds(def: EntityDef, data: Record<string, unknown>, c: AutomationCondition): boolean {
  const v = data[c.field]; const f = def.fields[c.field];
  if (c.op === 'empty') return isEmpty(v);
  if (c.op === 'not_empty') return !isEmpty(v);
  if (isEmpty(v)) return c.op === 'neq' ? !isEmpty(c.value) : false;
  const num = f?.type === 'int' || f?.type === 'money';
  const a = num ? Number(v) : f?.type === 'bool' ? v === true : String(v);
  const b = num ? Number(c.value) : f?.type === 'bool' ? c.value === true : String(c.value ?? '');
  switch (c.op) {
    case 'eq': return a === b;
    case 'neq': return a !== b;
    case 'contains': return String(v).toLowerCase().includes(String(c.value ?? '').toLowerCase());
    case 'gt': return a > b; case 'gte': return a >= b; case 'lt': return a < b; case 'lte': return a <= b;
  }
  return false;
}
const allHold = (def: EntityDef, data: Record<string, unknown>, cs: AutomationCondition[]) => cs.every((c) => condHolds(def, data, c));

/** Whether a rule's trigger and conditions match this save. A field condition fires when it becomes true (not on every later save while it stays true). */
export function ruleMatches(def: EntityDef, rule: Pick<RuleRow, 'trigger' | 'conditions'>, op: Op): boolean {
  const t = rule.trigger; const data = op.record.data;
  if (t.on === 'created') return op.action === 'create' && allHold(def, data, rule.conditions);
  if (t.on === 'status_changed') {
    if (op.action !== 'update' || !op.previous) return false;
    const field = t.field ?? 'status'; const before = op.previous.data[field], after = data[field];
    if (before === after) return false;
    if (t.from && String(before ?? '') !== t.from) return false;
    if (t.to && String(after ?? '') !== t.to) return false;
    return allHold(def, data, rule.conditions);
  }
  if (t.on === 'field_matches') return allHold(def, data, rule.conditions) && !(op.previous && allHold(def, op.previous.data, rule.conditions));
  return false;
}

// ---------- running ----------
const titleOf = (def: EntityDef, r: RecordRow) => (def.titleField === '$code' ? r.code : r.data[def.titleField]) ?? r.code ?? '';
const fill = (text: string, def: EntityDef, r: RecordRow) => text.replace(/\{(code|title|status)\}/g, (_m, k: string) => String(k === 'code' ? r.code ?? '' : k === 'title' ? titleOf(def, r) : r.data.status ?? ''));
const valueOf = (v: AutomationValue, r: RecordRow) => ('from' in v ? (v.from === '$id' ? r.id : v.from === '$code' ? r.code : r.data[v.from]) : v.value);
const entityOf = (p: ProductDef, key: string) => p.entities.find((e) => e.key === key);
/** The person a record is about: the record itself when it carries an e-mail or phone, else the first linked record that does (or the one named by `via`). */
async function contactOf(ctx: HookCtx, def: EntityDef, r: RecordRow, via?: string): Promise<Record<string, unknown> | undefined> {
  const has = (d?: Record<string, unknown>) => !!d && (typeof d.email === 'string' || typeof d.phone === 'string');
  if (via) return def.fields[via]?.type === 'ref' && typeof r.data[via] === 'string' ? (await ctx.get(String(r.data[via])))?.data : undefined;
  if (has(r.data)) return r.data;
  for (const [k, f] of Object.entries(def.fields)) if (f.type === 'ref' && typeof r.data[k] === 'string') { const d = (await ctx.get(String(r.data[k])))?.data; if (has(d)) return d; }
  return undefined;
}

/** What each action needs from the owner's permissions, checked when the rule runs (a demoted or removed owner stops the rule). */
import { aiNote } from './ai-step';
import { featureOn } from '../feature-flags';
function permissionFor(p: ProductDef, def: EntityDef, a: AutomationAction): string | null {
  if (a.type === 'notify_team' || a.type === 'approval' || a.type === 'delay' || a.type === 'ai_note') return null;
  if (a.type === 'notify_customer') return `${def.module}.read`;
  if (a.type === 'send_webhook') return 'developers.manage'; // the record leaves the system: only someone who may manage the business's webhooks
  if (a.type === 'set_field') return def.approvals?.field === a.field && def.approvals.values.includes(String(a.value)) ? `${def.module}.approve` : `${def.module}.update`;
  const target = entityOf(p, a.entity); return target ? `${target.module}.create` : '-';
}

async function runAction(ctx: HookCtx, w: Writes, p: ProductDef, def: EntityDef, rec: RecordRow, ownerId: string, a: AutomationAction, ruleId: string, aiText?: string): Promise<Record<string, unknown>> {
  const c: Ctx = { db: ctx.db, tenantId: ctx.tenantId, userId: ownerId, product: p };
  switch (a.type) {
    case 'approval': case 'delay': return { type: a.type };
    case 'notify_team': await notifyTenant(ctx.db, ctx.tenantId, 'automation', fill(a.title, def, rec).slice(0, 200), fill(a.body ?? '', def, rec).slice(0, 1000)); return { type: a.type };
    case 'ai_note': await notifyTenant(ctx.db, ctx.tenantId, 'automation', `✨ ${titleOf(def, rec)}`.slice(0, 200), (aiText ?? '').slice(0, 1000)); return { type: a.type };
    case 'notify_customer': {
      const person = await contactOf(ctx, def, rec, a.via); const channel = person ? await messageAboutRecord(ctx, rec, person, { status: String(rec.data.status ?? ''), title: titleOf(def, rec) }) : null;
      if (!channel) throw new HttpError(422, 'NO_CONTACT', 'This record has no customer e-mail or phone to message');
      return { type: a.type, channel };
    }
    case 'set_field': { await w.update(c, def, rec.id, { [a.field]: a.value }); return { type: a.type, field: a.field }; }
    case 'send_webhook': {
      const ep = await getOne(ctx.db.select({ id: webhookEndpoints.id, status: webhookEndpoints.status }).from(webhookEndpoints).where(and(eq(webhookEndpoints.id, a.endpointId), eq(webhookEndpoints.tenantId, ctx.tenantId))));
      if (!ep) throw new HttpError(404, 'NOT_FOUND', 'Webhook endpoint not found');
      if (ep.status !== 'active') throw new HttpError(409, 'CONFLICT', 'Switch the endpoint on first');
      const type = 'automation.triggered'; // a delivery like any other: signed, retried and logged by the webhook outbox; the same record shape as the record events
      const deliveryId = await enqueueWebhook(ctx.db, ctx.tenantId, ep.id, type, { id: randomUUID(), type, createdAt: new Date().toISOString(), rule: { id: ruleId }, data: eventData(def, rec) });
      return { type: a.type, endpointId: ep.id, deliveryId };
    }
    case 'create_record': {
      const target = entityOf(p, a.entity)!; await assertWithinLimit(ctx.db, ctx.tenantId, 'maxRecords');
      const made = await w.create(c, target, Object.fromEntries(Object.entries(a.data).map(([k, v]) => [k, valueOf(v, rec)])));
      return { type: a.type, entity: a.entity, recordId: made.id, code: made.code };
    }
  }
}
const errorOf = (e: unknown) => (e instanceof HttpError ? { code: e.code, message: e.message.slice(0, 300), ...(e.fields ? { fields: Object.keys(e.fields) } : {}) } : { code: 'ERROR', message: String((e as Error)?.message ?? e).slice(0, 300) });

/** `approval` and `delay` say when a rule runs; every other action says what it does. */
const isStep = (a: AutomationAction) => a.type === 'approval' || a.type === 'delay';
const needsApproval = (rule: Pick<RuleRow, 'actions'>) => rule.actions.some((a) => a.type === 'approval');

type Branch = 'then' | 'else';
const hasElse = (rule: Pick<RuleRow, 'actions' | 'trigger'>) => rule.trigger.on !== 'field_matches' && rule.actions.some((a) => a.otherwise);
/** Which branch of the rule this event takes: `then` when it matches, `else` when only its conditions fail, otherwise none. */
function branchOf(def: EntityDef, rule: Pick<RuleRow, 'trigger' | 'conditions' | 'actions'>, op: Op): Branch | null {
  if (ruleMatches(def, rule, op)) return 'then';
  return hasElse(rule) && ruleMatches(def, { trigger: rule.trigger, conditions: [] }, op) ? 'else' : null;
}
const inBranch = (rule: Pick<RuleRow, 'actions'>, branch: Branch) => rule.actions.filter((a) => !isStep(a) && !!a.otherwise === (branch === 'else'));

/** One rule on one record: the owner's permissions, then the actions in a savepoint. Shared by the save event and the manual retry. */
async function execute(ctx: HookCtx, w: Writes, p: ProductDef, def: EntityDef, rec: RecordRow, rule: RuleRow, cur: Chain, log: (status: string, detail?: Record<string, unknown>) => Promise<void>, branch: Branch, approved = false): Promise<void> {
  const delay = rule.actions.find((a) => a.type === 'delay');
  if (!approved && delay?.type === 'delay') { await log('waiting', { due: new Date(Date.now() + delay.days * 86_400_000).toISOString() }); return; }
  if (!approved && needsApproval(rule)) {
    await log('pending');
    await notifyTenant(ctx.db, ctx.tenantId, 'automation', rule.name, `${titleOf(def, rec)}: بانتظار الموافقة / waiting for approval`.slice(0, 1000));
    return;
  }
  const access = await activeRole(ctx.db, rule.ownerId, ctx.tenantId);
  const missing = !access ? 'owner_inactive' : inBranch(rule, branch).map((a) => permissionFor(p, def, a)).find((perm) => perm && !hasPermission(access.permissions, perm));
  if (missing) { await log('no_permission', { missing }); return; }
  try {
    // the AI call happens before the savepoint opens, so a slow answer never holds the database
    const mine = inBranch(rule, branch); const texts = new Map<AutomationAction, string>();
    for (const a of mine) if (a.type === 'ai_note') texts.set(a, await aiNote(ctx.db, ctx.tenantId, p.slug, a.prompt, eventData(def, rec)));
    const done = await chain.run({ depth: cur.depth + 1, fired: cur.fired }, async () => await withTransaction(ctx.db, async (tx) => {
      const inner: HookCtx = { ...ctx, db: tx as unknown as Db };
      return await mapSeq(inBranch(rule, branch), async (a) => await runAction(inner, w, p, def, rec, rule.ownerId, a, rule.id, texts.get(a)));
    }));
    await log('ok', { actions: done });
  } catch (e) { await log('failed', { error: errorOf(e) }); }
}

export type Decision = 'retry' | 'approve' | 'reject' | 'timer';
/** Retries a failed run, or approves / rejects a waiting one. */
/** Runs a failed run's rule again on the same record. Failed actions were rolled back, so nothing is done twice; a later run of the pair blocks it. */
export async function resumeRun(ctx: HookCtx, w: Writes, shared: ProductDef, runId: string, decision: Decision): Promise<void> {
  const run = await getRun(ctx.db, ctx.tenantId, runId); if (!run) throw new HttpError(404, 'NOT_FOUND', 'Run not found');
  const wanted = decision === 'retry' ? 'failed' : decision === 'timer' ? 'waiting' : 'pending';
  if (run.status !== wanted || await hasLaterRun(ctx.db, run)) throw new HttpError(409, 'CONFLICT', 'This run was already handled');
  if (!(await featureOn(ctx.db, ctx.tenantId, 'automation'))) throw new HttpError(409, 'CONFLICT', 'Switch the rule on first');
  const rule = await getRule(ctx.db, ctx.tenantId, run.ruleId); if (!rule?.enabled) throw new HttpError(409, 'CONFLICT', 'Switch the rule on first');
  const log = async (status: string, detail: Record<string, unknown> = {}) => await recordRunNow(ctx.db, { tenantId: ctx.tenantId, ruleId: rule.id, ownerId: rule.ownerId, entity: run.entity, recordId: run.recordId, event: run.event, status, depth: 0, detail });
  if (decision === 'reject') { await log('rejected'); return; }
  const p = await withCustomFields(ctx.db, ctx.tenantId, shared); const def = entityOf(p, run.entity); const rec = await ctx.get(run.recordId);
  if (!def || !rec || rec.entityType !== def.key) throw new HttpError(404, 'NOT_FOUND', 'The record no longer exists');
  const tr = rule.trigger;
  const moved = !(tr.on === 'status_changed' && tr.to && rec.data[tr.field ?? 'status'] !== tr.to);
  const branch: Branch | null = !moved ? null : allHold(def, rec.data, rule.conditions) ? 'then' : hasElse(rule) ? 'else' : null;
  if (!branch) throw new HttpError(409, 'CONFLICT', 'The record no longer meets the rule conditions');
  if (await workRunsSinceNow(ctx.db, ctx.tenantId, new Date(Date.now() - 3_600_000).toISOString()) >= runsPerHour()) throw new HttpError(429, 'RATE_LIMITED', 'Too many rule runs this hour');
  await execute(ctx, w, p, def, rec, rule, { depth: 0, fired: new Set([`${rule.id}:${rec.id}`]) }, log, branch, decision === 'approve' || decision === 'timer');
}

/** Rules already run in a top-level transaction: a hook that patches the record it is saving makes a second event in the same save, and a rule acts once. */
const firedIn = new WeakMap<object, Set<string>>();
/** Runs the business's enabled rules of this entity that match this record event; true when any rule was considered. Called from store.ts `recordEvent` only. */
export async function runAutomations(ctx: HookCtx, w: Writes, shared: ProductDef, sharedDef: EntityDef, op: Op): Promise<boolean> {
  if (!ctx?.db || !ctx.tenantId) return false;
  const found = await enabledRulesNow(ctx.db, ctx.tenantId, sharedDef.key); if (!found.length) return false; // one indexed read when the business has no rule here
  if (!(await featureOn(ctx.db, ctx.tenantId, 'automation'))) return false; // switched off by the platform
  const p = await withCustomFields(ctx.db, ctx.tenantId, shared); const def = p.entities.find((e) => e.key === sharedDef.key) ?? sharedDef; // the business's own fields count too
  const rules = found.flatMap((r) => { const b = branchOf(def, r, op); return b ? [{ rule: r, branch: b }] : []; });
  if (!rules.length) return false;
  let cur = chain.getStore();
  if (!cur) { let fired = firedIn.get(ctx.db); if (!fired) { fired = new Set(); firedIn.set(ctx.db, fired); } cur = { depth: 0, fired }; }
  const event = op.action === 'create' ? 'created' : 'updated'; const rec = op.record;
  for (const { rule, branch } of rules) {
    const log = async (status: string, detail: Record<string, unknown> = {}) => await recordRunNow(ctx.db, { tenantId: ctx.tenantId, ruleId: rule.id, ownerId: rule.ownerId, entity: def.key, recordId: rec.id, event, status, depth: cur.depth, detail });
    const key = `${rule.id}:${rec.id}`;
    if (cur.fired.has(key)) { await log('skipped_loop'); continue; } // a rule acts at most once on a record per chain of events: no ping-pong between rules
    if (cur.depth >= MAX_DEPTH) { await log('skipped_depth'); continue; }
    if (await workRunsSinceNow(ctx.db, ctx.tenantId, new Date(Date.now() - 3_600_000).toISOString()) >= runsPerHour()) { await log('rate_limited'); continue; }
    cur.fired.add(key);
    await execute(ctx, w, p, def, rec, rule, cur, log, branch);
  }
  return true;
}

// ---------- validation of a rule against the business's product ----------
const usable = (f: FieldDef | undefined) => !!f && f.type !== 'lines';
/** A refused rule names the part of it that is wrong (`trigger`, `conditions.1`, `actions.0.data.name` ...) so the builder can point at it. */
const refuse = (path: string, message: string): never => { throw new HttpError(400, 'VALIDATION_ERROR', message, { [path]: [message] }); };
function checkValue(def: EntityDef, field: string, value: unknown, path: string) {
  const r = validateData({ fields: { [field]: { ...def.fields[field], required: false, readonly: false } } }, { [field]: value }, { partial: true });
  if (r.errors[field]) refuse(path, 'Invalid input');
  return r.data[field];
}
/** Checks a rule written in the builder against the product's entities and fields, and returns it normalised. */
/** `webhooks`: the business's active webhook endpoints (a rule may only send to one of them). */
export function validateRule(p: ProductDef, input: RuleInput, opts: { webhooks?: ReadonlySet<string> } = {}): RuleInput {
  const def = entityOf(p, input.entity) ?? refuse('entity', 'Unknown entity');
  const t = input.trigger; const trigger: AutomationTrigger = { on: t.on };
  if (t.on === 'status_changed') {
    const field = t.field ?? 'status'; const f = def.fields[field];
    if (!f || f.type !== 'enum') refuse('trigger', 'This record has no status to watch');
    for (const v of [t.from, t.to]) if (v && !f!.values!.includes(v)) refuse('trigger', 'Unknown status');
    Object.assign(trigger, { field, ...(t.from ? { from: t.from } : {}), ...(t.to ? { to: t.to } : {}) });
  }
  if (input.conditions.length > MAX_CONDITIONS) refuse('conditions', 'Too many conditions');
  const conditions = input.conditions.map((c, i): AutomationCondition => {
    if (!usable(def.fields[c.field])) refuse(`conditions.${i}`, 'Unknown field');
    if (!OPS.includes(c.op)) refuse(`conditions.${i}`, 'Unknown comparison');
    if (c.op === 'empty' || c.op === 'not_empty') return { field: c.field, op: c.op };
    if (c.op === 'contains') return { field: c.field, op: c.op, value: String(c.value ?? '').slice(0, 200) };
    return { field: c.field, op: c.op, value: checkValue(def, c.field, c.value, `conditions.${i}`) as string | number | boolean };
  });
  if (t.on === 'field_matches' && !conditions.length) refuse('conditions', 'Choose the field value that starts this rule');
  if (!input.actions.length) refuse('actions', 'Add at least one action');
  const real = input.actions.filter((a) => !isStep(a)).length;
  if (input.actions.length - real > 1) refuse('actions', 'Choose either a delay or an approval');
  if (!real) refuse('actions', 'Add at least one action');
  if (real > MAX_ACTIONS) refuse('actions', 'Too many actions');
  const elseSide = input.actions.filter((a) => a.otherwise && !isStep(a)).length;
  if (elseSide) {
    if (t.on === 'field_matches') refuse('actions', 'Otherwise is not available for this trigger');
    if (!conditions.length) refuse('conditions', 'Add a condition to use otherwise');
    if (elseSide === real) refuse('actions', 'Add at least one action for when the condition holds');
  }
  const clean = (a: AutomationAction, i: number): AutomationAction => {
    const at = `actions.${i}`;
    switch (a.type) {
      case 'approval': return { type: a.type };
      case 'ai_note': { const prompt = String(a.prompt ?? '').trim(); if (!prompt) refuse(at, 'Write what the AI should do'); return { type: a.type, prompt: prompt.slice(0, 500) }; }
      case 'delay': { if (!Number.isInteger(a.days) || a.days < 1 || a.days > 365) refuse(at, 'Invalid input'); return { type: a.type, days: a.days }; }
      case 'notify_team': { const title = String(a.title ?? '').trim(); if (!title) refuse(at, 'Write the notification title'); return { type: a.type, title: title.slice(0, 200), body: String(a.body ?? '').trim().slice(0, 1000) }; }
      case 'notify_customer': {
        if (a.via && def.fields[a.via]?.type !== 'ref') refuse(at, 'Unknown field');
        return { type: a.type, ...(a.via ? { via: a.via } : {}) };
      }
      case 'set_field': {
        const f = def.fields[a.field]; if (!usable(f) || f!.readonly || def.noUpdate) refuse(at, 'This field cannot be set by a rule');
        if (f!.required && isEmpty(a.value)) refuse(at, 'Invalid input');
        return { type: a.type, field: a.field, value: checkValue(def, a.field, a.value, at) };
      }
      case 'create_record': {
        const target = entityOf(p, a.entity); if (!target || target.noCreate) return refuse(at, 'These records cannot be created by a rule');
        const data: Record<string, AutomationValue> = {};
        for (const [k, v] of Object.entries(a.data ?? {})) {
          if (!usable(target.fields[k]) || target.fields[k].readonly) refuse(`${at}.data.${k}`, 'Unknown field');
          if (v && typeof v === 'object' && 'from' in v) {
            const src = String(v.from); if (src !== '$id' && src !== '$code' && !usable(def.fields[src])) refuse(`${at}.data.${k}`, 'Unknown field');
            data[k] = { from: src };
          } else data[k] = { value: checkValue(target, k, (v as { value?: unknown })?.value, `${at}.data.${k}`) };
        }
        const missing = Object.entries(target.fields).find(([k, f]) => f.required && f.default === undefined && !f.readonly && (!(k in data) || ('value' in data[k] && isEmpty((data[k] as { value: unknown }).value))));
        if (missing) refuse(`${at}.data.${missing[0]}`, 'Fill in every required field of the new record');
        return { type: a.type, entity: target.key, data };
      }
      case 'send_webhook': {
        if (!opts.webhooks?.has(String(a.endpointId))) refuse(at, 'Choose an active webhook endpoint');
        return { type: a.type, endpointId: String(a.endpointId) };
      }
      default: return refuse(at, 'Unknown action');
    }
  };
  const actions = input.actions.map((a, i) => (a.otherwise && !isStep(a) ? { ...clean(a, i), otherwise: true } : clean(a, i)));
  return { name: input.name.trim().slice(0, 120), entity: def.key, trigger, conditions, actions, enabled: input.enabled };
}
