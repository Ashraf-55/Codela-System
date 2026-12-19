/** Tiny in-memory TTL cache for public pages (plan 4.4): a busy public site then costs one database query per TTL, not one per visitor. */
/** Bumped on every record write of a business, so public pages built from its records are never older than the last change made through this server. */
const versions = new Map<string, number>();
export const bumpTenant = (tenantId: string) => { versions.set(tenantId, (versions.get(tenantId) ?? 0) + 1); };
export const tenantVersion = (tenantId: string) => versions.get(tenantId) ?? 0;

export class TtlCache<T> {
  private m = new Map<string, { at: number; v: T }>();
  constructor(private ttlMs: number, private max = 500) {}
  get(key: string, make: () => T): T {
    const now = Date.now(); const hit = this.m.get(key);
    if (hit && now - hit.at < this.ttlMs) return hit.v;
    const v = make();
    if (this.m.size >= this.max) this.m.delete(this.m.keys().next().value as string); // oldest first
    this.m.set(key, { at: now, v }); return v;
  }
  /** Same, for a value read from the (async) database: the answer is stored once it has been read. */
  async getAsync(key: string, make: () => Promise<T>): Promise<T> {
    const now = Date.now(); const hit = this.m.get(key);
    if (hit && now - hit.at < this.ttlMs) return hit.v;
    const v = await make();
    if (this.m.size >= this.max) this.m.delete(this.m.keys().next().value as string); // oldest first
    this.m.set(key, { at: now, v }); return v;
  }
  clear() { this.m.clear(); }
}
