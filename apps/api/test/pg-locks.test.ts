import { describe, expect, it } from 'vitest';
import { createDb, inWriterScope, seedPlatform, withTransaction } from '@codela/db';

// PostgreSQL only: who waits for whom. SQLite has one writer anyway.
describe.skipIf(!process.env.TEST_PG_URL)('writer locks on PostgreSQL', () => {
  const order = async (first: string | null, second: string | null) => {
    const db = createDb(':memory:'); seedPlatform(db);
    await withTransaction(db, async () => undefined); // schema ready
    const log: string[] = []; let release!: () => void; const held = new Promise<void>((r) => { release = r; });
    const run = (scope: string | null, body: () => Promise<void>) => { const tx = () => withTransaction(db, body); return scope ? inWriterScope(scope, tx) : tx(); };
    let entered!: () => void; const inside = new Promise<void>((r) => { entered = r; });
    const a = run(first, async () => { entered(); await held; log.push('first'); });
    await inside;
    const b = run(second, async () => { log.push('second'); });
    await new Promise((r) => setTimeout(r, 300)); release(); await Promise.all([a, b]);
    return log;
  };
  it('two businesses do not wait for each other', async () => { expect(await order('a', 'b')).toEqual(['second', 'first']); });
  it('one business takes turns', async () => { expect(await order('a', 'a')).toEqual(['first', 'second']); });
  it('an unscoped writer excludes a business and is excluded by it', async () => {
    expect(await order(null, 'a')).toEqual(['first', 'second']); expect(await order('a', null)).toEqual(['first', 'second']);
  });
});
