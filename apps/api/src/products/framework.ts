import type { Db } from '@codela/db';
import { tenants as tenantsTable, getOne } from '@codela/db';
import { eq as eqOp } from 'drizzle-orm';

export type FieldType = 'string' | 'text' | 'email' | 'phone' | 'url' | 'date' | 'time' | 'datetime' | 'int' | 'money' | 'bool' | 'enum' | 'ref' | 'lines';
export interface FieldDef {
  type: FieldType; required?: boolean; readonly?: boolean; default?: unknown;
  hidden?: boolean; // kept (data, search, filters by link, CSV) but not shown in forms or the record page: an older field that a newer one replaced
  essential?: boolean; // optional, but asked with the basics instead of under "more details" (e.g. the delivery area, when either it or the city is needed)
  max?: number; min?: number; values?: readonly string[]; entity?: string; // enum values / ref target
  fields?: Record<string, FieldDef>; // for lines
  unique?: boolean; sensitive?: boolean;
  /** Arabic-first field name + English; filled from products/labels.ts by applyLabels() at registry load (plan 4.1). */
  labelAr?: string; labelEn?: string;
  /** enum value -> [ar, en] */
  valueLabels?: Record<string, readonly [string, string]>;
  /** a business's own extra field (products/custom-fields.ts); `inList` shows it as a list column */
  custom?: boolean; inList?: boolean;
  /** this text holds the e-mail or mobile number for the channel chosen in the named enum field (the form asks for that, not a postal address) */
  contactOf?: string;
}
export interface RecordRow { id: string; tenantId: string; entityType: string; code: string | null; data: Record<string, unknown>; createdAt: string; updatedAt: string }

/** Hooks may read and write through the (async) hook context, so they may return a promise; the store always awaits them. */
export type MaybePromise<T> = T | Promise<T>;
export interface HookCtx {
  db: Db; tenantId: string; userId: string; now: Date;
  get(id: string): Promise<RecordRow | undefined>;
  find(entity: string, where?: Record<string, unknown>): Promise<RecordRow[]>;
  create(entity: string, data: Record<string, unknown>): Promise<RecordRow>;           // trusted insert, no validation/hooks
  createFull(entity: string, input: Record<string, unknown>): Promise<RecordRow>;     // full validation + hooks (nested transaction)
  byCode(entity: string, code: string): Promise<RecordRow | undefined>;
  patch(id: string, data: Record<string, unknown>): Promise<RecordRow>;
  /** Trusted delete of a system-owned row (e.g. a released slot claim). Never used for business records. */
  remove(id: string): Promise<void>;
  /** `field` names the field (or the fields, for a rule about two at once) the rule is about, so the form marks them (with the message in Arabic and English) like a built-in check. */
  fail(status: number, code: string, message: string, field?: string | readonly string[]): never;
}
export interface EntityDef {
  key: string; module: string; labelEn: string; labelAr: string;
  titleField: string; /* data field name or '$code' */ subtitleField?: string;
  fields: Record<string, FieldDef>;
  ownRows?: { roles: string[]; field: string; from: string; team?: string[] }; // these roles only ever see/change rows whose `field` points at their own `from` record (matched by login e-mail), e.g. an employee and their tasks.
  // `team` roles are scoped the same way, but also see the rows of the employees of the departments they manage ("a department manager sees their department")
  autoCode?: string;                    // e.g. 'PT-' => PT-0001 per tenant
  searchFields?: string[];              // fields included in global + module search
  filterable?: string[]; sortable?: string[]; defaultSort?: { field: string; dir: 'asc' | 'desc' };
  immutableWhen?: { field: string; values: string[] }; noDelete?: boolean; noUpdate?: boolean; noCreate?: boolean; /* system-created only */
  sensitive?: boolean;                  // reads of single records are audit-logged
  /** Moving `field` to one of `values` is an approval decision: it needs the module's `approve` permission, not just `update`. */
  approvals?: { field: string; values: string[] };
  /** Creating a record needs this action of the module instead of `create` (e.g. reversing a payment is an `approve` decision, audit M-4). */
  createAction?: 'create' | 'approve';
  /** The moves allowed from each state of the status field (the same map the hook enforces): the detail page offers only these buttons. */
  flow?: Record<string, string[]>;
  public?: { fields: string[]; filter?: Record<string, unknown>; filterable?: string[]; title?: readonly [ar: string, en: string] }; // exposed on the public website catalog; `title` is its section heading there ("Our branches"), else the entity name
  beforeSave?: (ctx: HookCtx, op: { action: 'create' | 'update'; data: Record<string, unknown>; existing?: RecordRow }) => MaybePromise<Record<string, unknown> | void>;
  afterSave?: (ctx: HookCtx, op: { action: 'create' | 'update'; record: RecordRow; previous?: RecordRow }) => MaybePromise<unknown>;
  beforeDelete?: (ctx: HookCtx, record: RecordRow) => MaybePromise<unknown>;
}
/** agg: count rows, sum / average a field, or count the distinct values of a field. A derived KPI adds and subtracts others, or divides one by another (`ratio`, ×100 when `percent`). */
export interface KpiDef { key: string; labelEn: string; labelAr: string; entity: string; agg: 'count' | 'sum' | 'avg' | 'distinct'; field?: string; where?: Record<string, string | number | boolean | (string | number)[]>; minusField?: string; period?: 'today' | 'month'; dateField?: string; money?: boolean; hidden?: boolean; permission?: string; derived?: { plus?: string[]; minus?: string[]; ratio?: [string, string]; percent?: boolean } }
export interface ReportDef { where?: Record<string, string | number | boolean | (string | number)[]>; key: string; labelEn: string; labelAr: string; entity: string; groupBy: string; agg: 'count' | 'sum'; field?: string; permission?: string }
export interface PublicActionDef { key: string; method: 'GET' | 'POST'; write: boolean; status?: number; handler: (ctx: HookCtx, input: Record<string, unknown>) => unknown }
export interface PublicFormDef { key: string; entity: string; fields: string[]; defaults?: Record<string, unknown> }
export type ModuleAction = 'read' | 'create' | 'update' | 'delete' | 'approve' | 'export';
export interface ProductDef {
  slug: string; entities: EntityDef[]; kpis: KpiDef[]; reports: ReportDef[]; publicForms: PublicFormDef[]; publicActions?: PublicActionDef[];
  /** permissions the default `employee` role gets in addition to nothing else (module names -> actions) */
  employeeModules: Record<string, ModuleAction[]>;
  /** job-specific staff roles (e.g. sales / warehouse / accountant): name -> label + module permissions. Created per tenant on demand; the API enforces them like any role. */
  roles?: Record<string, { labelEn: string; labelAr: string; modules: Record<string, ModuleAction[]> }>;
  /** the system's own whole-number settings (Settings page), e.g. dispatch weights; stored per tenant, defaults apply until changed */
  settings?: Record<string, ProductSetting>;
}
export interface ProductSetting { labelAr: string; labelEn: string; hintAr?: string; hintEn?: string; min: number; max: number; default: number; groupAr: string; groupEn: string }
/** A tenant's value for one of its product's settings (the default until the owner changes it). */
export async function productSetting(ctx: Pick<HookCtx, 'db' | 'tenantId'>, defs: Record<string, ProductSetting>, key: string): Promise<number> {
  const own = (await getOne(ctx.db.select({ s: tenantsTable.productSettings }).from(tenantsTable).where(eqOp(tenantsTable.id, ctx.tenantId))))?.s?.[key];
  return typeof own === 'number' ? own : defs[key].default;
}

/** Whether the tenant works in Arabic (texts the system writes itself: reasons, invoice lines, incident notes). */
/** The business's own currency (settings): every amount a message or printout shows is in it, with its own decimal places. */
export const tenantCurrency = async (ctx: Pick<HookCtx, 'db' | 'tenantId'>) => (await getOne(ctx.db.select({ c: tenantsTable.currency }).from(tenantsTable).where(eqOp(tenantsTable.id, ctx.tenantId))))?.c ?? 'EGP';
export const tenantArabic = async (ctx: Pick<HookCtx, 'db' | 'tenantId'>) => (await getOne(ctx.db.select({ l: tenantsTable.locale }).from(tenantsTable).where(eqOp(tenantsTable.id, ctx.tenantId))))?.l !== 'en';

const ARABIC = '٠١٢٣٤٥٦٧٨٩', PERSIAN = '۰۱۲۳۴۵۶۷۸۹';
export const latinDigits = (s: string) => s.replace(/[٠-٩]/g, (d) => String(ARABIC.indexOf(d))).replace(/[۰-۹]/g, (d) => String(PERSIAN.indexOf(d)));
/** Optional map point in decimal degrees ("30.0444"): both or neither, inside the valid range (realestate listings, fleet places). */
export function checkCoords(ctx: Pick<HookCtx, 'fail'>, data: Record<string, unknown>): { lat: string; lng: string } | null {
  const lat = latinDigits(String(data.lat ?? '')).trim(), lng = latinDigits(String(data.lng ?? '')).trim();
  if (!lat && !lng) return null;
  const ok = (v: string, max: number) => /^-?\d{1,3}(\.\d{1,8})?$/.test(v) && Math.abs(Number(v)) <= max;
  if (!lat || !lng) ctx.fail(400, 'VALIDATION_ERROR', 'Enter both latitude and longitude, or neither');
  if (!ok(lat, 90)) ctx.fail(400, 'VALIDATION_ERROR', 'Latitude must be between -90 and 90');
  if (!ok(lng, 180)) ctx.fail(400, 'VALIDATION_ERROR', 'Longitude must be between -180 and 180');
  return { lat, lng };
}

function validDate(v: string) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(v); if (!m) return false;
  const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
  return d.getUTCFullYear() === +m[1] && d.getUTCMonth() === +m[2] - 1 && d.getUTCDate() === +m[3];
}

function validateField(name: string, f: FieldDef, raw: unknown, errors: Record<string, string>, codes: Record<string, string>): unknown {
  const bad = (m: string, code = 'INVALID') => { errors[name] = m; codes[name] = code; return undefined; };
  const str = () => (typeof raw === 'string' ? raw.trim() : undefined);
  switch (f.type) {
    case 'string': case 'text': {
      const s = str(); if (s === undefined) return bad('must be text', 'MUST_BE_TEXT');
      if (f.required && !s) return bad('is required', 'REQUIRED');
      if (s.length > (f.max ?? (f.type === 'text' ? 5000 : 200))) return bad('is too long', 'TOO_LONG');
      return s;
    }
    case 'email': { const s = str()?.toLowerCase(); return s && /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(s) && s.length <= 254 ? s : bad('must be a valid email', 'INVALID_EMAIL'); }
    case 'phone': { const s = typeof raw === 'string' ? latinDigits(raw).replace(/[\s\-().]/g, '') : ''; return /^\+?\d{7,15}$/.test(s) ? s : bad('must be a valid phone number', 'INVALID_PHONE'); }
    case 'url': { const s = str(); return s && (/^https:\/\/[^\s]+$/.test(s) || /^\/api\/v1\/public\/files\/[0-9a-f-]{36}$/.test(s)) && s.length <= 500 ? s : bad('must be an https URL', 'INVALID_URL'); } // or an uploaded public file path
    case 'date': { const s = str(); return s && validDate(s) ? s : bad('must be a date YYYY-MM-DD', 'INVALID_DATE'); }
    case 'time': { const s = str(); return s && /^([01]\d|2[0-3]):[0-5]\d$/.test(s) ? s : bad('must be a time HH:MM', 'INVALID_TIME'); }
    case 'datetime': { const s = str(); return s && !Number.isNaN(Date.parse(s)) && /^\d{4}-\d{2}-\d{2}T/.test(s) ? s : bad('must be an ISO datetime', 'INVALID_DATETIME'); }
    case 'int': case 'money': {
      if (typeof raw !== 'number' || !Number.isInteger(raw) || !Number.isSafeInteger(raw)) return f.type === 'money' ? bad('must be an integer amount in minor units', 'MUST_BE_MONEY') : bad('must be an integer', 'MUST_BE_INTEGER');
      const min = f.type === 'money' ? Math.max(f.min ?? 0, 0) : f.min;
      if (min !== undefined && raw < min) return bad(`must be at least ${min}`, 'TOO_SMALL');
      if (f.max !== undefined && raw > f.max) return bad(`must be at most ${f.max}`, 'TOO_LARGE');
      return raw;
    }
    case 'bool': return typeof raw === 'boolean' ? raw : bad('must be true or false', 'MUST_BE_BOOLEAN');
    case 'enum': return typeof raw === 'string' && f.values!.includes(raw) ? raw : bad(`must be one of: ${f.values!.join(', ')}`, 'INVALID_CHOICE');
    case 'ref': return typeof raw === 'string' && raw.length > 0 && raw.length <= 64 ? raw : bad('must be a record id', 'INVALID_REF');
    case 'lines': {
      if (!Array.isArray(raw)) return bad('must be a list', 'MUST_BE_LIST');
      if (raw.length > (f.max ?? 100)) return bad('has too many rows', 'TOO_MANY_ROWS');
      return raw.map((row, i) => {
        if (row === null || typeof row !== 'object') { errors[`${name}.${i}`] = 'must be an object'; codes[`${name}.${i}`] = 'MUST_BE_OBJECT'; return {}; }
        const r = validateData({ fields: f.fields! }, row as Record<string, unknown>, { partial: false });
        for (const [k, m] of Object.entries(r.errors)) { errors[`${name}.${i}.${k}`] = m; codes[`${name}.${i}.${k}`] = r.codes[k] ?? 'INVALID'; }
        return r.data;
      });
    }
  }
}

/** Validate + normalize input for an entity. Unknown and readonly fields are dropped (no mass assignment). */
export function validateData(def: Pick<EntityDef, 'fields'>, input: unknown, opts: { partial: boolean }) {
  const errors: Record<string, string> = {}; const codes: Record<string, string> = {}; const data: Record<string, unknown> = {};
  const src = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>;
  for (const [name, f] of Object.entries(def.fields)) {
    if (f.readonly) continue;
    const has = Object.prototype.hasOwnProperty.call(src, name);
    const raw = has ? src[name] : undefined;
    if (raw === undefined || raw === null) {
      if (has && raw === null && f.required) { errors[name] = 'is required'; codes[name] = 'REQUIRED'; continue; }
      if (has && raw === null) { data[name] = null; continue; }
      if (!opts.partial) { if (f.default !== undefined) data[name] = f.default; else if (f.required) { errors[name] = 'is required'; codes[name] = 'REQUIRED'; } }
      continue;
    }
    const v = validateField(name, f, raw, errors, codes);
    if (v !== undefined) data[name] = v;
  }
  return { data, errors, codes };
}

/** "Now" in the tenant's own timezone (Settings -> timezone), so past/future checks and cancellation windows follow the business's clock, not UTC. */
export async function tenantLocalNow(ctx: Pick<HookCtx, 'db' | 'tenantId' | 'now'>): Promise<{ date: string; minutes: number }> {
  const tz = (await getOne(ctx.db.select({ tz: tenantsTable.timezone }).from(tenantsTable).where(eqOp(tenantsTable.id, ctx.tenantId))))?.tz ?? 'Africa/Cairo';
  let parts: Record<string, string> = {};
  try { parts = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(ctx.now).map((x) => [x.type, x.value])); } catch { /* unknown timezone: fall back to UTC */ }
  if (!parts.year) { const iso = ctx.now.toISOString(); return { date: iso.slice(0, 10), minutes: Number(iso.slice(11, 13)) * 60 + Number(iso.slice(14, 16)) }; }
  return { date: `${parts.year}-${parts.month}-${parts.day}`, minutes: Number(parts.hour) * 60 + Number(parts.minute) };
}
/** Minutes from the tenant's local "now" until a local date + HH:MM (negative = already past). */
export async function minutesUntilLocal(ctx: Pick<HookCtx, 'db' | 'tenantId' | 'now'>, date: string, time: string): Promise<number> {
  const n = await tenantLocalNow(ctx); const days = (Date.parse(`${date}T00:00:00Z`) - Date.parse(`${n.date}T00:00:00Z`)) / 86_400_000;
  return days * 1440 + Number(time.slice(0, 2)) * 60 + Number(time.slice(3, 5)) - n.minutes;
}
