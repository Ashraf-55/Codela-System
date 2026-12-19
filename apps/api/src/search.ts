import { TtlCache, tenantVersion } from './cache';
import { and, count, eq, inArray, like, sql, asc } from 'drizzle-orm';
import { searchIndex, type Db, getOne } from '@codela/db';
import { hasPermission } from '@codela/shared';

const ARABIC_DIGITS = '٠١٢٣٤٥٦٧٨٩', PERSIAN_DIGITS = '۰۱۲۳۴۵۶۷۸۹';
/** Lowercase, Arabic/Persian digits -> latin, strip tashkeel & tatweel, collapse whitespace. */
export function normalize(s: string): string {
  return s.toLowerCase()
    .replace(/[٠-٩]/g, (d) => String(ARABIC_DIGITS.indexOf(d)))
    .replace(/[۰-۹]/g, (d) => String(PERSIAN_DIGITS.indexOf(d)))
    .replace(/[\u064B-\u065F\u0670\u0640]/g, '')
    .replace(/\s+/g, ' ').trim();
}
const escapeLike = (t: string) => t.replace(/[\\%_]/g, (c) => `\\${c}`);

export interface IndexEntry { entityType: string; entityId: string; title: string; subtitle?: string | null; terms: (string | null | undefined)[]; permissionKey: string }

export async function indexEntity(db: Db, tenantId: string, e: IndexEntry) {
  const keywords = normalize([e.title, ...e.terms].filter(Boolean).join(' '));
  await db.insert(searchIndex).values({ tenantId, entityType: e.entityType, entityId: e.entityId, title: e.title,
    subtitle: e.subtitle ?? null, keywords, permissionKey: e.permissionKey })
    .onConflictDoUpdate({ target: [searchIndex.tenantId, searchIndex.entityType, searchIndex.entityId],
      set: { title: e.title, subtitle: e.subtitle ?? null, keywords, permissionKey: e.permissionKey, updatedAt: sql`(strftime('%Y-%m-%dT%H:%M:%fZ','now'))` } });
}
export async function removeFromIndex(db: Db, tenantId: string, entityType: string, entityId: string) {
  await db.delete(searchIndex).where(and(eq(searchIndex.tenantId, tenantId), eq(searchIndex.entityType, entityType), eq(searchIndex.entityId, entityId)));
}

/** FTS5 (trigram) MATCH text for the tokens that are long enough for it; shorter tokens still go through LIKE. Every term is double-quoted so user input can never inject FTS syntax. */
export const ftsTokens = (q: string) => normalize(q).split(' ').filter(Boolean);
/** Only the words go into MATCH. Tenant and entity are filtered on the joined search_index row: putting them inside MATCH makes SQLite intersect a posting list as long as the whole business (measured ~20x slower on 100k records). */
export const ftsQuery = (tokens: string[]) => tokens.map((t) => `keywords : "${t.replace(/"/g, '""')}"`).join(' AND ');

const keysCache = new TtlCache<string[]>(60_000, 2000);

export interface SearchParams { q: string; page: number; pageSize: number; entityType?: string }
export async function search(db: Db, tenantId: string, permissions: string[], p: SearchParams) {
  // the list of permission keys present in this business's index changes only when a new kind of record first appears: cached per business and invalidated by any write
  const keys = await keysCache.getAsync(`${tenantId}|${tenantVersion(tenantId)}`, async () => (await db.selectDistinct({ k: searchIndex.permissionKey }).from(searchIndex).where(eq(searchIndex.tenantId, tenantId))).map((r) => r.k));
  const allowed = keys.filter((k) => hasPermission(permissions, k));
  const q = normalize(p.q);
  const tokens = q.split(' ').filter(Boolean);
  const long = tokens.filter((t) => [...t].length >= 3); const short = tokens.filter((t) => [...t].length < 3);
  // tokens of 3+ characters use the FTS5 trigram index (substring match, fast); 1-2 character tokens keep the LIKE scan
  // one IN (…) over rowids (the FTS hits UNION the exact id) lets SQLite jump straight to those rows; an OR across the table forced a scan of the whole business
  const looksLikeId = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(p.q.trim()); // ids are UUIDs: only then is the exact-id lookup worth a second branch
  const shortLike = short.map((t) => like(searchIndex.keywords, `%${escapeLike(t)}%`).append(sql` ESCAPE '\\'`));
  const textMatch = long.length
    ? and(looksLikeId ? sql`${searchIndex}.rowid in (select rowid from search_fts where search_fts match ${ftsQuery(long)} union select rowid from search_index where tenant_id = ${tenantId} and entity_id = ${p.q.trim()})` : sql`${searchIndex}.rowid in (select rowid from search_fts where search_fts match ${ftsQuery(long)})`, ...shortLike)
    : looksLikeId ? eq(searchIndex.entityId, p.q.trim()) : and(...shortLike);
  const where = and(
    eq(searchIndex.tenantId, tenantId), // tenant isolation: always injected
    inArray(searchIndex.permissionKey, allowed.length ? [...allowed] : ['__none__']),
    p.entityType ? eq(searchIndex.entityType, p.entityType) : undefined,
    textMatch,
  );
  const total = (await getOne(db.select({ c: count() }).from(searchIndex).where(where)))!.c;
  const rows = await db.select({ entityType: searchIndex.entityType, entityId: searchIndex.entityId, title: searchIndex.title, subtitle: searchIndex.subtitle })
    .from(searchIndex).where(where).orderBy(asc(searchIndex.title)).limit(p.pageSize).offset((p.page - 1) * p.pageSize);
  return { rows, total };
}
