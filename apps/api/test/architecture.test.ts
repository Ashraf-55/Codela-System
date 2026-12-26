import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

/* Architecture rules (P0-9). They fail on a new violation; the menu's duplicate links and names are checked in the browser (e2e/tests/navigation.spec.ts). */
const ROOT = join(__dirname, '..', '..', '..');
const files = (dir: string): string[] => readdirSync(dir).flatMap((n) => { const p = join(dir, n); return statSync(p).isDirectory() ? (n === 'node_modules' ? [] : files(p)) : /\.(ts|tsx)$/.test(n) ? [p] : []; });
const rel = (p: string) => relative(ROOT, p).split('\\').join('/');

describe('architecture', () => {
  it('the records table\'s JSON is read only in products/store.ts (and the indexes for those reads in perf.ts)', () => {
    const allowed = new Set(['apps/api/src/products/store.ts', 'apps/api/src/perf.ts']);
    const bad: string[] = [];
    for (const f of files(join(ROOT, 'apps/api/src'))) {
      if (allowed.has(rel(f))) continue;
      readFileSync(f, 'utf8').split('\n').forEach((line, i) => {
        // the first argument of json_extract: a records column is `data` (raw or ${records.data}); other tables' JSON columns (payload, meta) belong to their own module
        for (const m of line.matchAll(/json_extract\(\s*([^,]+),/g)) if (/(^|[.{\s])data\}?\s*$/.test(m[1])) bad.push(`${rel(f)}:${i + 1}`);
      });
    }
    expect(bad, `json_extract over records outside store.ts:\n${bad.join('\n')}`).toEqual([]);
  });

  it('database access is async: no synchronous driver calls outside the data-layer files (CODELA 2.0 stage 2)', () => {
    // Every query is awaited (a drizzle query builder is awaitable) or goes through @codela/db's getOne / runQuery / raw* / withTransaction, so the
    // PostgreSQL driver only replaces those helpers. These files talk to SQLite itself on purpose (helpers, startup seed, worker-thread reads,
    // index upkeep, backups, the local demo bulk loader and the load test) and are what the PostgreSQL move translates:
    const DATA_LAYER = new Set(['packages/db/src/query.ts', 'packages/db/src/seed.ts', 'packages/db/src/client.ts', 'packages/db/src/migration-backup.ts', 'apps/api/src/heavy.ts', 'apps/api/src/database.ts' /* opens the live database */, 'apps/api/src/perf.ts',
      'apps/api/src/backup.ts', 'apps/api/src/seed-demo.ts', 'apps/api/src/bench/loadtest.ts',
      'packages/db/src/pg-migrate.ts', 'packages/db/src/pg-db.ts', 'packages/db/src/pg-export.ts']); // reads the SQLite file being copied (H-5)
    const CLIENT = new Set([...DATA_LAYER, 'apps/api/src/server.ts']); // server.ts: the periodic `pragma optimize`
    const bad: string[] = [];
    for (const f of [...files(join(ROOT, 'apps/api/src')), ...files(join(ROOT, 'packages/db/src'))]) {
      const r = rel(f);
      readFileSync(f, 'utf8').split('\n').forEach((line, i) => {
        const code = line.replace(/\/\/.*$/, '').replace(/^\s*\*.*$/, '');
        if (!DATA_LAYER.has(r) && (/\.(get|all|run)\(\)/.test(code) || /\.transaction\(/.test(code) || /\b(db|tx|d|t|x|trx)\.(get|all|run|values)\(sql/.test(code))) bad.push(`${r}:${i + 1}`);
        if (!CLIENT.has(r) && /\$client\b/.test(code)) bad.push(`${r}:${i + 1} ($client)`);
      });
    }
    expect(bad, `synchronous database calls outside the data layer (use await / getOne / runQuery / rawGet / withTransaction from @codela/db):\n${bad.join('\n')}`).toEqual([]);
  });

  it('a product never imports another product\'s code; shared rules live in shared modules', () => {
    // Rules used by more than one product live in products/shared/ (imported as '../shared/x'), never in a product's file.
    const OWNER: Record<string, string> = { estate: 'realestate' };
    const dir = join(ROOT, 'apps/api/src/products/defs'); const bad: string[] = [];
    const product = (file: string) => { const p = file.replace(/\.ts$/, '').split('-')[0]; return OWNER[p] ?? p; };
    for (const f of readdirSync(dir).filter((n) => n.endsWith('.ts'))) {
      for (const m of readFileSync(join(dir, f), 'utf8').matchAll(/from '\.\/([\w-]+)'/g)) if (product(m[1]) !== product(f)) bad.push(`${f} -> ${m[1]}`);
    }
    expect(bad, `cross-product imports:\n${bad.join('\n')}`).toEqual([]);
  });

  it('the web app never imports the API\'s code (they talk over HTTP only)', () => {
    const bad = files(join(ROOT, 'apps/web/src')).filter((f) => /from ['"](@codela\/api|[./]+\/api\/src)/.test(readFileSync(f, 'utf8'))).map(rel);
    expect(bad).toEqual([]);
  });

  it('the API has no import cycles (audit M-1: infrastructure such as the outbox must not import product code that imports it back)', () => {
    // every relative import, type-only ones included, as madge counts them; a cycle is a strongly connected group of more than one file
    const src = join(ROOT, 'apps/api/src'); const all = files(src).filter((f) => f.endsWith('.ts'));
    const resolve = (from: string, spec: string) => { const b = join(from, '..', spec); return [`${b}.ts`, join(b, 'index.ts')].find((c) => all.includes(c)); };
    const edges = new Map(all.map((f) => [f, [...readFileSync(f, 'utf8').matchAll(/from '(\.{1,2}\/[^']+)'/g)].map((m) => resolve(f, m[1])).filter((x): x is string => !!x)]));
    // Tarjan's strongly connected components
    let i = 0; const idx = new Map<string, number>(); const low = new Map<string, number>(); const stack: string[] = []; const on = new Set<string>(); const groups: string[][] = [];
    const visit = (v: string) => {
      idx.set(v, i); low.set(v, i); i++; stack.push(v); on.add(v);
      for (const w of edges.get(v) ?? []) { if (!idx.has(w)) { visit(w); low.set(v, Math.min(low.get(v)!, low.get(w)!)); } else if (on.has(w)) low.set(v, Math.min(low.get(v)!, idx.get(w)!)); }
      if (low.get(v) === idx.get(v)) { const g: string[] = []; let w: string; do { w = stack.pop()!; on.delete(w); g.push(rel(w)); } while (w !== v); if (g.length > 1) groups.push(g.sort()); }
    };
    for (const f of all) if (!idx.has(f)) visit(f);
    expect(groups, `import cycles:\n${groups.map((g) => g.join(' <-> ')).join('\n')}`).toEqual([]);
  });

  it('every query exported by products/store.ts has a caller (audit L-7: a query left behind after its feature moved on)', () => {
    // countRecords: found by this check, outside the audit's approved scope; kept until its owner decides
    const PENDING = new Set(['countRecords']);
    const store = join(ROOT, 'apps/api/src/products/store.ts'); const others = [...files(join(ROOT, 'apps/api/src')), ...files(join(ROOT, 'apps/api/test'))].filter((f) => f !== store).map((f) => readFileSync(f, 'utf8')).join('\n');
    const unused = [...readFileSync(store, 'utf8').matchAll(/^export (?:async )?(?:function|const) (\w+)/gm)].map((m) => m[1]).filter((n) => !PENDING.has(n) && !new RegExp(`\\b${n}\\b`).test(others));
    expect(unused, `store.ts exports nothing calls:\n${unused.join('\n')}`).toEqual([]);
  });
});

