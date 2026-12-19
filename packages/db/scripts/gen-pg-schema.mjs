// Generates src/schema.pg.ts from src/schema.ts: the SQLite schema stays the one place tables are defined; the PostgreSQL schema is a
// mechanical translation of it (CODELA 2.0 stage 3). Run `npm run gen:pg-schema -w @codela/db` after changing schema.ts; a test fails
// when the generated file is out of date.
//
//   sqliteTable                       -> pgTable
//   text(c, { mode: 'json' })         -> jsonb(c)                      (the record JSON: indexable keys, ->> reads)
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
      "import { pgTable, text, bigint, boolean, jsonb, index, uniqueIndex, primaryKey } from 'drizzle-orm/pg-core';")
    .replace(/\bsqliteTable\(/g, 'pgTable(')
    .replace(/\btext\(('[a-z0-9_]+'), \{ mode: 'json' \}\)/g, 'jsonb($1)')
    .replace(/\binteger\(('[a-z0-9_]+'), \{ mode: 'boolean' \}\)/g, 'boolean($1)')
    .replace(/\binteger\(('[a-z0-9_]+')\)/g, "bigint($1, { mode: 'number' })")
    .split(nowIso).join(pgNowIso);
  const left = out.match(/sqlite|\binteger\(|mode: 'json'|strftime/g);
  if (left) throw new Error(`schema.pg.ts: untranslated SQLite construct(s): ${[...new Set(left)].join(', ')}`);
  out = `// GENERATED from schema.ts by packages/db/scripts/gen-pg-schema.mjs. Do not edit: change schema.ts and run npm run gen:pg-schema -w @codela/db.\n${out}`;
  return out;
}
export const PG_SCHEMA_FILE = path.join(dir, 'schema.pg.ts');
export function generate() { return translate(readFileSync(path.join(dir, 'schema.ts'), 'utf8')); }

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  writeFileSync(PG_SCHEMA_FILE, generate());
  console.log(`wrote ${path.relative(process.cwd(), PG_SCHEMA_FILE)}`);
}
