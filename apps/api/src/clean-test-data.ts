import path from 'node:path';
import { eq } from 'drizzle-orm';
import { auditLogs, createDb, records, withTransaction } from '@codela/db';
import { backupDatabase } from './backup';
import { databaseFile, loadEnv, REPO_ROOT, sqliteOnly } from './env';
import { removeFromIndex } from './search';

// Removes leftover test values from live accounts (plan 3.9 / 4.5), e.g. "hvgfgvbjn" in a property-type list.
//   npm run clean:test-data                          dry run: lists matches only, changes nothing
//   npm run clean:test-data -- --apply               takes a backup in backups/, then deletes the matches
//   npm run clean:test-data -- --names a,b --apply   explicit values (default: hvgfgvbjn)
//   npm run clean:test-data -- --suspected           also list keyboard-mash looking names (review only, never deleted)
// A record that another record points to is never deleted: it is reported so you can decide.
loadEnv(); sqliteOnly('clean:test-data');
const arg = (n: string) => process.argv.includes(n);
const names = (process.argv.find((a, i) => process.argv[i - 1] === '--names') ?? 'hvgfgvbjn').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
const apply = arg('--apply');
const looksLikeMash = (s: string) => /^[a-z]{6,}$/i.test(s) && !/[aeiouy]/i.test(s);

async function main() {
  const file = databaseFile(); const db = createDb(file);
  const all = await db.select().from(records);
  const title = (r: typeof all[number]) => String((r.data as Record<string, unknown>).name ?? (r.data as Record<string, unknown>).title ?? '').trim();
  const hits = all.filter((r) => names.includes(title(r).toLowerCase()));
  const suspected = arg('--suspected') ? all.filter((r) => !hits.includes(r) && looksLikeMash(title(r))) : [];
  const blocked = (id: string) => all.some((o) => o.id !== id && JSON.stringify(o.data).includes(id));
  const del = hits.filter((r) => !blocked(r.id)); const kept = hits.filter((r) => blocked(r.id));
  console.log(`[clean] ${hits.length} match(es) for: ${names.join(', ')}`);
  for (const r of del) console.log(`  delete  ${r.entityType} "${title(r)}" tenant=${r.tenantId} id=${r.id}`);
  for (const r of kept) console.log(`  KEEP (still referenced)  ${r.entityType} "${title(r)}" id=${r.id}`);
  for (const r of suspected) console.log(`  review  ${r.entityType} "${title(r)}" id=${r.id}`);
  if (!apply) { console.log('[clean] dry run: nothing changed. Add --apply to delete (a backup is taken first).'); return; }
  if (!del.length) { console.log('[clean] nothing to delete.'); return; }
  const stamp = new Date().toISOString().slice(0, 10);
  const backup = await backupDatabase(file, path.join(REPO_ROOT, 'backups', `phase-0A-${stamp}`));
  console.log(`[clean] backup: ${backup}`);
  await withTransaction(db, async (tx) => {
    for (const r of del) {
      await tx.delete(records).where(eq(records.id, r.id)); await removeFromIndex(tx as unknown as typeof db, r.tenantId, r.entityType, r.id);
      await tx.insert(auditLogs).values({ tenantId: r.tenantId, action: 'record.cleanup', entity: r.entityType, entityId: r.id, meta: { reason: 'test data removed', name: title(r), backup: path.basename(backup) } });
    }
  });
  console.log(`[clean] deleted ${del.length}. Restore by copying the backup file over ${file} (stop the API first).`);
}
main().catch((e) => { console.error('[clean] failed:', (e as Error).message); process.exit(1); });
