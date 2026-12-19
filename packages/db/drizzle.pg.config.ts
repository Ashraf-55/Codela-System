import { defineConfig } from 'drizzle-kit';
// PostgreSQL (CODELA 2.0 stage 3): the schema is generated from schema.ts (scripts/gen-pg-schema.mjs); its migrations live apart from SQLite's.
export default defineConfig({ dialect: 'postgresql', schema: './src/schema.pg.ts', out: './migrations-pg' });
