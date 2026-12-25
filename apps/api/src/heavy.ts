import { pgOf, rawAll, rawGet } from '@codela/db';
import { Worker } from 'node:worker_threads';
import { fileURLToPath } from 'node:url';
import type { SQL } from 'drizzle-orm';
import { SQLiteSyncDialect } from 'drizzle-orm/sqlite-core';
import type { Db } from '@codela/db';

// Heavy read-only queries (dashboard sums, reports) run in a worker thread with its own read-only SQLite connection, so one big
// aggregate never freezes every other request (better-sqlite3 is synchronous). In-memory databases (tests) and any worker failure
// fall back to running the same SQL on the main thread, so behaviour is identical — only the thread differs.
const dialect = new SQLiteSyncDialect();
interface Job { resolve: (rows: unknown[]) => void; reject: (e: Error) => void }
class Pool {
  private workers: { w: Worker; busy: number }[] = []; private jobs = new Map<number, Job & { w: number }>(); private seq = 0; dead = false;
  constructor(private file: string, size: number) {
    const path = fileURLToPath(new URL('./heavy-worker.cjs', import.meta.url));
    for (let i = 0; i < size; i++) {
      const w = new Worker(path, { workerData: { file } }); w.unref(); const slot = { w, busy: 0 }; this.workers.push(slot);
      w.on('message', (m: { id: number; rows?: unknown[]; error?: string }) => { const j = this.jobs.get(m.id); if (!j) return; this.jobs.delete(m.id); slot.busy--; if (m.error) j.reject(new Error(m.error)); else j.resolve(m.rows ?? []); });
      w.on('error', () => this.fail()); w.on('exit', () => this.fail());
    }
  }
  private fail() { this.dead = true; for (const [id, j] of this.jobs) { this.jobs.delete(id); j.reject(new Error('worker stopped')); } }
  run(sql: string, params: unknown[], mode: 'all' | 'get'): Promise<unknown[]> {
    if (this.dead) return Promise.reject(new Error('worker stopped'));
    const slot = this.workers.reduce((a, b) => (b.busy < a.busy ? b : a)); const id = ++this.seq; slot.busy++;
    return new Promise((resolve, reject) => { this.jobs.set(id, { resolve, reject, w: 0 }); slot.w.postMessage({ id, sql, params, mode }); });
  }
}
const pools = new Map<string, Pool>();
const poolFor = (db: Db): Pool | null => {
  const file = db.$client.name; if (!file || file === ':memory:' || process.env.HEAVY_WORKERS === '0') return null;
  let p = pools.get(file); if (p?.dead) { pools.delete(file); p = undefined; }
  if (!p) { try { p = new Pool(file, Number(process.env.HEAVY_WORKERS ?? 2)); pools.set(file, p); } catch { return null; } }
  return p;
};

/** Run a read-only drizzle SQL object off the main thread when possible. mode 'get' returns the single row, 'all' every row. */
export async function heavyQuery<T>(db: Db, q: SQL, mode: 'get' | 'all'): Promise<T> {
  if (pgOf(db)) return (mode === 'get' ? await rawGet(db, q) : await rawAll(db, q)) as T; // PostgreSQL has no file for a worker to open
  const { sql, params } = dialect.sqlToQuery(q); const pool = poolFor(db);
  if (pool) { try { const rows = await pool.run(sql, params as unknown[], mode); return (mode === 'get' ? rows[0] : rows) as T; } catch { /* fall back below */ } }
  const st = db.$client.prepare(sql); return (mode === 'get' ? st.get(...(params as unknown[])) : st.all(...(params as unknown[]))) as T;
}
