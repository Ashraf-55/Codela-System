import { sql, type SQL, type SQLWrapper } from 'drizzle-orm';
import { DIALECT } from './query';

/*
 * The one place SQL reads keys of a JSON column (records.data and the few other JSON columns). CODELA 2.0 stage 3.
 * SQLite: json_extract(col, '$.key'), exactly the SQL the API has always run. PostgreSQL: the columns are `json` (stored as written,
 * so answers keep SQLite's key order); keys are read with ->> (text: equality, ranges, LIKE; what the H-3 btree indexes cover) and,
 * where the value's type matters, through codela_val / codela_num (migrations-pg/0001), which give a key the value json_extract gives
 * it (booleans 1 / 0, JSON null = NULL).
 *
 *   val(key)            the value (select it, group by it, count distinct)
 *   text(key)           as text: dates, codes, statuses (LIKE, string ranges, string literals)
 *   num(key)            in arithmetic: sum, avg, a - b, > 0
 *   eq(key, v) / oneOf  equality with a JS value (true matches 1, as on SQLite)
 *   cmp(key, op, v)     a range bound: numbers compare as numbers, everything else as text
 *   sort(key) + order() an ORDER BY with SQLite's NULL placement (first when ascending, last when descending)
 *   lineRef(...)        "a line of this record's lines field points at id" (SQLite json_each)
 *
 * Keys are written into the SQL as literals (an expression index only matches a constant path), so they must be plain identifiers.
 * The column is a drizzle column or a raw reference such as 'data' / 'm.data' (an alias inside a hand-written query).
 */
type Col = SQLWrapper | string;
const KEY = /^[A-Za-z_$][A-Za-z0-9_$]*$/;
const key = (k: string) => { if (!KEY.test(k)) throw new Error(`bad JSON key ${k}`); return k; };
const ref = (c: Col) => (typeof c === 'string' ? sql.raw(c) : sql`${c}`);
const pg = () => DIALECT === 'pg';
/** How SQLite binds a JS value next to json_extract: booleans as 1 / 0. */
export const sqliteValue = (v: unknown) => (typeof v === 'boolean' ? (v ? 1 : 0) : v);
const jsonParam = (v: unknown) => sql`${JSON.stringify(sqliteValue(v) ?? null)}::jsonb`;
/** The texts ->> gives for a stored value that json_extract finds equal to v: true / 1 and false / 0 are equal on SQLite. */
const texts = (v: unknown): unknown[] => (v === true || v === 1 ? ['1', 'true'] : v === false || v === 0 ? ['0', 'false'] : [typeof v === 'number' ? String(v) : v]);

const extract = (k: string, c: Col) => sql`json_extract(${ref(c)}, ${sql.raw(`'$.${key(k)}'`)})`;
const arrow = (k: string, c: Col) => sql`(${ref(c)} -> ${sql.raw(`'${key(k)}'`)})`;

export const json = {
  val: (k: string, c: Col = 'data'): SQL => (pg() ? sql`codela_val${arrow(k, c)}` : extract(k, c)),
  text: (k: string, c: Col = 'data'): SQL => (pg() ? sql`(${ref(c)} ->> ${sql.raw(`'${key(k)}'`)})` : extract(k, c)),
  num: (k: string, c: Col = 'data'): SQL => (pg() ? sql`codela_num${arrow(k, c)}` : extract(k, c)),
  eq: (k: string, v: unknown, c: Col = 'data'): SQL => {
    if (!pg()) return sql`${extract(k, c)} = ${sqliteValue(v)}`;
    const t = texts(v); return t.length === 1 ? sql`${json.text(k, c)} = ${t[0]}` : sql`${json.text(k, c)} in (${sql.join(t.map((x) => sql`${x}`), sql`, `)})`;
  },
  oneOf: (k: string, vs: unknown[], c: Col = 'data'): SQL => {
    if (!vs.length) return sql`0 = 1`;
    return pg() ? sql`${json.text(k, c)} in (${sql.join(vs.flatMap(texts).map((x) => sql`${x}`), sql`, `)})` : sql`${extract(k, c)} in (${sql.join(vs.map((x) => sql`${sqliteValue(x)}`), sql`, `)})`;
  },
  cmp: (k: string, op: '<' | '<=' | '>' | '>=', v: unknown, c: Col = 'data'): SQL => {
    if (!pg()) return sql`${extract(k, c)} ${sql.raw(op)} ${sqliteValue(v)}`;
    return typeof v === 'number' || typeof v === 'boolean' ? sql`${json.num(k, c)} ${sql.raw(op)} ${sqliteValue(v)}` : sql`${json.text(k, c)} ${sql.raw(op)} ${v}`;
  },
  sort: (k: string, c: Col = 'data'): SQL => json.val(k, c),
  /** A sort value in a keyset cursor, bound so it compares with sort(). */
  sortValue: (v: unknown): SQL => (pg() ? jsonParam(v) : sql`${v}`),
  lineRef: (lines: string, refKey: string, id: string, c: Col = 'data'): SQL => (pg()
    ? sql`exists (select 1 from json_array_elements(case when json_typeof(${arrow(lines, c)}) = 'array' then ${arrow(lines, c)} else '[]'::json end) e where (e ->> ${sql.raw(`'${key(refKey)}'`)}) = ${id})`
    : sql`exists (select 1 from json_each(json_extract(${ref(c)}, ${'$.' + lines})) where json_extract(value, ${'$.' + refKey}) = ${id})`),
};

/** ORDER BY expr asc|desc, NULLs where SQLite puts them (first when ascending, last when descending). */
export function order(expr: SQL, dir: 'asc' | 'desc'): SQL {
  return dir === 'asc' ? (pg() ? sql`${expr} asc nulls first` : sql`${expr} asc`) : (pg() ? sql`${expr} desc nulls last` : sql`${expr} desc`);
}
/** LIKE with SQLite's ASCII case-insensitivity (ILIKE on PostgreSQL); the pattern escapes with a backslash. */
export function likeCi(expr: SQLWrapper, pattern: string): SQL {
  return pg() ? sql`${expr} ilike ${pattern} escape '\\'` : sql`${expr} like ${pattern} escape '\\'`;
}
/** The larger of two numbers (SQLite's two-argument max(), PostgreSQL's greatest()). */
export function greater(a: SQL, b: SQL): SQL {
  return pg() ? sql`greatest(${a}, ${b})` : sql`max(${a}, ${b})`;
}
/*
 * Search over search_index.keywords, 3+ character words (shorter ones use LIKE). SQLite: the FTS5 trigram index search_fts, a substring
 * match; PostgreSQL: the same substring match with ILIKE, served by the pg_trgm index (migrations-pg/0001).
 */
/** FTS5 MATCH text: every word double-quoted, so user input can never inject FTS syntax. */
export const ftsQuery = (tokens: string[]) => tokens.map((t) => `keywords : "${t.replace(/"/g, '""')}"`).join(' AND ');
const pgWords = (alias: string, tokens: string[]) => sql`(${sql.join(tokens.map((t) => sql`${sql.raw(`${alias}.keywords`)} ilike ${`%${t.replace(/[\\%_]/g, (ch) => `\\${ch}`)}%`} escape '\\'`), sql` and `)})`;
/** The entity ids of one entity whose keywords contain every word. */
export function searchHits(tenantId: string, entityType: string, tokens: string[]): SQL {
  if (pg()) return sql`select s.entity_id from search_index s where ${pgWords('s', tokens)} and s.tenant_id = ${tenantId} and s.entity_type = ${entityType}`;
  return sql`select s.entity_id from search_fts f join search_index s on s.rowid = f.rowid where search_fts match ${ftsQuery(tokens)} and s.tenant_id = ${tenantId} and s.entity_type = ${entityType}`;
}
/** A search_index row (of the outer query) whose keywords contain every word, or (an id typed into the box) whose entity is that id. */
export function keywordsMatch(tokens: string[], orEntityId?: { tenantId: string; id: string }): SQL {
  if (pg()) return orEntityId ? sql`(${pgWords('search_index', tokens)} or (search_index.tenant_id = ${orEntityId.tenantId} and search_index.entity_id = ${orEntityId.id}))` : pgWords('search_index', tokens);
  return orEntityId
    ? sql`"search_index".rowid in (select rowid from search_fts where search_fts match ${ftsQuery(tokens)} union select rowid from search_index where tenant_id = ${orEntityId.tenantId} and entity_id = ${orEntityId.id})`
    : sql`"search_index".rowid in (select rowid from search_fts where search_fts match ${ftsQuery(tokens)})`;
}
/** Leaves an indexed column out of SQLite's index choice (unary +), so a short list of hits is read by primary key; PostgreSQL plans this itself. */
export const noIndex = (expr: SQL): SQL => (pg() ? expr : sql`+${expr}`);
/** A JSON column read by a hand-written query: SQLite hands back its text, PostgreSQL the parsed value. */
export const jsonColumn = <T = Record<string, unknown>>(v: unknown): T => (typeof v === 'string' ? JSON.parse(v) : v) as T;
