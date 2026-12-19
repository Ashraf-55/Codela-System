import { mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { tmpdir } from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';

/** Demo-data snapshots of older schema versions (made by snapshots/make-snapshot.sh), shared by the DB and API upgrade tests. */
export const SNAPSHOTS = path.join(__dirname, 'snapshots');
export const snapshotFiles = () => readdirSync(SNAPSHOTS).filter((f) => f.endsWith('.db.gz')).sort();
export function openSnapshot(name: string, dir = mkdtempSync(path.join(tmpdir(), 'codela-up-'))): string {
  const file = path.join(dir, name.replace(/\.gz$/, '')); writeFileSync(file, gunzipSync(readFileSync(path.join(SNAPSHOTS, name)))); return file;
}
export const tables = (d: Database.Database) => (d.prepare("select name from sqlite_master where type = 'table' and name not like 'sqlite_%' and name not like '%_fts%' and name <> '__drizzle_migrations' order by name").all() as { name: string }[]).map((x) => x.name);
export function counts(file: string): Record<string, number> {
  const d = new Database(file, { readonly: true });
  try { return Object.fromEntries(tables(d).map((t) => [t, (d.prepare(`select count(*) as c from "${t}"`).get() as { c: number }).c])); } finally { d.close(); }
}

