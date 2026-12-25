import { groupOf, groupsFor } from './groups';
import { ENUM_LABELS, FIELD_LABELS } from './labels';
import { TtlCache, tenantVersion } from '../cache';
import { GOVERNORATES, formatAddress } from '../geo';
import { PARTY_ROLE_BY_ENTITY, ROLE_LABELS, duplicateGroups, findMatches, listParties, mergeParties, undoMerge } from '../parties';
import { Router, type Request } from 'express';
import { and, desc, eq, isNull } from 'drizzle-orm';
import { z } from 'zod';
import { addresses, auditLogs, parties, partyLinks, partyRoles, tenants, users, type Db, getOne, withTransaction } from '@codela/db';
import { fromMinor, hasPermission, intlTag } from '@codela/shared';
import { HttpError, badRequest, forbidden, notFound } from '../errors';
import { assertWithinLimit, assertWritable } from '../entitlements';
import { requirePermission } from '../auth';
import { getProduct } from './registry';
import { tenantCurrency, tenantLocalNow, type EntityDef, type ProductDef } from './framework';
import { alternativesOf } from './defs/automotive-ext';
import { openBooks } from './defs/business-books';
import { accountingSummary } from './shared/books';
import { stockAnalytics } from './defs/automotive-ext2';
import { createRecord, deleteRecord, makeHookCtx, getRecord, publicCatalog, publicRow, updateRecord } from './store';
import { repoFor } from './repo';
import { withCustomFields } from './custom-fields';
import { customReportByKey, customReportDefs } from './report-builder';
import { exportSheet } from './export';
import { XLSX_TYPE, xlsx } from '../xlsx';
import { outlook, sourcesOf } from './outlook';
import { computeInsights, insightSheets, periodOf } from './business-insights';
import { dateIn } from '../reminders';
import { filterSeq, mapSeq, someSeq } from '../async-seq';

/** Plural headings for public website sections (an entity's own `public.title` wins). */
const SECTION_TITLES: Record<string, [string, string]> = {
  specialty: ['التخصصات', 'Specialties'], branch: ['فروعنا', 'Our branches'], doctor: ['أطباؤنا', 'Our doctors'], doctorSchedule: ['مواعيد الأطباء', 'Doctor schedules'],
  service: ['خدماتنا', 'Our services'], faq: ['الأسئلة الشائعة', 'FAQ'], article: ['مقالات', 'Articles'], insuranceCompany: ['شركات التأمين', 'Insurance companies'],
  propertyType: ['أنواع العقارات', 'Property types'], location: ['المناطق', 'Areas'], project: ['المشروعات', 'Projects'], property: ['العقارات', 'Properties'], unit: ['الوحدات', 'Units'], broker: ['الوسطاء', 'Brokers'],
  category: ['التصنيفات', 'Categories'], shippingMethod: ['طرق الشحن', 'Shipping methods'], paymentMethod: ['طرق الدفع', 'Payment methods'], product: ['المنتجات', 'Products'], variant: ['أنواع المنتجات', 'Variants'], policy: ['سياسات المتجر', 'Store policies'],
  menuCategory: ['أقسام المنيو', 'Menu sections'], menuItem: ['المنيو', 'Menu'], promotion: ['العروض', 'Offers'], modifierGroup: ['الإضافات', 'Add-ons'],
  supportedMake: ['الماركات التي نخدمها', 'Makes we service'], sparePart: ['قطع الغيار', 'Spare parts'], carModel: ['موديلات السيارات', 'Car models'],
  instructor: ['المدربون', 'Instructors'], course: ['الدورات', 'Courses'], review: ['آراء المتدربين', 'Reviews'], teamMember: ['فريق العمل', 'Our team'],
  serviceCategory: ['أقسام الخدمات', 'Service categories'], staff: ['فريقنا', 'Our team'], servicePackage: ['الباقات', 'Packages'], industry: ['القطاعات التي نخدمها', 'Industries'], portfolioItem: ['أعمالنا', 'Our work'], job: ['الوظائف', 'Careers'],
};

/** Escapes text for the printable HTML pages (invoice, receipt, contract). */
const escHtml = (v: unknown) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

export const productOf = async (db: Db, tenantId: string): Promise<ProductDef> => {
  const t = await getOne(db.select({ p: tenants.productSlug }).from(tenants).where(eq(tenants.id, tenantId)));
  const p = t && getProduct(t.p);
  if (!p) throw notFound('This product has no management modules yet');
  return await withCustomFields(db, tenantId, p); // the business's own extra fields, if it has any
};
const entityOf = (p: ProductDef, key: string): EntityDef => p.entities.find((e) => e.key === key) ?? (() => { throw notFound('Unknown entity'); })();
const need = (req: Request, def: EntityDef, action: 'read' | 'create' | 'update' | 'delete' | 'approve' | 'export') => {
  if (!hasPermission(req.auth!.permissions, `${def.module}.${action}`)) throw forbidden();
};
const EXPORT_MAX = 20_000;
/** CSV cell: quoted, and neutralised against spreadsheet formula injection (=, +, -, @, tab, CR at the start). */
export const csvCell = (v: unknown): string => { let t = v === null || v === undefined ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v); if (/^[=+\-@\t\r]/.test(t)) t = `'${t}`; return `"${t.replace(/"/g, '""')}"`; };
const listParams = z.object({ page: z.coerce.number().int().min(1).default(1), pageSize: z.coerce.number().int().min(1).max(100).default(25),
  q: z.string().trim().max(100).optional(), sort: z.string().max(40).optional(), dir: z.enum(['asc', 'desc']).optional() }).passthrough();

/** Product tenant routes (mounted under /tenant, already authenticated + subscription-guarded). */
export function productTenantRouter(db: Db) {
  const r = Router();
  const ctx = (req: Request, p: ProductDef) => ({ db, tenantId: req.auth!.tenantId, userId: req.auth!.userId, product: p });

  r.get('/p-meta', async (req, res, next) => {
    try {
      const p = await productOf(db, req.auth!.tenantId);
      // `auto`: the server fills this field for this user, so forms do not ask for it (an employee's own name on their leave request; the approval status for someone who cannot approve)
      const autoOf = async (e: EntityDef) => { const own = e.ownRows ? await ownScope(req, p, e) : null; const set = new Set<string>(); if (own && !own.team) set.add(own.field); if (e.approvals && !hasPermission(req.auth!.permissions, `${e.module}.approve`)) set.add(e.approvals.field); return set; };
      const entities = (await mapSeq(p.entities.filter((e) => hasPermission(req.auth!.permissions, `${e.module}.read`)), async (e) => ({ auto: await autoOf(e), e }))).map(({ auto, e }) => ({
        key: e.key, module: e.module, group: groupOf(p.slug, e.key) ?? 'setup', inMenu: (groupOf(p.slug, e.key) ?? 'setup') in groupsFor(p.slug), noCreate: !!e.noCreate, partyRole: PARTY_ROLE_BY_ENTITY[e.key], labelEn: e.labelEn, labelAr: e.labelAr, titleField: e.titleField, filterable: e.filterable ?? [], noDelete: !!e.noDelete, noUpdate: !!e.noUpdate,
        autoCode: !!e.autoCode, canCreate: hasPermission(req.auth!.permissions, `${e.module}.${e.createAction ?? 'create'}`), canUpdate: hasPermission(req.auth!.permissions, `${e.module}.update`), canDelete: hasPermission(req.auth!.permissions, `${e.module}.delete`), canApprove: hasPermission(req.auth!.permissions, `${e.module}.approve`), approvalValues: e.approvals?.values ?? [], flow: e.flow ?? null, lockedWhen: e.immutableWhen ?? null, canExport: hasPermission(req.auth!.permissions, `${e.module}.export`),
        fields: Object.fromEntries(Object.entries(e.fields).map(([k, f]) => [k, { type: f.type, required: !!f.required, readonly: !!f.readonly, hidden: !!f.hidden, essential: !!f.essential, ...(f.contactOf ? { contactOf: f.contactOf } : {}), auto: auto.has(k), values: f.values, entity: f.entity, default: f.default, fields: f.fields, labelAr: f.labelAr, labelEn: f.labelEn, valueLabels: f.valueLabels, ...(f.custom ? { custom: true, inList: !!f.inList } : {}) }])) }));
      res.json({ data: { product: p.slug, entities, groups: groupsFor(p.slug) } });
    } catch (e) { next(e); }
  });

  // ---- contacts (one per person, many roles) — plan 4.2 ----
  const canSeeContacts = (req: Request, p: ProductDef) => p.entities.some((e) => PARTY_ROLE_BY_ENTITY[e.key] && hasPermission(req.auth!.permissions, `${e.module}.read`));
  const needContacts = async (req: Request) => { if (!canSeeContacts(req, await productOf(db, req.auth!.tenantId))) throw forbidden(); };
  const publicParty = <T extends { phoneNorm?: unknown; emailNorm?: unknown; batch?: unknown; tenantId?: unknown }>(p: T) => { const { phoneNorm: _a, emailNorm: _b, batch: _c, tenantId: _d, ...rest } = p; void [_a, _b, _c, _d]; return rest; };
  r.get('/parties', async (req, res, next) => {
    try { await needContacts(req); const page = Math.max(1, Number(req.query.page) || 1); const size = 25;
      const out = await listParties(db, req.auth!.tenantId, { q: typeof req.query.q === 'string' ? req.query.q : undefined, role: typeof req.query.role === 'string' ? req.query.role : undefined, limit: size, offset: (page - 1) * size });
      res.json({ data: out.rows.map(publicParty), meta: { page, hasMore: out.hasMore, roles: ROLE_LABELS } });
    } catch (e) { next(e); }
  });
  r.get('/parties/match', async (req, res, next) => {
    try { await needContacts(req); res.json({ data: (await findMatches(db, req.auth!.tenantId, { phone: req.query.phone, email: req.query.email })).map(publicParty), meta: { roles: ROLE_LABELS } }); } catch (e) { next(e); }
  });
  r.get('/parties/duplicates', async (req, res, next) => {
    try { await needContacts(req); res.json({ data: (await duplicateGroups(db, req.auth!.tenantId)).map((g) => ({ ...g, parties: g.parties.map(publicParty) })) }); } catch (e) { next(e); }
  });
  r.get('/parties/of/:entity/:id', async (req, res, next) => {
    try { await needContacts(req); const link = await getOne(db.select().from(partyLinks).where(and(eq(partyLinks.tenantId, req.auth!.tenantId), eq(partyLinks.entityType, String(req.params.entity)), eq(partyLinks.recordId, String(req.params.id)))));
      if (!link) return void res.json({ data: null });
      const party = (await getOne(db.select().from(parties).where(eq(parties.id, link.partyId))))!; const roles = (await db.select().from(partyRoles).where(eq(partyRoles.partyId, party.id))).map((x) => x.role);
      const links = (await db.select().from(partyLinks).where(eq(partyLinks.partyId, party.id))).map((l) => ({ entityType: l.entityType, recordId: l.recordId }));
      res.json({ data: { ...publicParty(party), roles, links } }); } catch (e) { next(e); }
  });
  r.post('/parties/merge', async (req, res, next) => {
    try { if (!hasPermission(req.auth!.permissions, 'tenant.settings')) throw forbidden(); const b = z.object({ fromId: z.string().min(1), intoId: z.string().min(1) }).parse(req.body);
      const m = await mergeParties(db, req.auth!.tenantId, req.auth!.userId, b.fromId, b.intoId); res.status(201).json({ data: { mergeId: m.id } }); } catch (e) { next(e); }
  });
  r.post('/parties/merges/:id/undo', async (req, res, next) => {
    try { if (!hasPermission(req.auth!.permissions, 'tenant.settings')) throw forbidden(); res.json({ data: await undoMerge(db, req.auth!.tenantId, req.auth!.userId, String(req.params.id)) }); } catch (e) { next(e); }
  });

  // ---- one reusable address (governorate, city, area, street, landmark, optional map point) — plan 4.2 ----
  const addrBody = z.object({ governorate: z.string().trim().max(60).optional(), city: z.string().trim().max(80).optional(), area: z.string().trim().max(80).optional(),
    street: z.string().trim().max(160).optional(), landmark: z.string().trim().max(120).optional(),
    lat: z.coerce.number().min(-90).max(90).optional(), lng: z.coerce.number().min(-180).max(180).optional() })
    .refine((a) => (a.lat === undefined) === (a.lng === undefined), { message: 'Enter latitude and longitude together or leave both empty' });
  r.get('/geo/governorates', (_req, res) => { res.json({ data: GOVERNORATES.map(([ar, en]) => ({ ar, en })) }); });
  r.get('/addresses/options', async (req, res, next) => {
    try { await needContacts(req); const t = req.auth!.tenantId; const gov = typeof req.query.governorate === 'string' ? req.query.governorate : ''; const city = typeof req.query.city === 'string' ? req.query.city : '';
      const cities = (await db.selectDistinct({ v: addresses.city }).from(addresses).where(and(eq(addresses.tenantId, t), gov ? eq(addresses.governorate, gov) : undefined)).limit(50)).map((x) => x.v).filter(Boolean);
      const areas = (await db.selectDistinct({ v: addresses.area }).from(addresses).where(and(eq(addresses.tenantId, t), gov ? eq(addresses.governorate, gov) : undefined, city ? eq(addresses.city, city) : undefined)).limit(50)).map((x) => x.v).filter(Boolean);
      res.json({ data: { cities, areas } }); } catch (e) { next(e); }
  });
  r.get('/addresses', async (req, res, next) => {
    try { await needContacts(req); const rows = await db.select().from(addresses).where(eq(addresses.tenantId, req.auth!.tenantId)).orderBy(desc(addresses.createdAt)).limit(20);
      res.json({ data: rows.map(({ tenantId: _t, ...a }) => ({ ...a, text: formatAddress(a) })) }); } catch (e) { next(e); }
  });
  r.post('/addresses', async (req, res, next) => {
    try { await needContacts(req); const b = addrBody.parse(req.body); if (!formatAddress(b)) throw new HttpError(400, 'VALIDATION_ERROR', 'Enter at least one part of the address');
      const dup = await getOne(db.select().from(addresses).where(and(eq(addresses.tenantId, req.auth!.tenantId), b.governorate ? eq(addresses.governorate, b.governorate) : isNull(addresses.governorate), b.city ? eq(addresses.city, b.city) : isNull(addresses.city),
        b.area ? eq(addresses.area, b.area) : isNull(addresses.area), b.street ? eq(addresses.street, b.street) : isNull(addresses.street), b.landmark ? eq(addresses.landmark, b.landmark) : isNull(addresses.landmark))));
      const row = dup ?? await getOne(db.insert(addresses).values({ tenantId: req.auth!.tenantId, governorate: b.governorate, city: b.city, area: b.area, street: b.street, landmark: b.landmark, lat: b.lat === undefined ? null : String(b.lat), lng: b.lng === undefined ? null : String(b.lng) }).returning());
      const { tenantId: _t, ...pub } = row; void _t; res.status(dup ? 200 : 201).json({ data: { ...pub, text: formatAddress(row) } }); } catch (e) { next(e); }
  });

  r.get('/dashboard', async (req, res, next) => {
    try {
      const p = await productOf(db, req.auth!.tenantId); const kpis: Record<string, number> = {}; const labels: Record<string, { en: string; ar: string; money: boolean }> = {};
      const byKey = new Map(p.kpis.map((x) => [x.key, x] as const));
      // a user who sees only some rows of a table (their own tasks, their department's leaves) gets no company-wide totals built on it
      const scopedCache = new Map<string, boolean>(); const scoped = async (entity: string) => { if (!scopedCache.has(entity)) scopedCache.set(entity, !!await ownScope(req, p, entityOf(p, entity))); return scopedCache.get(entity)!; };
      const kpiScoped = async (k: (typeof p.kpis)[number]): Promise<boolean> => await scoped(k.entity) || await someSeq([...(k.derived?.plus ?? []), ...(k.derived?.minus ?? []), ...(k.derived?.ratio ?? [])], async (x) => await kpiScoped(byKey.get(x)!));
      const repo = repoFor(db, req.auth!.tenantId); // cache misses are computed in a worker thread (plan 4.4)
      const val = async (k: (typeof p.kpis)[number]): Promise<number> => {
        if (!k.derived) return repo.kpiAsync(k);
        if (k.derived.ratio) { const [a, b] = await Promise.all(k.derived.ratio.map((x) => val(byKey.get(x)!))); return b ? Math.round((a * (k.derived.percent ? 100 : 1)) / b) : 0; }
        let t = 0; for (const x of k.derived.plus ?? []) t += await val(byKey.get(x)!); for (const x of k.derived.minus ?? []) t -= await val(byKey.get(x)!); return t;
      };
      for (const k of p.kpis) {
        if (k.hidden) continue; // building blocks of derived KPIs
        const def = entityOf(p, k.entity);
        if (!hasPermission(req.auth!.permissions, k.permission ?? `${def.module}.read`)) continue;
        if (await kpiScoped(k)) continue;
        kpis[k.key] = await val(k); labels[k.key] = { en: k.labelEn, ar: k.labelAr, money: !!k.money, ...(k.derived?.percent ? { percent: true } : {}) };
      }
      const built = await customReportDefs(db, req.auth!.tenantId, p); // reports the business built itself: same definition, same checks, same engine
      const reports = (await filterSeq([...p.reports, ...built], async (x) => hasPermission(req.auth!.permissions, `${entityOf(p, x.entity).module}.read`) && !await scoped(x.entity))).map((x) => ({ key: x.key, labelEn: x.labelEn, labelAr: x.labelAr, money: x.agg === 'sum' && entityOf(p, x.entity).fields[x.field ?? '']?.type === 'money', ...((f) => ({ groupRef: f?.type === 'ref' ? f.entity ?? null : null, valueLabels: f?.type === 'enum' ? f.valueLabels : undefined }))(entityOf(p, x.entity).fields[x.groupBy]), ...('customId' in x ? { custom: { id: (x as (typeof built)[number]).customId, pinned: (x as (typeof built)[number]).pinned } } : {}) }));
      res.json({ data: { kpis, labels, reports, scoped: (await filterSeq(p.entities, async (e) => e.ownRows && hasPermission(req.auth!.permissions, `${e.module}.read`) && await scoped(e.key))).map((e) => e.key) } }); // tables this user sees only their own rows of
    } catch (e) { next(e); }
  });
  /** Forecasts and anomalies for any product. Company-wide figures: needs reports.read AND read on every source, and no own-rows limit. */
  r.get('/outlook', async (req, res, next) => {
    try {
      const t = req.auth!.tenantId; const p = await productOf(db, t);
      if (!hasPermission(req.auth!.permissions, 'reports.read')) throw forbidden();
      const s = sourcesOf(p);
      for (const k of [...s.income, ...s.spend].map((x) => x.entity).concat(s.stock.flatMap(([i, m]) => [i, m]))) { const d = entityOf(p, k); need(req, d, 'read'); if (await ownScope(req, p, d)) throw forbidden(); }
      const firm = await getOne(db.select({ tz: tenants.timezone, cur: tenants.currency }).from(tenants).where(eq(tenants.id, t)));
      res.json({ data: { ...(await outlook(db, t, p, dateIn(firm?.tz ?? 'UTC'))), currency: firm?.cur ?? '' } });
    } catch (e) { next(e); }
  });
  r.get('/reports/:key', async (req, res, next) => {
    try {
      const p = await productOf(db, req.auth!.tenantId); const rep = p.reports.find((x) => x.key === req.params.key) ?? await customReportByKey(db, req.auth!.tenantId, p, String(req.params.key));
      if (!rep) throw notFound('Unknown report');
      need(req, entityOf(p, rep.entity), 'read'); if (await ownScope(req, p, entityOf(p, rep.entity))) throw forbidden(); // company-wide totals over rows this user may not see
      res.json({ data: await repoFor(db, req.auth!.tenantId).reportAsync(rep) });
    } catch (e) { next(e); }
  });

  /** Staff booking screen: the same free-time search the public site uses, for a signed-in user who may create bookings. */
  r.get('/booking/availability', async (req, res, next) => {
    try {
      const p = await productOf(db, req.auth!.tenantId); const act = p.publicActions?.find((x) => x.key === 'availability' && x.method === 'GET');
      if (!act) throw notFound('Unknown action'); need(req, entityOf(p, 'appointment'), 'create');
      const input = { ...req.query } as Record<string, unknown>; delete input.code; delete input.phone; // staff do not reschedule through this
      res.json({ data: await withTransaction(db, async (tx) => act.handler(makeHookCtx({ db, tenantId: req.auth!.tenantId, userId: req.auth!.userId, product: p }, tx as unknown as Db), input)) });
    } catch (e) { next(e); }
  });
  /** Food cost per menu item: what its recipe costs at today's weighted-average ingredient prices, against the selling price. A combo costs the sum of its parts. Items with no recipe, or with an ingredient that has no cost yet, are flagged instead of shown as free. */
  r.get('/restaurant/food-cost', async (req, res, next) => {
    try {
      const p = await productOf(db, req.auth!.tenantId); if (!p.entities.some((e) => e.key === 'recipe')) throw notFound('Unknown report'); need(req, entityOf(p, 'recipe'), 'read');
      const c = await withTransaction(db, async (tx) => makeHookCtx({ db, tenantId: req.auth!.tenantId, userId: req.auth!.userId, product: p }, tx as unknown as Db));
      const recipes = new Map((await c.find('recipe')).map((r2) => [String(r2.data.itemId), r2.data.lines as { ingredientId: string; qty: number }[]])); const ing = new Map((await c.find('ingredient')).map((i) => [i.id, Number(i.data.unitCost ?? 0)]));
      const costOf = (itemId: string): { cost: number; complete: boolean } => { const l = recipes.get(itemId); if (!l) return { cost: 0, complete: false }; let cost = 0, complete = true; for (const x of l) { const u = ing.get(x.ingredientId); if (!u) complete = false; cost += x.qty * (u ?? 0); } return { cost, complete }; };
      const rows = (await c.find('menuItem')).map((it) => {
        const d = it.data; const price = Number((d.sizes as { price: number }[] | undefined)?.[0]?.price ?? d.price);
        const parts = d.isCombo === true ? ((d.comboItems as { itemId: string; qty: number }[]) ?? []) : [{ itemId: it.id, qty: 1 }];
        let cost = 0, complete = parts.length > 0; for (const pt of parts) { const k = costOf(pt.itemId); cost += k.cost * pt.qty; complete = complete && k.complete; }
        return { itemId: it.id, name: String(d.name), price, cost: complete ? cost : null, margin: complete ? price - cost : null, marginBp: complete && price > 0 ? Math.round(((price - cost) * 10000) / price) : null, complete };
      }).sort((a2, b2) => String(a2.name).localeCompare(String(b2.name)));
      res.json({ data: rows });
    } catch (e) { next(e); }
  });
  /** Counter lookup for the point of sale: one scan or typed code finds the part by barcode, then SKU, then OEM number. */
  r.get('/auto/lookup', async (req, res, next) => {
    try {
      const p = await productOf(db, req.auth!.tenantId); if (!p.entities.some((e) => e.key === 'partBarcode')) throw notFound('Unknown lookup'); need(req, entityOf(p, 'sparePart'), 'read');
      const code = String(req.query.code ?? '').trim(); if (!code || code.length > 60) throw badRequest('code is required');
      const c = await withTransaction(db, async (tx) => makeHookCtx({ db, tenantId: req.auth!.tenantId, userId: req.auth!.userId, product: p }, tx as unknown as Db));
      const byBarcode = (await c.find('partBarcode', { code }))[0]; const part = (byBarcode && await c.get(String(byBarcode.data.partId))) || (await c.find('sparePart', { sku: code }))[0] || (await c.find('sparePart', { oemNumber: code }))[0];
      if (!part || part.entityType !== 'sparePart' || part.data.active === false) throw notFound('Part not found');
      res.json({ data: { id: part.id, sku: part.data.sku, name: part.data.name, brand: part.data.brand, oemNumber: part.data.oemNumber, unit: part.data.unit, price: part.data.price, wholesalePrice: part.data.wholesalePrice ?? null, stock: Number(part.data.stock ?? 0), shelf: part.data.shelf, alternatives: await alternativesOf(c, part.data) } });
    } catch (e) { next(e); }
  });
  /** Offline counter catalog: every active part with its barcodes, so the counter can keep scanning while the connection is down (at most 5,000 parts and 20,000 barcodes). */
  r.get('/auto/catalog', async (req, res, next) => {
    try {
      const p = await productOf(db, req.auth!.tenantId); const sp = p.entities.find((e) => e.key === 'sparePart'), pb = p.entities.find((e) => e.key === 'partBarcode'); if (!sp || !pb) throw notFound('Unknown lookup');
      need(req, sp, 'read'); const repo = repoFor(db, req.auth!.tenantId); const codes = new Map<string, string[]>();
      for (const b of await repo.each(pb, {}, 20_000)) { const k = String(b.data.partId); codes.set(k, [...(codes.get(k) ?? []), String(b.data.code)]); }
      const parts = (await repo.each(sp, {}, 5_000)).filter((x) => x.data.active !== false).map((x) => ({ id: x.id, sku: x.data.sku, name: x.data.name, oemNumber: x.data.oemNumber ?? null, price: x.data.price, wholesalePrice: x.data.wholesalePrice ?? null, stock: Number(x.data.stock ?? 0), shelf: x.data.shelf, codes: codes.get(x.id) ?? [] }));
      res.json({ data: parts, meta: { at: new Date().toISOString() } });
    } catch (e) { next(e); }
  });
  /** Auto books (plan 7.3): trial balance, profit and loss for [from, to], balance sheet and VAT payable, worked out from the journal (at most 20,000 entries are read). */
  r.get('/auto/accounting', async (req, res, next) => {
    try {
      const p = await productOf(db, req.auth!.tenantId); const je = p.entities.find((e) => e.key === 'journalEntry'), la = p.entities.find((e) => e.key === 'ledgerAccount'); if (!je || !la) throw notFound('Unknown report');
      need(req, je, 'read'); need(req, la, 'read');
      const date = (v: unknown) => (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : undefined); const repo = repoFor(db, req.auth!.tenantId);
      const entries = await repo.each(je, {}, 20_000); const accounts = await repo.each(la, {}, 500);
      res.json({ data: { ...accountingSummary(accounts, entries, date(req.query.from), date(req.query.to)), truncated: entries.length >= 20_000 } });
    } catch (e) { next(e); }
  });
  /** Auto stock analytics (plan 7.3): best sellers, slow and dead stock, turnover, margin per part, reorder suggestions and a branch comparison over the last N days (7-365, default 90). */
  r.get('/auto/analytics', async (req, res, next) => {
    try {
      const p = await productOf(db, req.auth!.tenantId); const sp = p.entities.find((e) => e.key === 'sparePart'), sl = p.entities.find((e) => e.key === 'sale'), ps = p.entities.find((e) => e.key === 'partSupplier'); if (!sp || !sl || !ps) throw notFound('Unknown report');
      need(req, sp, 'read'); need(req, sl, 'read');
      const days = Math.min(365, Math.max(7, Math.floor(Number(req.query.days) || 90))); const repo = repoFor(db, req.auth!.tenantId);
      const lead = new Map<string, number>(); for (const x of await repo.each(ps, {}, 5_000)) if (x.data.leadDays !== undefined && (x.data.preferred === true || !lead.has(String(x.data.partId)))) lead.set(String(x.data.partId), Number(x.data.leadDays));
      res.json({ data: stockAnalytics(await repo.each(sp, {}, 5_000), await repo.each(sl, {}, 20_000), days, new Date(), (id) => lead.get(id) ?? 7) });
    } catch (e) { next(e); }
  });
  /** Business books: the same trial balance / profit and loss / balance sheet / VAT as Auto, plus the balance of every till and bank account. */
  r.get('/business/accounting', async (req, res, next) => {
    try {
      const p = await productOf(db, req.auth!.tenantId); if (p.slug !== 'business') throw notFound('Not available for this product'); const je = entityOf(p, 'journalEntry'), la = entityOf(p, 'ledgerAccount'), ca = entityOf(p, 'cashAccount'); need(req, je, 'read'); need(req, la, 'read');
      const date = (v: unknown) => (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : undefined); const repo = repoFor(db, req.auth!.tenantId); const entries = await repo.each(je, {}, 20_000); const accounts = await repo.each(la, {}, 500);
      const sum = accountingSummary(accounts, entries, date(req.query.from), date(req.query.to)); const bal = (code: string) => { const a = accounts.find((x) => x.data.code === code); return a ? Number(a.data.debitTotal ?? 0) - Number(a.data.creditTotal ?? 0) : 0; };
      const cash = [{ id: null, name: 'cash', kind: 'cash', code: '1000', balance: bal('1000') }, { id: null, name: 'bank', kind: 'bank', code: '1010', balance: bal('1010') }, ...(await repo.each(ca, {}, 200)).map((c) => ({ id: c.id, name: c.data.name, kind: c.data.kind, code: c.data.ledgerCode, balance: bal(String(c.data.ledgerCode)) }))];
      res.json({ data: { ...sum, cash, started: accounts.length > 0, truncated: entries.length >= 20_000 } });
    } catch (e) { next(e); }
  });
  /** Business: open the books for a shop that already has history (one time): cash, unpaid invoices and stock at cost become the opening entry. */
  r.post('/business/books/open', async (req, res, next) => {
    try {
      const p = await productOf(db, req.auth!.tenantId); if (p.slug !== 'business') throw notFound('Not available for this product'); need(req, entityOf(p, 'journalEntry'), 'create');
      res.status(201).json({ data: await withTransaction(db, async (tx) => await openBooks(makeHookCtx({ db, tenantId: req.auth!.tenantId, userId: req.auth!.userId, product: p }, tx as unknown as Db))) });
    } catch (e) { next(e); }
  });
  /** Business: account statement of a customer (invoices and payments) or a supplier (goods received and payments) with a running balance. */
  r.get('/business/statement/:kind/:id', async (req, res, next) => {
    try {
      const t = req.auth!.tenantId; const p = await productOf(db, t); if (p.slug !== 'business') throw notFound('Not available for this product'); const kind = String(req.params.kind); if (!['customer', 'supplier'].includes(kind)) throw notFound('Unknown statement'); const repo = repoFor(db, t);
      const party = await getRecord(db, t, String(req.params.id)); if (!party || party.entityType !== kind) throw notFound('Not found'); const rows: { date: string; type: string; ref: string; debit: number; credit: number }[] = [];
      if (kind === 'customer') {
        const inv = entityOf(p, 'invoice'), pay = entityOf(p, 'payment'); need(req, inv, 'read'); need(req, pay, 'read');
        for (const i of (await repo.each(inv, { params: { customerId: party.id } }, 2_000)).filter((x) => !['draft', 'cancelled'].includes(String(x.data.status)))) { rows.push({ date: i.createdAt.slice(0, 10), type: 'invoice', ref: String(i.code), debit: Number(i.data.total), credit: 0 }); for (const x of await repo.each(pay, { params: { invoiceId: i.id } }, 200)) rows.push({ date: String(x.data.paidAt ?? x.createdAt).slice(0, 10), type: 'payment', ref: String(x.code), debit: 0, credit: Number(x.data.amount) }); }
      } else {
        const po = entityOf(p, 'purchaseOrder'), sp = entityOf(p, 'supplierPayment'); need(req, po, 'read'); need(req, sp, 'read');
        for (const o of await repo.each(po, { params: { supplierId: party.id, status: 'received' } }, 2_000)) rows.push({ date: o.updatedAt.slice(0, 10), type: 'goods_received', ref: String(o.code), debit: 0, credit: Number(o.data.total) });
        for (const x of await repo.each(sp, { params: { supplierId: party.id } }, 2_000)) rows.push({ date: String(x.data.paidAt ?? x.createdAt).slice(0, 10), type: 'payment', ref: String(x.code), debit: Number(x.data.amount), credit: 0 });
      }
      rows.sort((a, b) => a.date.localeCompare(b.date) || a.ref.localeCompare(b.ref)); let run = 0;
      const out = rows.map((x) => { run += kind === 'customer' ? x.debit - x.credit : x.credit - x.debit; return { ...x, balance: run }; });
      res.json({ data: { kind, party: { id: party.id, name: party.data.name }, rows: out, balance: run } }); // customer: what they owe us; supplier: what we owe
    } catch (e) { next(e); }
  });
  /** Business: a printable invoice or payment receipt (a plain page for the browser's print dialog), Arabic or English. Needs invoices.read. */
  const bizPage = (kind: 'invoice' | 'receipt' | 'contract') => async (req: Request, res: import('express').Response, next: import('express').NextFunction) => {
    try {
      const t = req.auth!.tenantId; const p = await productOf(db, t); if (p.slug !== 'business') throw notFound('Not available for this product'); need(req, entityOf(p, kind === 'contract' ? 'contract' : 'invoice'), 'read');
      const rec = await getRecord(db, t, String(req.params.id)); const ar = req.query.lang !== 'en'; const h = escHtml;
      const firm = await getOne(db.select({ n: tenants.name, cur: tenants.currency }).from(tenants).where(eq(tenants.id, t))); const co = firm?.n;
      const money = (n: unknown) => `${fromMinor(Math.round(Number(n ?? 0)), firm?.cur ?? 'EGP')} ${firm?.cur ?? ''}`.trim();
      if (kind === 'contract') { // the agreement as both sides read it: parties, value, period, terms and the signature
        if (!rec || rec.entityType !== 'contract') throw notFound('Not found');
        const cu = await getRecord(db, t, String(rec.data.customerId)); const pj = rec.data.projectId ? await getRecord(db, t, String(rec.data.projectId)) : undefined;
        const row = (a: string, e: string, v: unknown) => (v === undefined || v === null || v === '' ? '' : `<tr><th>${ar ? a : e}</th><td>${h(v)}</td></tr>`); const bill = ENUM_LABELS[String(rec.data.billing)] ?? [String(rec.data.billing), String(rec.data.billing)];
        const css = 'body{font-family:system-ui,sans-serif;max-width:760px;margin:24px auto;padding:0 16px;line-height:1.8}h1{text-align:center;margin-bottom:0}.c{text-align:center;color:#555}table{width:100%;border-collapse:collapse;margin:12px 0}th,td{padding:6px;border-bottom:1px solid #ddd;text-align:start;vertical-align:top}th{width:32%;color:#444}.terms{white-space:pre-wrap;border:1px solid #ddd;border-radius:8px;padding:12px}.sig{display:grid;grid-template-columns:1fr 1fr;gap:24px;margin-top:32px}.sig div{border-top:1px solid #333;padding-top:8px}';
        res.type('html').send(`<!doctype html><html lang="${ar ? 'ar' : 'en'}" dir="${ar ? 'rtl' : 'ltr'}"><meta charset="utf-8"><title>${h(rec.code)}</title><style>${css}</style><h1>${h(rec.data.title)}</h1><p class="c">${h(co)} — ${h(rec.code)}</p>`
          + `<table>${row('الطرف الأول', 'First party', co)}${row('الطرف الثاني (العميل)', 'Second party (client)', [cu?.data.name, cu?.data.company].filter(Boolean).join(' — '))}${row('الرقم الضريبي للعميل', 'Client tax ID', cu?.data.taxId)}${row('العنوان', 'Address', cu?.data.address)}${pj ? row('المشروع', 'Project', pj.data.name) : ''}`
          + `${row('قيمة العقد', 'Contract value', money(rec.data.value))}${row('طريقة المحاسبة', 'Billing', ar ? bill[0] : bill[1])}${row('من', 'From', rec.data.startDate)}${row('إلى', 'To', rec.data.endDate)}</table>`
          + (rec.data.terms ? `<h3>${ar ? 'بنود العقد' : 'Terms'}</h3><div class="terms">${h(rec.data.terms)}</div>` : '')
          + `<div class="sig"><div>${ar ? 'عن الطرف الأول' : 'For the first party'}<br>${h(co)}</div><div>${ar ? 'عن الطرف الثاني' : 'For the second party'}<br>${rec.data.signedBy ? `${h(rec.data.signedBy)} — ${h(String(rec.data.signedAt ?? '').slice(0, 10))}` : '&nbsp;'}</div></div>`); return;
      } const pay = kind === 'receipt' ? rec : undefined; const inv = kind === 'receipt' ? (pay && pay.entityType === 'payment' ? await getRecord(db, t, String(pay.data.invoiceId)) : undefined) : rec;
      if (!inv || inv.entityType !== 'invoice') throw notFound('Not found');
      const cu = await getRecord(db, t, String(inv.data.customerId)); const pj = inv.data.projectId ? await getRecord(db, t, String(inv.data.projectId)) : undefined;
      const items = (inv.data.items as { name: string; qty: number; unitPrice: number; lineTotal: number }[] | undefined) ?? []; const row = (a: string, e: string, v: unknown) => `<tr><th>${ar ? a : e}</th><td>${h(v)}</td></tr>`;
      const css = 'body{font-family:system-ui,sans-serif;max-width:720px;margin:24px auto;padding:0 12px}table{width:100%;border-collapse:collapse;margin:12px 0}th,td{padding:6px;border-bottom:1px solid #ccc;text-align:start}.n{text-align:end}';
      const head = `<!doctype html><html lang="${ar ? 'ar' : 'en'}" dir="${ar ? 'rtl' : 'ltr'}"><meta charset="utf-8"><title>${h(kind === 'receipt' ? pay!.code : inv.code)}</title><style>${css}</style><h2>${h(co)}</h2>`;
      if (kind === 'receipt') { res.type('html').send(`${head}<h3>${ar ? 'إيصال استلام' : 'Payment receipt'} ${h(pay!.code)}</h3><table>${row('العميل', 'Customer', cu?.data.name)}${row('الفاتورة', 'Invoice', inv.code)}${pj ? row('المشروع', 'Project', pj.data.name) : ''}${row('المبلغ المستلم', 'Amount received', money(pay!.data.amount))}${row('طريقة الدفع', 'Method', pay!.data.method)}${row('التاريخ', 'Date', String(pay!.data.paidAt ?? pay!.createdAt).slice(0, 10))}${row('إجمالي الفاتورة', 'Invoice total', money(inv.data.total))}${row('المدفوع حتى الآن', 'Paid so far', money(inv.data.paidAmount))}${row('المتبقي', 'Remaining', money(Number(inv.data.total) - Number(inv.data.paidAmount)))}</table>`); return; }
      const pays = await repoFor(db, t).each(entityOf(p, 'payment'), { params: { invoiceId: inv.id } }, 200);
      res.type('html').send(`${head}<h3>${ar ? 'فاتورة' : 'Invoice'} ${h(inv.code)}</h3><table>${row('العميل', 'Customer', cu?.data.name)}${pj ? row('المشروع', 'Project', pj.data.name) : ''}${row('الحالة', 'Status', inv.data.status)}${inv.data.dueDate ? row('الاستحقاق', 'Due', inv.data.dueDate) : ''}</table>`
        + `<table><tr><th>${ar ? 'البند' : 'Item'}</th><th class="n">${ar ? 'الكمية' : 'Qty'}</th><th class="n">${ar ? 'السعر' : 'Price'}</th><th class="n">${ar ? 'الإجمالي' : 'Total'}</th></tr>${items.map((i) => `<tr><td>${h(i.name)}</td><td class="n">${i.qty}</td><td class="n">${money(i.unitPrice)}</td><td class="n">${money(i.lineTotal)}</td></tr>`).join('')}</table>`
        + `<table>${row('المجموع', 'Subtotal', money(inv.data.subtotal))}${row('الخصم', 'Discount', money(inv.data.discount))}${row('الضريبة', 'Tax', money(inv.data.tax))}${row('الإجمالي', 'Total', money(inv.data.total))}${row('المدفوع', 'Paid', money(inv.data.paidAmount))}${row('المتبقي', 'Remaining', money(Number(inv.data.total) - Number(inv.data.paidAmount)))}</table>`
        + (pays.length ? `<h4>${ar ? 'الدفعات' : 'Payments'}</h4><table>${pays.map((x) => `<tr><td>${h(x.code)}</td><td>${h(String(x.data.paidAt ?? '').slice(0, 10))}</td><td>${h(x.data.method)}</td><td class="n">${money(x.data.amount)}</td></tr>`).join('')}</table>` : ''));
    } catch (e) { next(e); }
  };
  r.get('/business/invoice/:id', bizPage('invoice'));
  r.get('/business/receipt/:id', bizPage('receipt'));
  r.get('/business/contract/:id', bizPage('contract'));
  /** Business performance (plan 7.7): the period from..to (default: this month) against the same length before it. Needs reports.read; books figures need journal read,
   *  the team section needs hr and attendance read; everything else needs invoices, deals and projects read. Every list read is bounded. */
  const insightsOf = async (req: Request) => {
    const t = req.auth!.tenantId; const p = await productOf(db, t); if (p.slug !== 'business') throw notFound('Not available for this product');
    if (!hasPermission(req.auth!.permissions, 'reports.read')) throw forbidden(); // company figures: owners, managers and roles given reports
    const E = (k: string) => entityOf(p, k); for (const k of ['invoice', 'deal', 'project']) need(req, E(k), 'read');
    const can = (k: string) => hasPermission(req.auth!.permissions, `${E(k).module}.read`); const repo = repoFor(db, t); const all = async (k: string, max = 20_000) => await repo.each(E(k), {}, max);
    const firm = await getOne(db.select({ tz: tenants.timezone, cur: tenants.currency, name: tenants.name }).from(tenants).where(eq(tenants.id, t))); const today = dateIn(firm?.tz ?? 'UTC');
    const books = can('journalEntry') && can('ledgerAccount'); const staff = can('employee') && can('attendance') && can('task');
    const rows = { accounts: books ? await all('ledgerAccount', 500) : [], entries: books ? await all('journalEntry') : [], invoices: await all('invoice'), payments: can('payment') ? await all('payment') : [], customers: can('customer') ? await all('customer') : [],
      deals: await all('deal'), projects: await all('project', 5_000), costs: can('projectCost') ? await all('projectCost') : [], services: await all('service', 500),
      ...(staff ? { employees: await all('employee', 2_000), tasks: await all('task'), attendance: await repo.each(E('attendance'), {}, 20_000) } : {}) };
    const truncated = [rows.entries, rows.invoices, rows.payments, rows.deals, rows.costs, rows.tasks ?? [], rows.attendance ?? []].some((x) => x.length >= 20_000);
    return { data: { ...computeInsights(rows, periodOf(req.query.from, req.query.to, today), today), books, truncated, currency: firm?.cur ?? '' }, firm, p };
  };
  /** Business HR (plan 7.7 "سجل الإنجازات"): one employee's record worked out from what they did — tasks done (on time or late), projects they
   *  managed, content they designed that went out, reviews and this year's annual leave. Nothing is copied into a second table. Needs hr.read. */
  r.get('/business/employee/:id/record', async (req, res, next) => {
    try {
      const t = req.auth!.tenantId; const p = await productOf(db, t); if (p.slug !== 'business') throw notFound('Not available for this product'); const E = (k: string) => entityOf(p, k); need(req, E('employee'), 'read');
      const emp = await getRecord(db, t, String(req.params.id)); if (!emp || emp.entityType !== 'employee') throw notFound('Employee not found'); const repo = repoFor(db, t);
      const can = (k: string) => hasPermission(req.auth!.permissions, `${E(k).module}.read`); const by = async (k: string, field: string, max = 2_000) => (can(k) ? await repo.each(E(k), { params: { [field]: emp.id } }, max) : []);
      const tasks = await by('task', 'assigneeId'); const done = tasks.filter((x) => x.data.status === 'done').sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
      const late = (x: (typeof tasks)[number]) => !!x.data.dueDate && x.updatedAt.slice(0, 10) > String(x.data.dueDate);
      const today = dateIn((await getOne(db.select({ tz: tenants.timezone }).from(tenants).where(eq(tenants.id, t))))?.tz ?? 'UTC'); const year = today.slice(0, 4);
      const projects = await by('project', 'managerId', 500); const content = (await by('contentItem', 'designerId')).filter((x) => x.data.status === 'published');
      const leaves = (await by('leaveRequest', 'employeeId', 500)).filter((x) => x.data.status === 'approved' && String(x.data.fromDate).startsWith(year));
      const usedAnnual = leaves.filter((x) => x.data.type === 'annual').reduce((n, x) => n + Number(x.data.days ?? 0), 0);
      const names = new Map<string, string>(); const nameOf = async (id: unknown) => { const k = String(id ?? ''); if (!k) return null; if (!names.has(k)) names.set(k, String((await getRecord(db, t, k))?.data.name ?? '')); return names.get(k) || null; };
      res.json({ data: {
        tasks: { done: done.length, onTime: done.filter((x) => !late(x)).length, open: tasks.length - done.length, overdue: tasks.filter((x) => x.data.status !== 'done' && x.data.dueDate && String(x.data.dueDate) < today).length,
          recent: await mapSeq(done.slice(0, 10), async (x) => ({ id: x.id, title: x.data.title, project: await nameOf(x.data.projectId), doneOn: x.updatedAt.slice(0, 10), late: late(x) })) },
        projects: { managed: projects.length, completed: projects.filter((x) => x.data.status === 'completed').length, recent: projects.slice(-5).reverse().map((x) => ({ id: x.id, name: x.data.name, status: x.data.status })) },
        contentPublished: content.length,
        reviews: (await by('performanceReview', 'employeeId', 50)).map((x) => ({ id: x.id, period: x.data.period, overall: x.data.overall, status: x.data.status })).sort((a, b) => String(b.period).localeCompare(String(a.period))),
        annualLeave: { allowance: Number(emp.data.annualLeaveDays ?? 21), used: usedAnnual, left: Number(emp.data.annualLeaveDays ?? 21) - usedAnnual, year },
      } });
    } catch (e) { next(e); }
  });
  r.get('/business/insights', async (req, res, next) => { try { res.json({ data: (await insightsOf(req)).data }); } catch (e) { next(e); } });
  r.get('/business/insights.xlsx', async (req, res, next) => {
    try {
      const x = await insightsOf(req); need(req, entityOf(x.p, 'invoice'), 'export'); const ar = req.query.lang !== 'en';
      await db.insert(auditLogs).values({ action: 'report.export', tenantId: req.auth!.tenantId, actorId: req.auth!.userId, entity: 'insights', meta: { format: 'xlsx', ...x.data.period } });
      res.setHeader('cache-control', 'no-store'); res.setHeader('content-type', XLSX_TYPE); res.setHeader('content-disposition', `attachment; filename="insights-${x.data.period.from}-${x.data.period.to}.xlsx"`);
      res.send(xlsx(insightSheets(x.data, ar)));
    } catch (e) { next(e); }
  });
  /** The same report as a printable page: the browser's "Save as PDF" makes the PDF (no PDF engine on the server). */
  r.get('/business/insights/print', async (req, res, next) => {
    try {
      const x = await insightsOf(req); const ar = req.query.lang !== 'en'; const h = escHtml; const cur = x.data.currency;
      const fmt = (v: unknown) => (typeof v === 'number' ? v.toLocaleString(intlTag(ar ? 'ar' : 'en'), { maximumFractionDigits: 2 }) : String(v ?? ''));
      const sheets = insightSheets(x.data, ar); const trendMax = Math.max(1, ...x.data.trend.map((m) => Math.max(m.revenue, m.expenses, m.invoiced)));
      const bars = `<div class="trend">${x.data.trend.map((m) => `<div class="m"><div class="b"><i style="height:${Math.round((m.revenue / trendMax) * 100)}%" class="r"></i><i style="height:${Math.round((m.expenses / trendMax) * 100)}%" class="e"></i></div><span>${h(m.month)}</span></div>`).join('')}</div>`
        + `<p class="k"><i class="r"></i> ${ar ? 'الإيرادات' : 'Revenue'} &nbsp; <i class="e"></i> ${ar ? 'المصروفات' : 'Expenses'}</p>`;
      const table = (rows: unknown[][]) => `<table>${rows.map((r2, i) => (r2.length ? `<tr>${r2.map((c) => (i === 0 ? `<th>${h(c)}</th>` : `<td>${h(fmt(c))}</td>`)).join('')}</tr>` : '')).join('')}</table>`;
      const css = 'body{font-family:system-ui,sans-serif;max-width:900px;margin:24px auto;padding:0 16px;color:#111}h1{margin:0}.sub{color:#555;margin:4px 0 16px}h2{font-size:17px;margin:22px 0 6px;border-bottom:2px solid #111;padding-bottom:4px}'
        + 'table{width:100%;border-collapse:collapse;font-size:13px}th,td{padding:5px 6px;border-bottom:1px solid #ddd;text-align:start}td+td,th+th{text-align:end;font-variant-numeric:tabular-nums}'
        + '.trend{display:flex;gap:10px;align-items:flex-end;height:160px;margin-top:10px}.m{flex:1;display:flex;flex-direction:column;align-items:center;gap:4px;height:100%}.b{flex:1;width:100%;display:flex;gap:3px;align-items:flex-end;justify-content:center}.b i{width:38%;display:block;min-height:1px}'
        + 'i.r{background:#257de0}i.e{background:#f47230}.k i{display:inline-block;width:10px;height:10px}.m span{font-size:11px;color:#555}@media print{h2{break-after:avoid}.hint{display:none}}.hint{margin-top:24px;padding:10px;background:#f3f4f6;border-radius:8px;color:#333}';
      res.type('html').send(`<!doctype html><html lang="${ar ? 'ar' : 'en'}" dir="${ar ? 'rtl' : 'ltr'}"><meta charset="utf-8"><title>${ar ? 'تقرير الأداء' : 'Performance report'}</title><style>${css}</style>`
        + `<h1>${h(x.firm?.name)}</h1><p class="sub">${ar ? 'تقرير الأداء' : 'Performance report'} — ${h(x.data.period.from)} → ${h(x.data.period.to)}${cur ? ` (${ar ? 'المبالغ بـ' : 'amounts in'} ${h(cur)})` : ''}</p>`
        + `<h2>${ar ? 'الإيرادات والمصروفات' : 'Revenue and expenses'}</h2>${bars}` + sheets.map((sh) => `<h2>${h(sh.name)}</h2>${table(sh.rows)}`).join('') + `<p class="hint">${ar ? 'للحفظ PDF: اضغط Ctrl+P ثم اختر «حفظ بتنسيق PDF».' : 'To save as PDF: press Ctrl+P and choose "Save as PDF".'}</p>`);
    } catch (e) { next(e); }
  });
  /** Learn: invoices past their due date with money still owed, oldest first, with who to call. */
  r.get('/learn/arrears', async (req, res, next) => {
    try {
      const p = await productOf(db, req.auth!.tenantId); const E = (k: string) => p.entities.find((e) => e.key === k); const inv = E('feeInvoice'), st = E('student'), gl = E('guardianLink'), gd = E('guardian'); if (!inv || !st || !gl || !gd) throw notFound('Unknown report');
      need(req, inv, 'read'); need(req, st, 'read'); const repo = repoFor(db, req.auth!.tenantId); const today = (await tenantLocalNow({ db, tenantId: req.auth!.tenantId, now: new Date() })).date;
      const students = new Map((await repo.each(st, {}, 20_000)).map((x) => [x.id, x] as const)); const guardians = new Map((await repo.each(gd, {}, 20_000)).map((x) => [x.id, x] as const)); const links = await repo.each(gl, {}, 20_000);
      const rows = (await repo.each(inv, {}, 20_000)).filter((i) => i.data.status !== 'void' && Number(i.data.dueAmount) > 0 && i.data.dueDate && String(i.data.dueDate) < today).sort((a, b) => String(a.data.dueDate).localeCompare(String(b.data.dueDate))).slice(0, 500).map((i) => {
        const kin = links.filter((l) => l.data.studentId === i.data.studentId).sort((a, b) => Number(b.data.primary === true) - Number(a.data.primary === true)).map((l) => guardians.get(String(l.data.guardianId))).filter(Boolean);
        return { invoiceId: i.id, code: i.code, studentId: i.data.studentId, student: students.get(String(i.data.studentId))?.data.name, dueDate: i.data.dueDate, dueAmount: i.data.dueAmount, daysLate: Math.floor((Date.parse(today) - Date.parse(String(i.data.dueDate))) / 86_400_000), contacts: kin.map((g) => ({ name: g!.data.name, phone: g!.data.phone })) };
      });
      res.json({ data: { total: rows.reduce((a, r) => a + Number(r.dueAmount), 0), count: rows.length, rows } });
    } catch (e) { next(e); }
  });
  /** Learn: students who need a call - many absences, late fees, unsubmitted work or low exam scores - with the reasons. */
  r.get('/learn/early-warning', async (req, res, next) => {
    try {
      const p = await productOf(db, req.auth!.tenantId); const E = (k: string) => p.entities.find((e) => e.key === k); const names = ['student', 'classAttendance', 'classSession', 'feeInvoice', 'assignment', 'submission', 'enrollment', 'attempt', 'exam']; const D = Object.fromEntries(names.map((n) => [n, E(n)]));
      if (names.some((n) => !D[n])) throw notFound('Unknown report'); need(req, D.student!, 'read'); need(req, D.classAttendance!, 'read');
      const days = Math.min(180, Math.max(7, Math.floor(Number(req.query.days) || 30))); const now = new Date(), cutoff = new Date(now.getTime() - days * 86_400_000).toISOString().slice(0, 10), today = now.toISOString().slice(0, 10); const repo = repoFor(db, req.auth!.tenantId); const all = async (k: string) => await repo.each(D[k]!, {}, 20_000);
      const when = new Map((await all('classSession')).map((c) => [c.id, String(c.data.date)] as const)); const flags = new Map<string, { absences: number; lates: number; overdue: number; missing: number; lowScores: number }>(); const f = (id: string) => { let x = flags.get(id); if (!x) { x = { absences: 0, lates: 0, overdue: 0, missing: 0, lowScores: 0 }; flags.set(id, x); } return x; };
      for (const a of await all('classAttendance')) { const d = when.get(String(a.data.classSessionId)); if (!d || d < cutoff) continue; if (a.data.status === 'absent') f(String(a.data.studentId)).absences++; else if (a.data.status === 'late') f(String(a.data.studentId)).lates++; }
      for (const i of await all('feeInvoice')) if (i.data.status !== 'void' && Number(i.data.dueAmount) > 0 && i.data.dueDate && String(i.data.dueDate) < today) f(String(i.data.studentId)).overdue += Number(i.data.dueAmount);
      const done = new Set((await all('submission')).map((s) => `${s.data.assignmentId}|${s.data.studentId}`)); const asg = (await all('assignment')).filter((a) => a.data.dueDate && String(a.data.dueDate).slice(0, 10) < today);
      for (const en of await all('enrollment')) for (const a of asg) if (a.data.courseId === en.data.courseId && !done.has(`${a.id}|${en.data.studentId}`)) f(String(en.data.studentId)).missing++;
      const pass = new Map((await all('exam')).map((x) => [x.id, Number(x.data.passScore ?? 60)] as const)); for (const t of await all('attempt')) if (t.data.submittedAt && t.data.passed === false && pass.has(String(t.data.examId))) f(String(t.data.studentId)).lowScores++;
      const students = new Map((await all('student')).map((x) => [x.id, x] as const));
      const rows = [...flags].map(([studentId, x]) => { const reasons = [x.absences >= 3 && 'absences', x.lates >= 3 && 'lateness', x.overdue > 0 && 'overdue_fees', x.missing >= 2 && 'missing_work', x.lowScores >= 2 && 'low_scores'].filter(Boolean) as string[]; return { studentId, student: students.get(studentId)?.data.name, ...x, reasons, level: reasons.length >= 2 ? 'high' : 'watch' }; }).filter((x) => x.reasons.length).sort((a, b) => b.reasons.length - a.reasons.length).slice(0, 500);
      res.json({ data: { days, rows } });
    } catch (e) { next(e); }
  });
  /** Learn: a printable payment receipt (a plain page for the browser's print dialog), in Arabic or English. */
  r.get('/learn/receipt/:paymentId', async (req, res, next) => {
    try {
      const p = await productOf(db, req.auth!.tenantId); const E = (k: string) => p.entities.find((e) => e.key === k); const pay = E('feePayment'), inv = E('feeInvoice'), st = E('student'); if (!pay || !inv || !st) throw notFound('Unknown receipt');
      need(req, pay, 'read'); const repo = repoFor(db, req.auth!.tenantId); void repo; const pr = await getRecord(db, req.auth!.tenantId, String(req.params.paymentId)); if (!pr || pr.entityType !== 'feePayment') throw notFound('Receipt not found');
      const iv = (await getRecord(db, req.auth!.tenantId, String(pr.data.invoiceId)))!, stu = await getRecord(db, req.auth!.tenantId, String(iv.data.studentId)); const ar = req.query.lang !== 'en'; const h = escHtml;
      const cur = await tenantCurrency({ db, tenantId: req.auth!.tenantId }); const money = (n: unknown) => fromMinor(Math.round(Number(n)), cur); const row = (a: string, e: string, v: unknown) => `<tr><th>${ar ? a : e}</th><td>${h(v)}</td></tr>`;
      res.type('html').send(`<!doctype html><html lang="${ar ? 'ar' : 'en'}" dir="${ar ? 'rtl' : 'ltr'}"><meta charset="utf-8"><title>${h(pr.code)}</title><style>body{font-family:system-ui,sans-serif;max-width:420px;margin:24px auto}table{width:100%;border-collapse:collapse}th,td{padding:6px;border-bottom:1px solid #ccc;text-align:start}</style><h2>${ar ? 'إيصال دفع' : 'Payment receipt'} ${h(pr.code)}</h2><table>${row('الطالب', 'Student', stu?.data.name)}${row('الفاتورة', 'Invoice', iv.code)}${row('المبلغ المدفوع', 'Amount paid', money(pr.data.amount))}${row('طريقة الدفع', 'Method', pr.data.method)}${row('التاريخ', 'Date', String(pr.data.paidAt ?? pr.createdAt).slice(0, 10))}${row('إجمالي الفاتورة', 'Invoice total', money(iv.data.total))}${row('المتبقي', 'Remaining', money(iv.data.dueAmount))}</table>`);
    } catch (e) { next(e); }
  });
  /** Auto: one inbox for everything waiting for the shop - new booking requests and the appointments still ahead - oldest date first. */
  r.get('/auto/inbox', async (req, res, next) => {
    try {
      const p = await productOf(db, req.auth!.tenantId); const E = (k: string) => p.entities.find((e) => e.key === k); const br = E('bookingRequest'), ap = E('appointment'), ve = E('vehicle'), cu = E('customer'); if (!br || !ap || !ve || !cu) throw notFound('Unknown inbox');
      need(req, br, 'read'); need(req, ap, 'read'); const repo = repoFor(db, req.auth!.tenantId); const today = (await tenantLocalNow({ db, tenantId: req.auth!.tenantId, now: new Date() })).date;
      const veh = new Map((await repo.each(ve, {}, 20_000)).map((v) => [v.id, v] as const)); const cus = new Map((await repo.each(cu, {}, 20_000)).map((c) => [c.id, c] as const));
      const rows = [
        ...(await repo.each(br, {}, 5_000)).filter((b) => b.data.status === 'new').map((b) => ({ type: 'request', id: b.id, code: b.code, kind: b.data.kind, name: b.data.name, phone: b.data.phone, plate: b.data.plate ?? null, date: b.data.preferredDate ?? null, time: b.data.preferredTime ?? null, status: b.data.status })),
        ...(await repo.each(ap, {}, 5_000)).filter((a) => ['scheduled', 'arrived'].includes(String(a.data.status)) && String(a.data.date) >= today).map((a) => { const v = veh.get(String(a.data.vehicleId)); const c = v ? cus.get(String(v.data.customerId)) : undefined; return { type: 'appointment', id: a.id, code: a.code, kind: 'booking', name: c?.data.name ?? null, phone: c?.data.phone ?? null, plate: v?.data.plate ?? null, date: a.data.date, time: a.data.startTime, status: a.data.status }; }),
      ].sort((x, y) => `${x.date ?? '9999'}${x.time ?? ''}`.localeCompare(`${y.date ?? '9999'}${y.time ?? ''}`));
      res.json({ data: { count: rows.length, rows } });
    } catch (e) { next(e); }
  });
  /** Auto: workshop invoices and shop sales in one list with the same shape, newest first (50 per page, `?page=`). */
  r.get('/auto/invoices', async (req, res, next) => {
    try {
      const p = await productOf(db, req.auth!.tenantId); const E = (k: string) => p.entities.find((e) => e.key === k); const inv = E('invoice'), sl = E('sale'); if (!inv || !sl) throw notFound('Unknown list');
      need(req, inv, 'read'); need(req, sl, 'read'); const repo = repoFor(db, req.auth!.tenantId); const page = Math.max(1, Math.floor(Number(req.query.page) || 1));
      const rows = [...(await repo.each(inv, {}, 10_000)).map((i) => ({ source: 'workshop', id: i.id, code: i.code, total: Number(i.data.total), paid: Number(i.data.paidAmount), due: Number(i.data.total) - Number(i.data.paidAmount), status: i.data.status, at: String(i.data.issuedAt ?? i.createdAt) })),
        ...(await repo.each(sl, {}, 10_000)).map((s) => ({ source: 'shop', id: s.id, code: s.code, total: Number(s.data.total), paid: Number(s.data.paidAmount), due: Number(s.data.dueAmount), status: s.data.status, at: String(s.data.soldAt ?? s.createdAt) }))].sort((a, b) => b.at.localeCompare(a.at));
      res.json({ data: { total: rows.length, outstanding: rows.reduce((a, x) => a + Math.max(0, x.due), 0), page, rows: rows.slice((page - 1) * 50, page * 50) } });
    } catch (e) { next(e); }
  });
  /** Row scope: a role named in `ownRows` only sees (and changes) rows that point at their own record, found by login e-mail. Returns null for everyone else. */
  const ownScope = async (req: Request, p: ProductDef, def: EntityDef) => {
    const o = def.ownRows; const team = !!o?.team?.includes(req.auth!.roleName); if (!o || (!o.roles.includes(req.auth!.roleName) && !team)) return null;
    const email = (await getOne(db.select({ e: users.email }).from(users).where(eq(users.id, req.auth!.userId))))?.e?.toLowerCase(); const src = p.entities.find((e) => e.key === o.from); const repo = repoFor(db, req.auth!.tenantId);
    const self = email && src ? (await repo.each(src, { q: email }, 20)).filter((x) => String((x as any).data.email ?? '').toLowerCase() === email).map((x) => x.id) : [];
    const dep = team && self.length ? p.entities.find((e) => e.key === 'department') : undefined; // a manager: plus everyone in the departments they manage
    const depIds = dep ? (await repo.each(dep, { forced: { managerId: self } }, 200)).map((d) => d.id) : [];
    const staff = depIds.length && src ? (await repo.each(src, { forced: { departmentId: depIds } }, 5_000)).map((x) => x.id) : [];
    return { field: o.field, self, team, ids: [...new Set([...self, ...staff])] };
  };
  /** Names of what these rows point at, for targets this user may not list (an employee's own name on their leave request): the row is visible, so its references may be named. Same text as the app's own titles. */
  const refTitles = async (req: Request, p: ProductDef, def: EntityDef, rows: { data: unknown }[]) => {
    const out: Record<string, Record<string, string>> = {};
    for (const [k, f] of Object.entries(def.fields)) {
      const target = f.type === 'ref' && f.entity ? p.entities.find((e) => e.key === f.entity) : undefined;
      if (!target || hasPermission(req.auth!.permissions, `${target.module}.read`)) continue;
      for (const id of [...new Set(rows.map((r) => (r.data as Record<string, unknown>)[k]).filter((x): x is string => typeof x === 'string'))].slice(0, 200)) {
        const t = await getRecord(db, req.auth!.tenantId, id); if (!t || t.entityType !== target.key) continue;
        const base = target.titleField === '$code' ? t.code : (t.data as Record<string, unknown>)[target.titleField];
        (out[target.key] ??= {})[id] = [base ?? id.slice(0, 8), target.titleField !== '$code' && t.code ? `· ${t.code}` : ''].filter(Boolean).join(' ');
      }
    }
    return out;
  };
  r.get('/p/:entity', async (req, res, next) => {
    try {
      const p = await productOf(db, req.auth!.tenantId); const def = entityOf(p, String(req.params.entity)); need(req, def, 'read');
      const q = listParams.parse(req.query);
      const params = Object.fromEntries(Object.entries(req.query).filter(([, v]) => typeof v === 'string')) as Record<string, string>;
      const own = await ownScope(req, p, def); if (own && !own.ids.length) { res.json({ data: [], meta: { total: 0, page: q.page, pageSize: q.pageSize, capped: false, hasMore: false } }); return; }
      const { rows, total, capped, hasMore, nextCursor } = await repoFor(db, req.auth!.tenantId).list(def, { q: q.q, page: q.page, pageSize: q.pageSize, sort: q.sort, dir: q.dir, params, forced: own ? { [own.field]: own.ids } : undefined, cursor: typeof req.query.cursor === 'string' ? req.query.cursor : undefined });
      res.json({ data: rows.map(publicRow), meta: { total, page: q.page, pageSize: q.pageSize, capped, hasMore, nextCursor, refTitles: await refTitles(req, p, def, rows) } });
    } catch (e) { next(e); }
  });
  /** Business: stock per warehouse (product x warehouse), computed from the movement ledger. */
  r.get('/stock-balances', async (req, res, next) => {
    try {
      const t = req.auth!.tenantId; const p = await productOf(db, t); if (p.slug !== 'business') throw notFound('Not available for this product');
      const mv = entityOf(p, 'stockMovement'); need(req, mv, 'read'); const PLUS = ['in', 'adjust_up', 'transfer_in', 'return']; // the same sign rule the stock ledger itself uses (transfers are ledger rows too)
      const all = async (def: EntityDef) => (await repoFor(db, t).each(def, {}, 50_000)).map(publicRow);
      const whs = (await all(entityOf(p, 'warehouse'))).map((w) => ({ id: w.id, name: String((w as any).data.name) })); const prods = new Map((await all(entityOf(p, 'product'))).map((x) => [x.id, x as any]));
      const bal = new Map<string, Record<string, number>>(); for (const m of await repoFor(db, t).stockBalances(PLUS)) { const row = bal.get(m.productId) ?? {}; row[m.warehouseId] = Number(m.qty); bal.set(m.productId, row); }
      const rows = [...bal.entries()].map(([productId, byWarehouse]) => { const pr = prods.get(productId); return { productId, name: pr?.data.name ?? productId, sku: pr?.data.sku ?? '', reorderLevel: pr?.data.reorderLevel ?? null, byWarehouse, total: Object.values(byWarehouse).reduce((a, b) => a + b, 0) }; }).sort((a, b) => String(a.name).localeCompare(String(b.name)));
      res.json({ data: { warehouses: whs, rows } });
    } catch (e) { next(e); }
  });
  /** CSV export of one list: needs `<module>.export`, is tenant-scoped through the same query as the list, capped, and always audited. */
  /** A list as a file: CSV (raw values, for other systems) or Excel (labels in the chosen language, for people). Same filters, permission, row cap and audit entry. */
  r.get('/p/:entity/export.:fmt(csv|xlsx)', async (req, res, next) => {
    try {
      const p = await productOf(db, req.auth!.tenantId); const def = entityOf(p, String(req.params.entity)); need(req, def, 'read'); need(req, def, 'export');
      const params = Object.fromEntries(Object.entries(req.query).filter(([, v]) => typeof v === 'string')) as Record<string, string>;
      const q = typeof req.query.q === 'string' ? req.query.q.slice(0, 100) : undefined;
      const own = await ownScope(req, p, def); // a scoped employee exports only the rows they can list
      const out = (await repoFor(db, req.auth!.tenantId).each(def, { q, params, forced: own ? { [own.field]: own.ids } : undefined }, EXPORT_MAX)).map(publicRow).slice(0, EXPORT_MAX);
      await db.insert(auditLogs).values({ action: 'record.export', tenantId: req.auth!.tenantId, actorId: req.auth!.userId, entity: def.key, meta: { rows: out.length, format: req.params.fmt } });
      res.setHeader('cache-control', 'no-store');
      if (req.params.fmt === 'xlsx') {
        res.setHeader('content-type', XLSX_TYPE); res.setHeader('content-disposition', `attachment; filename="${def.key}.xlsx"`);
        res.send(xlsx([await exportSheet(db, req.auth!.tenantId, p, def, out as never, req.query.lang !== 'en')])); return;
      }
      const cols = ['code', ...Object.entries(def.fields).filter(([, f]) => f.type !== 'lines').map(([k]) => k)];
      const body = '\uFEFF' + [cols, ...out.map((row) => cols.map((c) => (c === 'code' ? (row as any).code : (row as any).data?.[c])))].map((l) => l.map(csvCell).join(',')).join('\r\n');
      res.setHeader('content-type', 'text/csv; charset=utf-8'); res.setHeader('content-disposition', `attachment; filename="${def.key}.csv"`); res.send(body);
    } catch (e) { next(e); }
  });
  r.get('/p/:entity/:id', async (req, res, next) => {
    try {
      const p = await productOf(db, req.auth!.tenantId); const def = entityOf(p, String(req.params.entity)); need(req, def, 'read');
      const rec = await getRecord(db, req.auth!.tenantId, String(req.params.id));
      if (!rec || rec.entityType !== def.key) throw notFound(`${def.labelEn} not found`);
      const own = await ownScope(req, p, def); if (own && !own.ids.includes(String((rec.data as Record<string, unknown>)[own.field]))) throw notFound(`${def.labelEn} not found`); // somebody else's row looks like a missing one
      if (def.sensitive) await db.insert(auditLogs).values({ action: 'record.read', tenantId: req.auth!.tenantId, actorId: req.auth!.userId, entity: def.key, entityId: rec.id });
      res.json({ data: publicRow(rec), meta: { refTitles: await refTitles(req, p, def, [rec]) } });
    } catch (e) { next(e); }
  });
  r.post('/p/:entity', async (req, res, next) => {
    try {
      const p = await productOf(db, req.auth!.tenantId); const def = entityOf(p, String(req.params.entity)); need(req, def, def.createAction ?? 'create');
      await assertWithinLimit(db, req.auth!.tenantId, 'maxRecords');
      const own = await ownScope(req, p, def); if (own) { if (!own.ids.length) throw forbidden(); const want = String(req.body?.[own.field] ?? ''); if (own.team && want && !own.ids.includes(want)) throw forbidden(); req.body = { ...req.body, [own.field]: own.ids.includes(want) ? want : own.self[0] ?? own.ids[0] }; } // a scoped employee creates for themselves; a manager also for their department
      // ?dupCheck=1 (sent by the app's own form) refuses a second registration of the same person unless ?force=1 confirms it
      res.status(201).json({ data: publicRow(await createRecord(ctx(req, p), def, req.body, { dupCheck: req.query.dupCheck === '1' && req.query.force !== '1' })) });
    } catch (e) { next(e); }
  });
  r.patch('/p/:entity/:id', async (req, res, next) => {
    try {
      const p = await productOf(db, req.auth!.tenantId); const def = entityOf(p, String(req.params.entity)); need(req, def, 'update');
      if (def.approvals && typeof req.body?.[def.approvals.field] === 'string' && def.approvals.values.includes(req.body[def.approvals.field])) need(req, def, 'approve');
      const own = await ownScope(req, p, def); if (own) { const cur = await getRecord(db, req.auth!.tenantId, String(req.params.id)); if (!cur || cur.entityType !== def.key || !own.ids.includes(String((cur.data as Record<string, unknown>)[own.field]))) throw notFound(`${def.labelEn} not found`); if (req.body && own.field in req.body && !own.ids.includes(String(req.body[own.field]))) req.body = { ...req.body, [own.field]: (cur.data as Record<string, unknown>)[own.field] };
        if (def.approvals && def.approvals.values.includes(String(req.body?.[def.approvals.field])) && own.self.includes(String((cur.data as Record<string, unknown>)[own.field]))) throw forbidden(); } // nobody approves their own request
      res.json({ data: publicRow(await updateRecord(ctx(req, p), def, String(req.params.id), req.body)) });
    } catch (e) { next(e); }
  });
  r.delete('/p/:entity/:id', async (req, res, next) => {
    try {
      const p = await productOf(db, req.auth!.tenantId); const def = entityOf(p, String(req.params.entity)); need(req, def, 'delete');
      await deleteRecord(ctx(req, p), def, String(req.params.id)); res.json({ data: { ok: true } });
    } catch (e) { next(e); }
  });
  return r;
}

/** Public website data + forms; tenant is resolved from the Host header only (verified domain or subdomain). */
const catalogCache = new TtlCache<Awaited<ReturnType<typeof publicCatalog>>>(10_000);
export function productPublicRouter(db: Db, resolveTenant: (host: string) => Promise<{ id: string } | undefined>, formLimiter: import('express').RequestHandler, afterWrite: (tenantId: string) => Promise<void> = async () => {}) {
  const r = Router();
  const tenantOf = async (req: Request) => { const t = await resolveTenant(req.hostname.toLowerCase()); if (!t) throw notFound('Site not found'); return t.id; };
  r.get('/site-meta', async (req, res, next) => {
    try {
      const tenantId = await tenantOf(req); const p = await productOf(db, tenantId);
      const spec = (def: EntityDef, keys: string[]) => Object.fromEntries(keys.filter((k) => def.fields[k]).map((k) => [k, { type: def.fields[k].type, required: !!def.fields[k].required, values: def.fields[k].values, entity: def.fields[k].entity, labelAr: def.fields[k].labelAr, labelEn: def.fields[k].labelEn, valueLabels: def.fields[k].valueLabels }]));
      res.json({ data: { productSlug: p.slug,
        catalogs: p.entities.filter((e) => e.public).map((e) => ({ entity: e.key, labelEn: e.public!.title?.[1] ?? SECTION_TITLES[e.key]?.[1] ?? e.labelEn, labelAr: e.public!.title?.[0] ?? (p.slug === 'medical' && e.key === 'service' ? 'خدماتنا الطبية' : SECTION_TITLES[e.key]?.[0]) ?? e.labelAr, titleField: e.titleField, filterable: e.public!.filterable ?? [], fields: e.public!.fields.filter((f) => e.fields[f]).map((f) => ({ key: f, type: e.fields[f].type, labelAr: e.fields[f].labelAr, labelEn: e.fields[f].labelEn, valueLabels: e.fields[f].valueLabels })) })),
        forms: p.publicForms.map((f) => { const def = entityOf(p, f.entity); return { key: f.key, labelEn: def.labelEn, labelAr: def.labelAr, fields: spec(def, f.fields) }; }),
        actions: (p.publicActions ?? []).map((a) => ({ key: a.key, method: a.method })) } });
    } catch (e) { next(e); }
  });
  r.get('/catalog/:entity', async (req, res, next) => {
    try {
      const tenantId = await tenantOf(req); const p = await productOf(db, tenantId); const def = entityOf(p, String(req.params.entity));
      if (!def.public) throw notFound('Unknown catalog');
      const params = Object.fromEntries(Object.entries(req.query).filter(([, v]) => typeof v === 'string')) as Record<string, string>;
      const page = Math.max(1, Number(params.page) || 1); const pageSize = Math.min(50, Math.max(1, Number(params.pageSize) || 24));
      // public pages are cached for a few seconds (same answer for every visitor, one query per TTL)
      const out = await catalogCache.getAsync(`${tenantId}|${tenantVersion(tenantId)}|${def.key}|${JSON.stringify(params)}`, async () => await publicCatalog(db, tenantId, def, params, page, pageSize));
      res.setHeader('cache-control', 'public, max-age=5, stale-while-revalidate=30');
      res.json({ data: out.rows, meta: { total: out.total, page, pageSize } });
    } catch (e) { next(e); }
  });
  r.post('/forms/:key', formLimiter, async (req, res, next) => {
    try {
      const tenantId = await tenantOf(req); const p = await productOf(db, tenantId); const form = p.publicForms.find((f) => f.key === req.params.key);
      if (!form) throw notFound('Unknown form');
      const body = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>;
      if (typeof body.website === 'string' && body.website) return void res.status(201).json({ data: { ok: true } }); // honeypot
      await assertWritable(db, tenantId); await assertWithinLimit(db, tenantId, 'maxRecords');
      const def = entityOf(p, form.entity);
      await createRecord({ db, tenantId, userId: null, product: p }, def, { ...form.defaults, ...Object.fromEntries(form.fields.filter((f) => f in body).map((f) => [f, body[f]])) });
      res.status(201).json({ data: { ok: true } });
    } catch (e) { next(e instanceof HttpError && e.status === 402 ? new HttpError(503, 'UNAVAILABLE', 'This business is not accepting requests right now') : e); }
  });
  r.all('/actions/:key', formLimiter, async (req, res, next) => {
    try {
      const tenantId = await tenantOf(req); const p = await productOf(db, tenantId);
      const a = p.publicActions?.find((x) => x.key === req.params.key && x.method === req.method);
      if (!a) throw notFound('Unknown action');
      const input = (req.method === 'GET' ? req.query : req.body) as Record<string, unknown>;
      if (a.write) {
        if (typeof input?.website === 'string' && input.website) return void res.status(201).json({ data: { ok: true } });
        await assertWritable(db, tenantId); await assertWithinLimit(db, tenantId, 'maxRecords');
      }
      const out = await withTransaction(db, async (tx) => a.handler(makeHookCtx({ db, tenantId, userId: null, product: p }, tx as unknown as Db), input ?? {}));
      if (a.write) await afterWrite(tenantId).catch(() => {}); // deliver queued messages after the data is committed
      // a lookup (shipment or order tracking) brings the names of what it shows, from the one dictionary the dashboard uses
      const labels: Record<string, readonly [string, string]> = {};
      if (!a.write && out && typeof out === 'object' && !Array.isArray(out)) for (const [k, v] of Object.entries(out as Record<string, unknown>)) {
        if (FIELD_LABELS[k]) labels[k] = FIELD_LABELS[k];
        for (const x of Array.isArray(v) ? v.map((e) => (e as { status?: unknown })?.status) : [v]) if (typeof x === 'string' && ENUM_LABELS[x]) labels[x] = ENUM_LABELS[x];
      }
      res.status(a.status ?? 200).json({ data: out, ...(Object.keys(labels).length ? { meta: { labels } } : {}) });
    } catch (e) { next(e instanceof HttpError && e.status === 402 ? new HttpError(503, 'UNAVAILABLE', 'This business is not accepting requests right now') : e); }
  });
  return r;
}
export { requirePermission, and };
