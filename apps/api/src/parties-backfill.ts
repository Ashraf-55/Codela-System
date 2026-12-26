import path from 'node:path';
import { createDb } from '@codela/db';
import { backupDatabase } from './backup';
import { backfillParties, rollbackBackfill } from './parties';
import { databaseFile, loadEnv, REPO_ROOT, sqliteOnly } from './env';

// Builds one contact per person from the records you already have (plan 4.2). Records are only read: nothing is changed or deleted.
//   npm run parties:backfill                      dry run: counts only, nothing is written
//   npm run parties:backfill -- --apply           backup into backups/, then create contacts + links (the old-record -> contact mapping)
//   npm run parties:backfill -- --rollback <id>   undo one run (the id is printed by --apply); records are not touched either way
loadEnv(); sqliteOnly('parties:backfill');
const argv = process.argv.slice(2); const apply = argv.includes('--apply'); const rbIdx = argv.indexOf('--rollback');
async function main() {
  const file = databaseFile(); const db = createDb(file);
  if (rbIdx >= 0) { const id = argv[rbIdx + 1]; if (!id) throw new Error('--rollback needs the run id'); console.log('[parties] rolled back', await rollbackBackfill(db, id)); return; }
  const batch = `backfill-${new Date().toISOString().replace(/[:.]/g, '-')}`;
  if (apply) { const b = await backupDatabase(file, path.join(REPO_ROOT, 'backups', `phase-0B-${batch.slice(9, 19)}`)); console.log(`[parties] backup: ${b}`); }
  const stats = await backfillParties(db, batch, { apply });
  console.log(`[parties] ${apply ? 'applied' : 'dry run (nothing written)'}:`, stats);
  if (apply) console.log(`[parties] run id: ${batch}   undo with: npm run parties:backfill -- --rollback ${batch}`);
  else console.log('[parties] add --apply to write (a backup is taken first)');
}
main().catch((e) => { console.error('[parties] failed:', (e as Error).message); process.exit(1); });
