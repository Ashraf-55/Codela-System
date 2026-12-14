/* eslint-disable @typescript-eslint/no-require-imports -- a worker thread file is plain CommonJS on purpose (no TypeScript loader inside the worker) */
// Runs read-only aggregate queries off the main thread (plan 4.4). Plain CommonJS so it needs no TypeScript loader.
const { parentPort, workerData } = require('node:worker_threads');
const Database = require('better-sqlite3');
const db = new Database(workerData.file, { readonly: true, fileMustExist: true });
db.pragma('busy_timeout = 5000'); db.pragma('mmap_size = 268435456'); db.pragma('cache_size = -32768');
parentPort.on('message', ({ id, sql, params, mode }) => {
  try { const st = db.prepare(sql); parentPort.postMessage({ id, rows: mode === 'get' ? [st.get(...params)] : st.all(...params) }); }
  catch (e) { parentPort.postMessage({ id, error: String(e && e.message || e) }); }
});
