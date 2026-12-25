import type { Request } from 'express';
import { z } from 'zod';
import type { Db } from '@codela/db';
import { hasPermission } from '@codela/shared';
import { validateData, type EntityDef, type ProductDef } from '../products/framework';
import type { Dispatch, Inner } from './dispatch';
import type { AiTool } from './provider';
import { createProposal } from './store';

/**
 * Codela AI tools. A read tool is an existing route run as the signed-in user (see dispatch.ts); a write tool only stores a
 * suggestion, which the user confirms later through the normal create/update route. A product use case (days 3-4) is one more
 * AiToolDef in use-cases.ts, with `applies` naming its product: no other change is needed.
 */
export interface ToolCtx {
  req: Request; db: Db; dispatch: Dispatch; product: ProductDef; tenantId: string; userId: string; permissions: string[];
  medicalConsent: boolean; currency: string;
  /** suggestions made during this request, returned to the panel for confirmation */
  proposals: { id: string; kind: 'create' | 'update' | 'create_many'; entity: string; recordId: string | null; data: Record<string, unknown> }[];
}
export interface AiToolDef<S extends z.ZodTypeAny = z.ZodTypeAny> {
  name: string; description: string;
  /** whether this user gets the tool at all (product, permissions, consent) */
  applies(ctx: ToolCtx): boolean;
  schema(ctx: ToolCtx): S;
  run(ctx: ToolCtx, input: z.infer<S>): Promise<unknown>;
}
/** Typed definition helper: `run` gets the parsed input of its own schema. */
export const defineTool = <S extends z.ZodTypeAny>(t: AiToolDef<S>) => t as unknown as AiToolDef;
/** A tool result the model sees as an error (is_error) with a short reason; never a stack or another tenant's data. */
export class ToolRefused extends Error { constructor(public status: number, public code: string, message: string) { super(message); } }

/** Medical data goes to the AI provider only after the business's explicit, separate consent (TD-4). */
export const needsConsent = (p: ProductDef) => p.slug === 'medical';
const can = (ctx: ToolCtx, e: EntityDef, action: string) => hasPermission(ctx.permissions, `${e.module}.${action}`);
export const readable = (ctx: ToolCtx) => ctx.product.entities.filter((e) => can(ctx, e, 'read') && (!needsConsent(ctx.product) || ctx.medicalConsent));
const creatable = (ctx: ToolCtx) => readable(ctx).filter((e) => can(ctx, e, 'create') && !e.noCreate);
const updatable = (ctx: ToolCtx) => readable(ctx).filter((e) => can(ctx, e, 'update') && !e.noUpdate);
const enumOf = (keys: string[]) => z.enum((keys.length ? keys : ['__none__']) as [string, ...string[]]);
const entityOf = (ctx: ToolCtx, key: string) => ctx.product.entities.find((e) => e.key === key)!;

/** Fields marked sensitive (national id, salary, answer keys) are never sent to the provider, even when the user may see them. */
function minimise(e: EntityDef, row: { id: string; code: string | null; data: Record<string, unknown>; createdAt?: string }) {
  const data: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(row.data ?? {})) { const f = e.fields[k]; if (!f || f.sensitive) continue; data[k] = typeof v === 'string' && v.length > 600 ? `${v.slice(0, 600)}…` : v; }
  return { id: row.id, code: row.code, ...data, createdAt: row.createdAt };
}
const ok = (r: Inner) => { if (r.status >= 400) throw new ToolRefused(r.status, r.body?.error?.code ?? 'ERROR', r.body?.error?.message ?? 'Refused'); return r.body; };
const ID = z.string().trim().min(1).max(64).regex(/^[\w-]+$/, 'not a record id');
const RESERVED_PARAMS = new Set(['page', 'pageSize', 'q', 'cursor', 'sort', 'dir']);

const listRecords = defineTool({
  name: 'list_records',
  description: 'List records of one kind the user may see (newest first unless sorted), 20 per page, with optional text search and field filters (field name -> value, e.g. {"status":"open"}; dates as {"date_from":"2026-01-01"}). Returns rows, the total and names for referenced records.',
  applies: (ctx) => readable(ctx).length > 0,
  schema: (ctx: ToolCtx) => z.object({ entity: enumOf(readable(ctx).map((e) => e.key)), search: z.string().max(100).optional(), filters: z.record(z.string().regex(/^[a-zA-Z_]{1,40}$/), z.string().max(100)).optional(), sort: z.string().max(40).optional(), dir: z.enum(['asc', 'desc']).optional(), page: z.number().int().min(1).max(50).optional() }).strict(),
  async run(ctx, i) {
    const qs = new URLSearchParams({ pageSize: '20', page: String(i.page ?? 1) });
    if (i.search) qs.set('q', i.search); if (i.sort) qs.set('sort', i.sort); if (i.dir) qs.set('dir', i.dir);
    for (const [k, v] of Object.entries(i.filters ?? {})) if (!RESERVED_PARAMS.has(k)) qs.set(k, String(v));
    const b = ok(await ctx.dispatch(ctx.req, 'GET', `/tenant/p/${i.entity}?${qs}`)); const e = entityOf(ctx, i.entity);
    return { entity: i.entity, total: b.meta?.total ?? b.data.length, page: i.page ?? 1, rows: b.data.map((r: any) => minimise(e, r)), names: b.meta?.refTitles ?? {} };
  },
});
const getRecord = defineTool({
  name: 'get_record',
  description: 'Read one record by its id (as returned by list_records or search).',
  applies: (ctx) => readable(ctx).length > 0,
  schema: (ctx) => z.object({ entity: enumOf(readable(ctx).map((e) => e.key)), id: ID }).strict(),
  async run(ctx, i) {
    const b = ok(await ctx.dispatch(ctx.req, 'GET', `/tenant/p/${i.entity}/${encodeURIComponent(i.id)}`));
    return { entity: i.entity, record: minimise(entityOf(ctx, i.entity), b.data), names: b.meta?.refTitles ?? {} };
  },
});
const searchTool = defineTool({
  name: 'search',
  description: 'Find records by name, code, phone or e-mail across everything the user may see.',
  applies: (ctx) => hasPermission(ctx.permissions, 'search.use') && readable(ctx).length > 0,
  schema: () => z.object({ query: z.string().trim().min(2).max(100) }).strict(),
  async run(ctx, i) {
    const b = ok(await ctx.dispatch(ctx.req, 'GET', `/search?q=${encodeURIComponent(i.query)}&pageSize=10`));
    const allowed = new Set(readable(ctx).map((e) => e.key)); // the route already filters by permission; consent narrows it further
    return { results: (b.data as { entityType: string; entityId: string; title: string; subtitle?: string | null }[]).filter((r) => allowed.has(r.entityType)) };
  },
});
const dashboard = defineTool({
  name: 'dashboard',
  description: 'The business dashboard figures this user may see (the same KPIs as the dashboard page). Money values are in minor units of the business currency.',
  applies: () => true,
  schema: () => z.object({}).strict(),
  async run(ctx) {
    const b = ok(await ctx.dispatch(ctx.req, 'GET', '/tenant/dashboard'));
    return { currency: ctx.currency, kpis: Object.entries(b.data.kpis as Record<string, number>).map(([k, v]) => ({ key: k, label: b.data.labels[k]?.en, labelAr: b.data.labels[k]?.ar, value: v, money: !!b.data.labels[k]?.money })) };
  },
});
const outlookTool = defineTool({
  name: 'outlook',
  description: 'Forecast of income and spending, unusual months and items about to run out, with sources and assumptions. Money values are in minor units.',
  applies: (ctx) => hasPermission(ctx.permissions, 'reports.read'),
  schema: () => z.object({}).strict(),
  async run(ctx) { return ok(await ctx.dispatch(ctx.req, 'GET', '/tenant/outlook')).data; },
});
const reportKeys = (ctx: ToolCtx) => ctx.product.reports.filter((r) => { const e = entityOf(ctx, r.entity); return e && can(ctx, e, 'read'); }).map((r) => r.key);
const report = defineTool({
  name: 'report',
  description: 'Run one of the business reports (totals grouped by a field, as on the reports page).',
  applies: (ctx) => reportKeys(ctx).length > 0,
  schema: (ctx) => z.object({ key: enumOf(reportKeys(ctx)) }).strict(),
  async run(ctx, i) {
    const r = ctx.product.reports.find((x) => x.key === i.key)!;
    return { report: i.key, label: r.labelEn, labelAr: r.labelAr, rows: ok(await ctx.dispatch(ctx.req, 'GET', `/tenant/reports/${i.key}`)).data };
  },
});
/** Validates suggested data with the entity's own field rules (unknown and read-only fields dropped), before anything is stored. */
export function checkData(e: EntityDef, data: unknown, partial: boolean) {
  const v = validateData(e, data, { partial });
  if (Object.keys(v.errors).length) throw new ToolRefused(400, 'VALIDATION_ERROR', `Invalid fields: ${Object.entries(v.errors).slice(0, 8).map(([k, m]) => `${k} ${m}`).join('; ')}`);
  if (!Object.keys(v.data).length) throw new ToolRefused(400, 'VALIDATION_ERROR', 'Nothing to change');
  return v.data;
}
const proposeCreate = defineTool({
  name: 'propose_create',
  description: 'Suggest adding a new record. Nothing is saved: the user sees the suggestion and confirms or dismisses it. Use field names from the record kind.',
  applies: (ctx) => creatable(ctx).length > 0,
  schema: (ctx) => z.object({ entity: enumOf(creatable(ctx).map((e) => e.key)), data: z.record(z.string(), z.unknown()) }).strict(),
  async run(ctx, i) {
    const data = checkData(entityOf(ctx, i.entity), i.data, false);
    const p = await createProposal(ctx.db, { tenantId: ctx.tenantId, userId: ctx.userId, kind: 'create', entity: i.entity, data });
    ctx.proposals.push({ id: p.id, kind: 'create', entity: i.entity, recordId: null, data });
    return { proposalId: p.id, status: 'waiting_for_user_confirmation' };
  },
});
const proposeUpdate = defineTool({
  name: 'propose_update',
  description: 'Suggest changing fields of an existing record. Nothing is saved: the user sees the suggestion and confirms or dismisses it.',
  applies: (ctx) => updatable(ctx).length > 0,
  schema: (ctx) => z.object({ entity: enumOf(updatable(ctx).map((e) => e.key)), id: ID, changes: z.record(z.string(), z.unknown()) }).strict(),
  async run(ctx, i) {
    ok(await ctx.dispatch(ctx.req, 'GET', `/tenant/p/${i.entity}/${encodeURIComponent(i.id)}`)); // the user must be able to see the record (own-rows scope included)
    const data = checkData(entityOf(ctx, i.entity), i.changes, true);
    const p = await createProposal(ctx.db, { tenantId: ctx.tenantId, userId: ctx.userId, kind: 'update', entity: i.entity, recordId: i.id, data });
    ctx.proposals.push({ id: p.id, kind: 'update', entity: i.entity, recordId: i.id, data });
    return { proposalId: p.id, status: 'waiting_for_user_confirmation' };
  },
});

export const CORE_TOOLS: AiToolDef[] = [listRecords, getRecord, searchTool, dashboard, outlookTool, report, proposeCreate, proposeUpdate];

/** The tools this user gets, as the provider's tool definitions (deterministic order, so the prompt cache holds). */
export function toolsFor(ctx: ToolCtx, all: AiToolDef[]): { defs: AiToolDef[]; wire: AiTool[] } {
  const defs = all.filter((t) => t.applies(ctx));
  return { defs, wire: defs.map((t) => { const { $schema: _s, ...schema } = z.toJSONSchema(t.schema(ctx)) as Record<string, unknown>; void _s; return { name: t.name, description: t.description, input_schema: schema as AiTool['input_schema'] }; }) };
}
/** Validates the model's input against the tool's schema, then runs it. Unknown tools and bad input are refused, never guessed. */
export async function runTool(ctx: ToolCtx, defs: AiToolDef[], name: string, input: unknown): Promise<unknown> {
  const t = defs.find((d) => d.name === name); if (!t) throw new ToolRefused(400, 'UNKNOWN_TOOL', `No tool named ${name.slice(0, 40)}`);
  const parsed = t.schema(ctx).safeParse(input);
  if (!parsed.success) throw new ToolRefused(400, 'INVALID_INPUT', parsed.error.issues.slice(0, 5).map((x) => `${x.path.join('.') || 'input'}: ${x.message}`).join('; '));
  return t.run(ctx, parsed.data);
}
