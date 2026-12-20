import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
// @ts-expect-error plain ESM script without types
import { generate, generateTables, PG_SCHEMA_FILE, TABLES_FILE } from '../scripts/gen-pg-schema.mjs';

// schema.ts is the one place tables are defined; schema.pg.ts is generated from it (CODELA 2.0 stage 3).
describe('PostgreSQL schema', () => {
  it('is generated from schema.ts and up to date (run: npm run gen:pg-schema -w @codela/db, then drizzle-kit generate --config drizzle.pg.config.ts)', () => {
    expect(readFileSync(PG_SCHEMA_FILE, 'utf8')).toBe(generate());
    expect(readFileSync(TABLES_FILE, 'utf8')).toBe(generateTables());
  });
  it('@codela/db hands out the tables of the database in use (schema.ts on SQLite, the very same objects; schema.pg.ts on PostgreSQL)', async () => {
    const { DIALECT } = await import('../src/query');
    const want = DIALECT === 'pg' ? await import('../src/schema.pg') : await import('../src/schema'); const db = await import('../src/index');
    expect(db.records).toBe(want.records); expect(db.tenants).toBe(want.tenants);
  });
});
