import { describe, expect, it } from 'vitest';
import { DIALECT } from '../src/query'; // SQLite-specific (PostgreSQL: query.pg.test.ts / migrations-pg)
import { existsSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { createDb, migrationStatus, MIGRATIONS_FOLDER, PreMigrationBackupError, readJournal } from '../src';
import { counts, openSnapshot, snapshotFiles } from './snapshot-helpers';

/* Plan M-3: safe migrations.
   1. Upgrade from demo snapshots of older schema versions (packages/db/test/snapshots, made by make-snapshot.sh, demo data only):
      every later migration applies, no table loses rows, integrity_check is ok and foreign_key_check is empty.
   2. A database that gets a new migration is copied first; when that copy cannot be made nothing is applied.
   3. A NEW migration (after the baseline below) may not DROP, DELETE or UPDATE without WHERE unless it carries an approval comment. */
describe.skipIf(DIALECT === 'pg')('upgrade from older schema versions (M-3)', () => {
  it('there is at least one snapshot older than the newest migration', () => {
    expect(snapshotFiles().length).toBeGreaterThanOrEqual(2);
    const oldest = openSnapshot(snapshotFiles()[0]); const d = new Database(oldest, { readonly: true });
    try { expect(migrationStatus(d).pending.length).toBeGreaterThan(0); } finally { d.close(); }
  });

  for (const snap of snapshotFiles()) {
    it(`${snap}: every later migration applies, no table loses rows, integrity and foreign keys hold`, () => {
      const dir = mkdtempSync(path.join(tmpdir(), 'codela-up-')); const file = openSnapshot(snap, dir); const backups = path.join(dir, 'backups');
      const raw = new Database(file, { readonly: true }); const before = migrationStatus(raw); raw.close();
      expect(before.applied).toBeGreaterThan(0);
      const was = counts(file); expect(was.tenants).toBeGreaterThanOrEqual(10); // the ten demo businesses
      const db = createDb(file, { backupDir: backups });
      expect(migrationStatus(db.$client).pending).toEqual([]);
      expect(db.$client.pragma('integrity_check', { simple: true })).toBe('ok');
      expect(db.$client.pragma('foreign_key_check')).toEqual([]);
      db.$client.close();
      const now = counts(file);
      for (const [t, n] of Object.entries(was)) expect(now[t] ?? -1, `rows in ${t}`).toBeGreaterThanOrEqual(n);
      // the copy made before the new migrations holds exactly the old data
      const copies = existsSync(backups) ? readdirSync(backups) : [];
      if (before.pending.length) { expect(copies).toHaveLength(1); expect(copies[0]).toMatch(/^codela-premigrate-\d{8}-\d{6}-at-\d{4}(-\d+)?\.db$/); expect(counts(path.join(backups, copies[0]))).toEqual(was); }
      else expect(copies).toEqual([]);
    });
  }
});

describe.skipIf(DIALECT === 'pg')('pre-migration backup (M-3)', () => {
  it('a new database and an up-to-date one are not copied', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'codela-pm-')); const file = path.join(dir, 'new.db'); const backups = path.join(dir, 'b');
    createDb(file, { backupDir: backups }).$client.close(); createDb(file, { backupDir: backups }).$client.close();
    expect(existsSync(backups)).toBe(false);
  });

  it('when the copy cannot be made, no migration is applied and createDb throws a clear error', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'codela-pm-')); const file = openSnapshot(snapshotFiles()[0], dir);
    const blocker = path.join(dir, 'not-a-dir'); writeFileSync(blocker, 'x'); // a backup folder that cannot be created
    const raw = new Database(file, { readonly: true }); const before = migrationStatus(raw); raw.close();
    expect(() => createDb(file, { backupDir: path.join(blocker, 'backups') })).toThrow(PreMigrationBackupError);
    expect(() => createDb(file, { backupDir: path.join(blocker, 'backups') })).toThrow(/pre-migration backup failed: .*pending migration\(s\).*were NOT applied/);
    const after = new Database(file, { readonly: true }); try { expect(migrationStatus(after)).toEqual(before); } finally { after.close(); }
  });

  it('keeps only the newest BACKUP_KEEP pre-migration copies', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'codela-pm-')); const backups = path.join(dir, 'b');
    for (let i = 0; i < 3; i++) createDb(openSnapshot(snapshotFiles()[0], mkdtempSync(path.join(dir, 's'))), { backupDir: backups, backupKeep: 2 }).$client.close();
    expect(readdirSync(backups).filter((f) => f.startsWith('codela-premigrate-'))).toHaveLength(2);
  });
});

/* ---------- 3. dangerous SQL in new migrations ---------- */
/** The last migration that existed when this check was added; older ones were reviewed by hand and are never edited. */
const BASELINE_IDX = 32;
const APPROVAL = /--\s*migration-approved:\s*\S/i;
/** Top-level statements that can lose data: DROP anything, DELETE, or UPDATE whose outermost level has no WHERE. Trigger bodies, strings and comments are ignored. */
function riskyStatements(sqlText: string): string[] {
  const out: string[] = [];
  for (const chunk of sqlText.split('--> statement-breakpoint')) {
    if (APPROVAL.test(chunk)) continue;
    let s = chunk.replace(/'(?:[^']|'')*'/g, "''").replace(/--[^\n]*/g, ' ').replace(/\/\*[\s\S]*?\*\//g, ' ');
    s = s.replace(/\bcreate\s+(temp\s+|temporary\s+)?trigger\b[\s\S]*?\bbegin\b[\s\S]*?\bend\b/gi, ' ');
    for (const stmt of s.split(';').map((x) => x.trim()).filter(Boolean)) {
      let flat = stmt; for (let prev = ''; prev !== flat;) { prev = flat; flat = flat.replace(/\([^()]*\)/g, ' '); } // drop sub-queries / expressions
      if (/^\s*drop\b/i.test(flat) || /\balter\s+table\b[\s\S]*\bdrop\b/i.test(flat)) out.push(stmt);
      else if (/^\s*delete\b/i.test(flat)) out.push(stmt);
      else if (/^\s*update\b/i.test(flat) && !/\bwhere\b/i.test(flat)) out.push(stmt);
    }
  }
  return out;
}

describe.skipIf(DIALECT === 'pg')('dangerous SQL in new migrations (M-3)', () => {
  it('the check catches what it must and lets safe SQL through', () => {
    expect(riskyStatements('DROP TABLE `x`;')).toHaveLength(1);
    expect(riskyStatements('ALTER TABLE `x` DROP COLUMN `y`;')).toHaveLength(1);
    expect(riskyStatements('DELETE FROM x WHERE id = 1;')).toHaveLength(1);
    expect(riskyStatements('UPDATE `records` SET `a` = 1;')).toHaveLength(1);
    expect(riskyStatements("UPDATE r SET a = (SELECT b FROM s WHERE s.id = r.id);")).toHaveLength(1); // the WHERE is only in the sub-query
    expect(riskyStatements("UPDATE r SET a = 1 WHERE b = 'drop';")).toEqual([]);
    expect(riskyStatements('CREATE TABLE `drops` (`deleted_at` integer);--> statement-breakpoint\nCREATE INDEX i ON drops (deleted_at);')).toEqual([]);
    expect(riskyStatements('CREATE TRIGGER t AFTER INSERT ON a BEGIN DELETE FROM b WHERE b.k = new.k; END;')).toEqual([]);
    expect(riskyStatements('-- migration-approved: owner approved on 2026-12-20, table was never used\nDROP TABLE `x`;')).toEqual([]);
  });

  it(`no migration after ${String(BASELINE_IDX).padStart(4, '0')} drops, deletes or updates everything without an approval comment`, () => {
    const bad: string[] = [];
    for (const e of readJournal().filter((x) => x.idx > BASELINE_IDX)) {
      const sqlText = readFileSync(path.join(MIGRATIONS_FOLDER, `${e.tag}.sql`), 'utf8');
      for (const s of riskyStatements(sqlText)) bad.push(`${e.tag}: ${s.slice(0, 120)}`);
    }
    expect(bad, `add "-- migration-approved: <who, when, why>" above the statement only after the owner approved it:\n${bad.join('\n')}`).toEqual([]);
  });
});
