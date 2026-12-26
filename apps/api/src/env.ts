import { existsSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
/** Loads <repo>/.env (does not override variables already set in the environment). */
export function loadEnv() { const f = path.join(REPO_ROOT, '.env'); if (existsSync(f)) process.loadEnvFile(f); }
/** The PostgreSQL database, when there is one: then nothing may read or write the SQLite file as if it were the live data. */
export const postgresUrl = (): string | undefined => process.env.DATABASE_URL?.trim() || undefined;
export function sqliteOnly(command: string): void { if (postgresUrl()) { console.error(`${command} works on a SQLite file only and DATABASE_URL (PostgreSQL) is set: nothing was done.`); process.exit(2); } }

export function databaseFile(): string {
  const f = process.env.DATABASE_FILE ?? path.join(REPO_ROOT, 'data', 'codela.db');
  const abs = path.isAbsolute(f) ? f : path.resolve(REPO_ROOT, f); mkdirSync(path.dirname(abs), { recursive: true }); return abs;
}
