import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

// The list API answers 400 to pageSize > 100 (routes.ts listParams), and pages that swallow errors then show empty boards.
// Every literal pageSize in the web app must stay within that limit; larger lists page through listAll() in lib/api.ts.
const WEB = join(__dirname, '../../web/src');
const files = (dir: string): string[] => readdirSync(dir).flatMap((n) => { const p = join(dir, n); return statSync(p).isDirectory() ? files(p) : /\.tsx?$/.test(n) ? [p] : []; });

describe('web list requests', () => {
  it('never ask the API for more than 100 rows at once', () => {
    const bad: string[] = [];
    for (const f of files(WEB)) for (const m of readFileSync(f, 'utf8').matchAll(/pageSize=(\d+)/g)) if (Number(m[1]) > 100) bad.push(`${f.slice(WEB.length + 1)}: pageSize=${m[1]}`);
    expect(bad).toEqual([]);
  });
});
