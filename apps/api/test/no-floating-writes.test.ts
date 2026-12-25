import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

// `return void write()` drops the promise: the write runs after the transaction it belongs to (found on PostgreSQL, H-5).
const DIR = path.join(__dirname, '../src/products');
const files = (d: string): string[] => readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(path.join(d, e.name)) : [path.join(d, e.name)]));

describe('product hooks await their writes', () => {
  it('no `return void` on a hook write', () => {
    expect(files(DIR).filter((f) => /return void (ctx\.|event\(|fillTrip\()/.test(readFileSync(f, 'utf8')))).toEqual([]);
  });
});
