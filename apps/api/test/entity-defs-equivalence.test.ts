import { describe, expect, it } from 'vitest';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { gunzipSync, gzipSync } from 'node:zlib';
import { PRODUCTS } from '../src/products/registry';

/**
 * A-1: shared entity definitions (one builder in products/shared/ for a record type many products have) must leave every
 * product's definitions exactly as they were. This compares every entity of every product, field by field and in field
 * order (the order drives the forms; the order of a definition's other properties is not compared), with the definitions recorded before the change (equivalence/entity-defs.json.gz).
 * A hook is compared by its source text, so a hook that moves into a shared builder must stay the same function.
 * RECORD_ENTITY_DEFS=1 writes the file (only on the code BEFORE a change).
 */
const FILE = join(__dirname, 'equivalence', 'entity-defs.json.gz');
// property order inside a definition does not matter (sorted), but the order of `fields` does (it is the form's order): kept as a list
const norm = (v: unknown, k = ''): unknown => typeof v === 'function' ? `fn:${v.toString().replace(/\s+/g, ' ')}` : Array.isArray(v) ? v.map((x) => norm(x))
  : v && typeof v === 'object' ? (k === 'fields' ? Object.entries(v).map(([fk, x]) => [fk, norm(x)]) : Object.fromEntries(Object.keys(v).sort().map((x) => [x, norm((v as Record<string, unknown>)[x], x)]))) : v;
const now = () => Object.fromEntries(Object.entries(PRODUCTS).map(([slug, p]) => [slug, Object.fromEntries(p.entities.map((e) => [e.key, norm(e)]))]));

describe('entity definitions are unchanged by the shared builders (A-1)', () => {
  it('every product, every entity, every field, in order', () => {
    const cur = now();
    expect(existsSync(FILE) || process.env.RECORD_ENTITY_DEFS === '1', 'record the definitions first').toBe(true);
    if (process.env.RECORD_ENTITY_DEFS === '1') { writeFileSync(FILE, gzipSync(JSON.stringify(cur))); return; }
    const before = JSON.parse(gunzipSync(readFileSync(FILE)).toString('utf8')) as typeof cur;
    expect(Object.keys(cur)).toEqual(Object.keys(before));
    for (const slug of Object.keys(before)) {
      expect(Object.keys(cur[slug]), `${slug}: the same entities in the same order`).toEqual(Object.keys(before[slug]));
      for (const key of Object.keys(before[slug])) expect(JSON.stringify(cur[slug][key]), `${slug}.${key}`).toBe(JSON.stringify(before[slug][key]));
    }
  });
});
