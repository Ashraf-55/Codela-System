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

  it('a product never imports another product\'s code; shared rules live in shared modules', () => {
    // Shared modules that still carry a product's name (F9). P1-8 moves them to products/shared/ and this list goes away.
    const SHARED = new Set(['automotive-books', 'loyalty', 'estate-math', 'eta']);
    const OWNER: Record<string, string> = { estate: 'realestate' };
    const dir = join(ROOT, 'apps/api/src/products/defs'); const bad: string[] = [];
    const product = (file: string) => { const p = file.replace(/\.ts$/, '').split('-')[0]; return OWNER[p] ?? p; };
    for (const f of readdirSync(dir).filter((n) => n.endsWith('.ts'))) {
      const name = f.replace(/\.ts$/, ''); if (SHARED.has(name)) continue;
      for (const m of readFileSync(join(dir, f), 'utf8').matchAll(/from '\.\/([\w-]+)'/g)) if (!SHARED.has(m[1]) && product(m[1]) !== product(f)) bad.push(`${f} -> ${m[1]}`);
    }
    expect(bad, `cross-product imports:\n${bad.join('\n')}`).toEqual([]);
  });

  it('the web app never imports the API\'s code (they talk over HTTP only)', () => {
    const bad = files(join(ROOT, 'apps/web/src')).filter((f) => /from ['"](@codela\/api|[./]+\/api\/src)/.test(readFileSync(f, 'utf8'))).map(rel);
    expect(bad).toEqual([]);
  });
});
