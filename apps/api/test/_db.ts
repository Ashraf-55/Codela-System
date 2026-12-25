/** Raw statements for test fixtures, on SQLite or PostgreSQL (the same `?` text). */
import { sql, type SQL } from 'drizzle-orm';
import { rawAll, rawGet, rawRun, type Db } from '@codela/db';

const build = (text: string, params: unknown[]): SQL => {
  const parts = text.split('?');
  return sql.join(parts.flatMap((p, i) => (i < parts.length - 1 ? [sql.raw(p), sql`${params[i]}`] : [sql.raw(p)])), sql.raw(''));
};
export const testAll = async <T = any>(db: Db, text: string, ...p: unknown[]) => await rawAll<T>(db, build(text, p));
export const testGet = async <T = any>(db: Db, text: string, ...p: unknown[]) => await rawGet<T>(db, build(text, p));
export const testRun = async (db: Db, text: string, ...p: unknown[]) => await rawRun(db, build(text, p));
