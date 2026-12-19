// Generates src/schema.pg.ts from src/schema.ts: the SQLite schema stays the one place tables are defined; the PostgreSQL schema is a
// mechanical translation of it (CODELA 2.0 stage 3). Run `npm run gen:pg-schema -w @codela/db` after changing schema.ts; a test fails
// when the generated file is out of date.
//
//   sqliteTable                       -> pgTable
//   text(c, { mode: 'json' })         -> json(c)                       (kept as written: key order as on SQLite; keys indexed with ->>)
//   integer(c, { mode: 'boolean' })   -> boolean(c)
//   integer(c)                        -> bigint(c, { mode: 'number' })  (SQLite integers are 64-bit; values stay JS numbers)
//   text                              -> text                          (ids, ISO timestamps and dates stay text: same values, same ordering)
//   strftime('%Y-%m-%dT%H:%M:%fZ','now') -> the same ISO-8601 UTC text with milliseconds
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'src');
export function translate(src) {
  const nowIso = "(strftime('%Y-%m-%dT%H:%M:%fZ','now'))";
  const pgNowIso = `(to_char(now() at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'))`;
  let out = src
    .replace("import { sqliteTable, text, integer, index, uniqueIndex, primaryKey } from 'drizzle-orm/sqlite-core';",
      "import { pgTable, text, bigint, boolean, json, index, uniqueIndex, primaryKey } from 'drizzle-orm/pg-core';")
    .replace(/\bsqliteTable\(/g, 'pgTable(')
    .replace(/\btext\(('[a-z0-9_]+'), \{ mode: 'json' \}\)/g, 'json($1)')
    .replace(/\binteger\(('[a-z0-9_]+'), \{ mode: 'boolean' \}\)/g, 'boolean($1)')
    .replace(/\binteger\(('[a-z0-9_]+')\)/g, "bigint($1, { mode: 'number' })")
    .split(nowIso).join(pgNowIso);
  const left = out.match(/sqlite|\binteger\(|mode: 'json'|strftime/g);
  if (left) throw new Error(`schema.pg.ts: untranslated SQLite construct(s): ${[...new Set(left)].join(', ')}`);
  out = `// GENERATED from schema.ts by packages/db/scripts/gen-pg-schema.mjs. Do not edit: change schema.ts and run npm run gen:pg-schema -w @codela/db.\n${out}`;
  return out;
}
export const PG_SCHEMA_FILE = path.join(dir, 'schema.pg.ts');
export const TABLES_FILE = path.join(dir, 'tables.ts');
export function generate() { return translate(readFileSync(path.join(dir, 'schema.ts'), 'utf8')); }
/** tables.ts: what `@codela/db` exports. Each table is the SQLite one, or the PostgreSQL one when DATABASE_URL is postgres (same names,
 *  same SQLite-typed API); the types are schema.ts's. */
export function generateTables() {
  const src = readFileSync(path.join(dir, 'schema.ts'), 'utf8');
  const values = [...src.matchAll(/^export const (\w+) = /gm)].map((m) => m[1]);
  const tables = [...src.matchAll(/^export const (\w+) = sqliteTable\(/gm)].map((m) => m[1]);
  const other = values.filter((v) => !tables.includes(v));
  if (other.length) throw new Error(`tables.ts: schema.ts exports values that are not tables: ${other.join(', ')}`);
  const types = [...src.matchAll(/^export (?:interface|type) (\w+)/gm)].map((m) => m[1]);
  return `// GENERATED from schema.ts by packages/db/scripts/gen-pg-schema.mjs. Do not edit: change schema.ts and run npm run gen:pg-schema -w @codela/db.
import * as lite from './schema';
import * as pgs from './schema.pg';
import { DIALECT } from './query';

const S = (DIALECT === 'pg' ? pgs : lite) as unknown as typeof lite;
export type { ${types.join(', ')} } from './schema';
${tables.map((t) => `export const ${t} = S.${t};`).join('\n')}
`;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  writeFileSync(PG_SCHEMA_FILE, generate()); writeFileSync(TABLES_FILE, generateTables());
  console.log(`wrote ${path.relative(process.cwd(), PG_SCHEMA_FILE)} and ${path.relative(process.cwd(), TABLES_FILE)}`);
}
