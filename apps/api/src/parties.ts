import { and, eq, inArray, isNull, like, or, sql } from 'drizzle-orm';
import { logLine } from './request-log';
import { auditLogs, partyLinks, partyMerges, parties, partyRoles, records, type Db } from '@codela/db';
import { HttpError } from './errors';

// One contact (party) per person or company, with several roles (plan 4.2). Existing records are never modified or deleted:
// party_links is the "old record -> contact" mapping table, party_merges lets a merge be undone, `batch` lets a backfill be rolled back.
export const PARTY_ROLE_BY_ENTITY: Record<string, string> = {
  patient: 'patient', doctor: 'doctor', client: 'client', lead: 'lead', broker: 'broker', customer: 'customer', supplier: 'supplier', technician: 'technician',
  student: 'student', instructor: 'instructor', worker: 'worker', staff: 'staff', driver: 'driver', employee: 'employee',
};
export const ROLE_LABELS: Record<string, [string, string]> = {
  patient: ['مريض', 'Patient'], doctor: ['طبيب', 'Doctor'], client: ['عميل', 'Client'], lead: ['عميل محتمل', 'Lead'], broker: ['وسيط', 'Broker'], customer: ['عميل', 'Customer'], supplier: ['مورد', 'Supplier'],
  technician: ['فني', 'Technician'], student: ['طالب', 'Student'], instructor: ['مدرّس', 'Instructor'], worker: ['عامل', 'Worker'], staff: ['موظف', 'Staff'], driver: ['سائق', 'Driver'], employee: ['موظف', 'Employee'],
};

const AR_DIGITS = '٠١٢٣٤٥٦٧٨٩'; const FA_DIGITS = '۰۱۲۳۴۵۶۷۸۹';
/** 01012345678 whatever the way it was typed: Arabic digits, spaces, dashes, +20 / 0020 prefixes. Returns null when there is nothing usable. */
export function normPhone(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  let s = [...raw].map((ch) => { const a = AR_DIGITS.indexOf(ch); const f = FA_DIGITS.indexOf(ch); return a >= 0 ? String(a) : f >= 0 ? String(f) : ch; }).join('').replace(/[^\d+]/g, '');
  if (s.startsWith('+')) s = s.slice(1); if (s.startsWith('00')) s = s.slice(2);
  if (s.startsWith('20') && s.length === 12) s = '0' + s.slice(2);
  if (s.length === 10 && s.startsWith('1')) s = '0' + s;
  return s.length >= 7 ? s : null;
}
export const normEmail = (raw: unknown): string | null => (typeof raw === 'string' && raw.includes('@') ? raw.trim().toLowerCase() : null);

export interface PartyInput { name: string; phone?: string | null; email?: string | null; address?: string | null }
export type Party = typeof parties.$inferSelect;

/** Live contacts (not merged away) that share the phone or the email. */
export function findMatches(db: Db, tenantId: string, input: { phone?: unknown; email?: unknown }, excludePartyId?: string): (Party & { roles: string[] })[] {
  const ph = normPhone(input.phone); const em = normEmail(input.email);
  if (!ph && !em) return [];
  const conds = [ph ? eq(parties.phoneNorm, ph) : undefined, em ? eq(parties.emailNorm, em) : undefined].filter((x) => !!x);
  const rows = db.select().from(parties).where(and(eq(parties.tenantId, tenantId), isNull(parties.mergedInto), or(...conds))).limit(20).all().filter((p) => p.id !== excludePartyId);
  return withRoles(db, rows);
}
function withRoles(db: Db, rows: Party[]): (Party & { roles: string[] })[] {
  if (!rows.length) return [];
  const roles = db.select().from(partyRoles).where(inArray(partyRoles.partyId, rows.map((r) => r.id))).all();
  return rows.map((r) => ({ ...r, roles: roles.filter((x) => x.partyId === r.id).map((x) => x.role) }));
}

/** Attach a record to a contact: reuse the contact with the same phone/email, otherwise create one; add the role; remember the link. Never throws into the caller's transaction. */
export function syncParty(db: Db, tenantId: string, entityKey: string, rec: { id: string; data: Record<string, unknown> }, batch: string | null = null): string | null {
  const role = PARTY_ROLE_BY_ENTITY[entityKey]; const name = typeof rec.data.name === 'string' ? rec.data.name.trim() : '';
  if (!role || !name) return null;
  try {
    const existingLink = db.select().from(partyLinks).where(and(eq(partyLinks.tenantId, tenantId), eq(partyLinks.entityType, entityKey), eq(partyLinks.recordId, rec.id))).get();
    const phone = typeof rec.data.phone === 'string' ? rec.data.phone : null; const email = typeof rec.data.email === 'string' ? rec.data.email : null;
    const address = typeof rec.data.address === 'string' ? rec.data.address : null;
    if (existingLink) {
      // the same record edited: keep the contact in step only while this record is its only owner
      const others = db.select({ n: sql<number>`count(*)` }).from(partyLinks).where(and(eq(partyLinks.partyId, existingLink.partyId))).get()!.n;
      if (others <= 1) db.update(parties).set({ name, phone, phoneNorm: normPhone(phone), email, emailNorm: normEmail(email), address, updatedAt: new Date().toISOString() }).where(eq(parties.id, existingLink.partyId)).run();
      return existingLink.partyId;
    }
    const match = findMatches(db, tenantId, { phone, email })[0];
    let partyId = match?.id;
    if (!partyId) partyId = db.insert(parties).values({ tenantId, name, phone, phoneNorm: normPhone(phone), email, emailNorm: normEmail(email), address, batch }).returning({ id: parties.id }).get().id;
    db.insert(partyRoles).values({ tenantId, partyId, role, batch }).onConflictDoNothing().run();
    db.insert(partyLinks).values({ tenantId, partyId, entityType: entityKey, recordId: rec.id, batch }).onConflictDoNothing().run();
    return partyId;
  } catch (e) { logLine({ level: 'warn', msg: 'parties sync failed (record kept)', error: String((e as Error).message).slice(0, 300) }); return null; }
}

/** Used by the create form: an existing contact already registered under the same entity (same person twice) blocks creation unless confirmed. */
export function assertNotDuplicate(db: Db, tenantId: string, entityKey: string, data: Record<string, unknown>): void {
  if (!PARTY_ROLE_BY_ENTITY[entityKey]) return;
  const matches = findMatches(db, tenantId, { phone: data.phone, email: data.email });
  for (const m of matches) {
    const link = db.select({ id: partyLinks.id }).from(partyLinks).where(and(eq(partyLinks.partyId, m.id), eq(partyLinks.entityType, entityKey))).get();
    if (link) throw new HttpError(409, 'DUPLICATE_CONTACT', 'This person is already registered. Open the existing record, or confirm to add anyway.', { phone: [m.name] });
  }
}

/** The record was deleted: drop its link (the contact stays, it may belong to other records). */
export function unlinkParty(db: Db, tenantId: string, entityKey: string, recordId: string): void {
  try { db.delete(partyLinks).where(and(eq(partyLinks.tenantId, tenantId), eq(partyLinks.entityType, entityKey), eq(partyLinks.recordId, recordId))).run(); } catch { /* the record is already gone; a stale link is harmless */ }
}

export function listParties(db: Db, tenantId: string, q: { q?: string; role?: string; limit?: number; offset?: number }) {
  const limit = Math.min(q.limit ?? 25, 100); const offset = q.offset ?? 0;
  const conds = [eq(parties.tenantId, tenantId), isNull(parties.mergedInto)];
  const term = q.q?.trim();
  if (term) { const t = `%${term.replace(/[%_]/g, '')}%`; const np = normPhone(term); conds.push(or(like(parties.name, t), like(parties.phone, t), like(parties.email, t), np ? like(parties.phoneNorm, `%${np}%`) : undefined)!); }
  if (q.role) conds.push(sql`exists (select 1 from party_roles r where r.party_id = ${parties.id} and r.role = ${q.role})`);
  const rows = db.select().from(parties).where(and(...conds)).orderBy(parties.name).limit(limit + 1).offset(offset).all();
  const page = withRoles(db, rows.slice(0, limit));
  const links = page.length ? db.select().from(partyLinks).where(inArray(partyLinks.partyId, page.map((p) => p.id))).all() : [];
  return { rows: page.map((p) => ({ ...p, links: links.filter((l) => l.partyId === p.id).map((l) => ({ entityType: l.entityType, recordId: l.recordId })) })), hasMore: rows.length > limit };
}

/** Groups of live contacts that share a phone (or email): the suggestions shown for merging. */
export function duplicateGroups(db: Db, tenantId: string): { key: string; kind: 'phone' | 'email'; parties: (Party & { roles: string[] })[] }[] {
  const out: { key: string; kind: 'phone' | 'email'; parties: (Party & { roles: string[] })[] }[] = [];
  for (const [col, kind] of [[parties.phoneNorm, 'phone'], [parties.emailNorm, 'email']] as const) {
    const dups = db.select({ k: col }).from(parties).where(and(eq(parties.tenantId, tenantId), isNull(parties.mergedInto), sql`${col} is not null`)).groupBy(col).having(sql`count(*) > 1`).limit(50).all();
    for (const d of dups) { const rows = db.select().from(parties).where(and(eq(parties.tenantId, tenantId), isNull(parties.mergedInto), eq(col, d.k!))).all(); out.push({ key: d.k!, kind, parties: withRoles(db, rows) }); }
  }
  return out;
}

/** Merge `fromId` into `intoId`: roles and links move, the source stays (hidden, mergedInto set). Undoable. */
export function mergeParties(db: Db, tenantId: string, actorId: string, fromId: string, intoId: string) {
  if (fromId === intoId) throw new HttpError(400, 'VALIDATION_ERROR', 'Choose two different contacts');
  return db.transaction((tx) => {
    const t = tx as unknown as Db;
    const from = t.select().from(parties).where(and(eq(parties.id, fromId), eq(parties.tenantId, tenantId), isNull(parties.mergedInto))).get();
    const into = t.select().from(parties).where(and(eq(parties.id, intoId), eq(parties.tenantId, tenantId), isNull(parties.mergedInto))).get();
    if (!from || !into) throw new HttpError(404, 'NOT_FOUND', 'Contact not found');
    const roles = t.select().from(partyRoles).where(eq(partyRoles.partyId, fromId)).all();
    const links = t.select().from(partyLinks).where(eq(partyLinks.partyId, fromId)).all();
    const fields = { phone: into.phone, phoneNorm: into.phoneNorm, email: into.email, emailNorm: into.emailNorm, address: into.address };
    for (const r of roles) t.insert(partyRoles).values({ tenantId, partyId: intoId, role: r.role }).onConflictDoNothing().run();
    t.update(partyLinks).set({ partyId: intoId }).where(eq(partyLinks.partyId, fromId)).run();
    t.update(parties).set({ phone: into.phone ?? from.phone, phoneNorm: into.phoneNorm ?? from.phoneNorm, email: into.email ?? from.email, emailNorm: into.emailNorm ?? from.emailNorm, address: into.address ?? from.address, updatedAt: new Date().toISOString() }).where(eq(parties.id, intoId)).run();
    t.update(parties).set({ mergedInto: intoId }).where(eq(parties.id, fromId)).run();
    const m = t.insert(partyMerges).values({ tenantId, fromPartyId: fromId, intoPartyId: intoId, actorId, snapshot: { roles: roles.map((r) => r.role), linkIds: links.map((l) => l.id), fields } }).returning().get();
    t.insert(auditLogs).values({ action: 'party.merged', tenantId, actorId, entity: 'party', entityId: intoId, meta: { fromId, mergeId: m.id } }).run();
    return m;
  });
}

export function undoMerge(db: Db, tenantId: string, actorId: string, mergeId: string) {
  return db.transaction((tx) => {
    const t = tx as unknown as Db;
    const m = t.select().from(partyMerges).where(and(eq(partyMerges.id, mergeId), eq(partyMerges.tenantId, tenantId))).get();
    if (!m) throw new HttpError(404, 'NOT_FOUND', 'Merge not found');
    if (m.undoneAt) throw new HttpError(409, 'CONFLICT', 'This merge was already undone');
    if (m.snapshot.linkIds.length) t.update(partyLinks).set({ partyId: m.fromPartyId }).where(inArray(partyLinks.id, m.snapshot.linkIds)).run();
    t.update(parties).set({ mergedInto: null }).where(eq(parties.id, m.fromPartyId)).run();
    // roles the target only got through this merge are removed again, unless the target has another record of that role
    const stillHas = new Set(t.select({ e: partyLinks.entityType }).from(partyLinks).where(eq(partyLinks.partyId, m.intoPartyId)).all().map((l) => PARTY_ROLE_BY_ENTITY[l.e]));
    for (const role of m.snapshot.roles) if (!stillHas.has(role)) t.delete(partyRoles).where(and(eq(partyRoles.partyId, m.intoPartyId), eq(partyRoles.role, role))).run();
    t.update(parties).set(m.snapshot.fields as Partial<Party>).where(eq(parties.id, m.intoPartyId)).run();
    t.update(partyMerges).set({ undoneAt: new Date().toISOString() }).where(eq(partyMerges.id, mergeId)).run();
    t.insert(auditLogs).values({ action: 'party.merge_undone', tenantId, actorId, entity: 'party', entityId: m.intoPartyId, meta: { mergeId } }).run();
    return { undone: true };
  });
}

/** Build contacts from records that already exist. Records are only read. batch id makes the whole run reversible. */
export function backfillParties(db: Db, batch: string, opts: { apply: boolean; tenantId?: string }) {
  const stats = { scanned: 0, linked: 0, createdParties: 0, reused: 0, skipped: 0 };
  const keys = Object.keys(PARTY_ROLE_BY_ENTITY);
  const rows = db.select().from(records).where(and(inArray(records.entityType, keys), opts.tenantId ? eq(records.tenantId, opts.tenantId) : undefined)).all();
  const run = (t: Db) => {
    for (const r of rows) {
      stats.scanned++;
      const data = r.data as Record<string, unknown>;
      if (typeof data.name !== 'string' || !data.name.trim()) { stats.skipped++; continue; }
      const had = t.select({ id: partyLinks.id }).from(partyLinks).where(and(eq(partyLinks.tenantId, r.tenantId), eq(partyLinks.entityType, r.entityType), eq(partyLinks.recordId, r.id))).get();
      if (had) { stats.skipped++; continue; }
      const before = t.select({ n: sql<number>`count(*)` }).from(parties).where(eq(parties.tenantId, r.tenantId)).get()!.n;
      const pid = syncParty(t, r.tenantId, r.entityType, { id: r.id, data }, batch);
      if (!pid) { stats.skipped++; continue; }
      stats.linked++;
      const after = t.select({ n: sql<number>`count(*)` }).from(parties).where(eq(parties.tenantId, r.tenantId)).get()!.n;
      if (after > before) stats.createdParties++; else stats.reused++;
    }
  };
  if (opts.apply) db.transaction((tx) => { run(tx as unknown as Db); db.insert(auditLogs).values({ action: 'party.backfill', meta: { batch, ...stats } }).run(); });
  else { try { db.transaction((tx) => { run(tx as unknown as Db); throw new RollbackSignal(); }); } catch (e) { if (!(e instanceof RollbackSignal)) throw e; } } // dry run: everything is undone
  return stats;
}
class RollbackSignal extends Error {}
/** Remove everything a backfill batch created (records were never touched). */
export function rollbackBackfill(db: Db, batch: string) {
  return db.transaction((tx) => {
    const t = tx as unknown as Db;
    const l = t.delete(partyLinks).where(eq(partyLinks.batch, batch)).run().changes;
    const r = t.delete(partyRoles).where(eq(partyRoles.batch, batch)).run().changes;
    const p = t.delete(parties).where(eq(parties.batch, batch)).run().changes;
    t.insert(auditLogs).values({ action: 'party.backfill_rolled_back', meta: { batch, links: l, roles: r, parties: p } }).run();
    return { links: l, roles: r, parties: p };
  });
}
