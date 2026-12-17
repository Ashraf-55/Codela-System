// Measures what the partial expression indexes on `records` cost per write, on two copies of DATABASE_FILE made in the current folder.
import Database from 'better-sqlite3'; import fs from 'node:fs';
const src = process.env.DATABASE_FILE;
(async () => {
  const s = new Database(src, { readonly: true });
  for (const k of ['all', 'nopf']) { await s.backup(`bench-${k}.db`); }
  s.close();
  for (const k of ['all', 'nopf']) {
    const d = new Database(`bench-${k}.db`); d.pragma('journal_mode = WAL'); d.pragma('synchronous = NORMAL');
    if (k === 'nopf') for (const { name } of d.prepare("select name from sqlite_master where type='index' and name like 'pf\\_%' escape '\\' and name != 'pf_records_created'").all()) d.exec(`drop index ${name}`);
    const n = d.prepare("select count(*) n from sqlite_master where type='index' and tbl_name='records'").get().n;
    const t = d.prepare("select tenant_id from records limit 1").get().tenant_id;
    const ins = d.prepare("insert into records (id, tenant_id, entity_type, data, created_at, updated_at) values (?, ?, 'patient', ?, ?, ?)");
    const N = 5000; const t0 = process.hrtime.bigint();
    for (let i = 0; i < N; i++) { const now = new Date().toISOString(); d.transaction(() => ins.run(crypto.randomUUID(), t, JSON.stringify({ name: 'Bench ' + i, phone: '010' + i, status: 'active', gender: 'f' }), now, now))(); }
    const ms = Number(process.hrtime.bigint() - t0) / 1e6; console.log(`${k}: indexes on records=${n}  ${N} single-row insert transactions: ${ms.toFixed(0)}ms  (${(ms / N * 1000).toFixed(0)}µs each)`); d.close();
  }
  for (const k of ['all', 'nopf']) for (const x of ['', '-wal', '-shm']) fs.rmSync(`bench-${k}.db${x}`, { force: true }); // the copies only
})();
