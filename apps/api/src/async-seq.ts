/*
 * Array helpers for async callbacks that keep the old, one-after-the-other order (CODELA 2.0 stage 2). `items.map(async …)` would start
 * every callback at once and interleave their database reads and writes; these run each callback to completion before the next one,
 * exactly like the synchronous `map`/`filter`/… they replace, so the effects and their order are unchanged.
 */
export async function mapSeq<T, U>(items: readonly T[], fn: (item: T, index: number) => U | Promise<U>): Promise<U[]> {
  const out: U[] = []; for (let i = 0; i < items.length; i++) out.push(await fn(items[i], i)); return out;
}
export async function flatMapSeq<T, U>(items: readonly T[], fn: (item: T, index: number) => U | readonly U[] | Promise<U | readonly U[]>): Promise<U[]> {
  const out: U[] = []; for (let i = 0; i < items.length; i++) { const r = await fn(items[i], i); if (Array.isArray(r)) out.push(...r); else out.push(r as U); } return out;
}
export async function filterSeq<T>(items: readonly T[], fn: (item: T, index: number) => unknown): Promise<T[]> {
  const out: T[] = []; for (let i = 0; i < items.length; i++) if (await fn(items[i], i)) out.push(items[i]); return out;
}
export async function forEachSeq<T>(items: Iterable<T>, fn: (item: T, index: number) => unknown): Promise<void> {
  let i = 0; for (const x of items) await fn(x, i++);
}
export async function someSeq<T>(items: readonly T[], fn: (item: T, index: number) => unknown): Promise<boolean> {
  for (let i = 0; i < items.length; i++) if (await fn(items[i], i)) return true; return false;
}
export async function everySeq<T>(items: readonly T[], fn: (item: T, index: number) => unknown): Promise<boolean> {
  for (let i = 0; i < items.length; i++) if (!(await fn(items[i], i))) return false; return true;
}
export async function findSeq<T>(items: readonly T[], fn: (item: T, index: number) => unknown): Promise<T | undefined> {
  for (let i = 0; i < items.length; i++) if (await fn(items[i], i)) return items[i]; return undefined;
}
export async function reduceSeq<T, A>(items: readonly T[], fn: (acc: A, item: T, index: number) => A | Promise<A>, init: A): Promise<A> {
  let acc = init; for (let i = 0; i < items.length; i++) acc = await fn(acc, items[i], i); return acc;
}
