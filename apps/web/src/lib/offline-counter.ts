import { ApiError, api } from './api';

/** Offline parts counter: a copy of the parts catalog and a queue of sales made while the connection was down, kept on this device per company.
 * A queued sale keeps the idempotency key it was made with, so syncing it twice (or after a lost answer) can never record it twice. */
export interface CatalogPart { id: string; sku: string; name: string; oemNumber: string | null; price: number; wholesalePrice: number | null; stock: number; shelf?: string; codes: string[] }
export interface QueuedSale { key: string; at: string; total: number; body: Record<string, unknown>; error?: string }
const read = <T,>(k: string, d: T): T => { try { const v = localStorage.getItem(k); return v ? (JSON.parse(v) as T) : d; } catch { return d; } };
const write = (k: string, v: unknown) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* storage full or blocked: the page keeps working online */ } };
const ck = (slug: string) => `codela.catalog.${slug}`, qk = (slug: string) => `codela.offlineSales.${slug}`;

export const isNetworkError = (e: unknown) => !(e instanceof ApiError) || e.status === 0 || e.status === 502 || e.status === 503 || e.status === 504;
export const loadCatalog = (slug: string) => read<{ at: string; parts: CatalogPart[] } | null>(ck(slug), null);
export async function refreshCatalog(slug: string) { const r = await api<CatalogPart[]>('/tenant/auto/catalog'); const c = { at: new Date().toISOString(), parts: r.data }; write(ck(slug), c); return c; }
export function findOffline(slug: string, code: string): CatalogPart | undefined {
  const c = loadCatalog(slug); const x = code.trim(); if (!c || !x) return undefined;
  const exact = c.parts.find((p) => p.codes.includes(x)) ?? c.parts.find((p) => p.sku === x) ?? c.parts.find((p) => p.oemNumber === x); if (exact) return exact;
  const low = x.toLowerCase(), same = c.parts.filter((p) => [p.sku, p.oemNumber, ...p.codes].some((v) => String(v ?? '').toLowerCase() === low)); return same.length === 1 ? same[0] : undefined; // "of-100" is OF-100
}
/** Arabic is typed in several ways: أ إ آ ا, ى ي, ة ه, with or without marks. All of them find the same part. */
const plain = (v: unknown) => String(v ?? '').toLowerCase().normalize('NFKD').replace(/\p{M}|\u0640/gu, '').replace(/\u0649/g, '\u064a').replace(/\u0629/g, '\u0647').trim();
/** Parts whose name, SKU, OEM number or barcode holds every typed word; nothing typed = all of them. By name. */
export function searchParts(parts: CatalogPart[], text: string): CatalogPart[] {
  const words = plain(text).split(/\s+/).filter(Boolean);
  return parts.filter((p) => { const hay = [p.name, p.sku, p.oemNumber, ...p.codes].map(plain).join(' '); return words.every((w) => hay.includes(w)); }).sort((a, b) => String(a.name).localeCompare(String(b.name), 'ar'));
}
/** Is this text part of the part's name (and not of a code)? Only then may Enter add it without a second look: half a barcode must never pick a part. */
export const namedLike = (p: CatalogPart, text: string) => plain(text).split(/\s+/).every((w) => plain(p.name).includes(w));
/** What this device already sold offline comes off its copy of the stock, so the next offline sale sees what is really left. */
function takeFromCatalog(slug: string, lines: { partId: string; qty: number }[]) {
  const c = loadCatalog(slug); if (!c) return;
  for (const l of lines) { const p = c.parts.find((x) => x.id === l.partId); if (p) p.stock = Math.max(0, p.stock - l.qty); }
  write(ck(slug), c);
}
export const queued = (slug: string) => read<QueuedSale[]>(qk(slug), []);
export function enqueueSale(slug: string, s: QueuedSale) { write(qk(slug), [...queued(slug).filter((x) => x.key !== s.key), s]); takeFromCatalog(slug, s.body.lines as { partId: string; qty: number }[]); }
export function dropQueued(slug: string, key: string) { write(qk(slug), queued(slug).filter((x) => x.key !== key)); }

/** Sends every queued sale, oldest first. Recorded (or already recorded) sales leave the queue; one the server refuses stays, with its reason, for someone to look at. Stops at the first network failure. */
let running: Promise<{ sent: number; failed: number; offline: boolean }> | null = null;
/** One sync at a time: the "back online" event and a manual press share the same run instead of sending the queue twice. */
export function syncQueued(slug: string) { running ??= sendAll(slug).finally(() => { running = null; }); return running; }
async function sendAll(slug: string): Promise<{ sent: number; failed: number; offline: boolean }> {
  let sent = 0, failed = 0;
  for (const s of queued(slug)) {
    try { await api('/tenant/p/sale', { method: 'POST', body: { ...s.body, idempotencyKey: s.key, offlineAt: s.at } }); dropQueued(slug, s.key); sent++; }
    catch (e) {
      if (isNetworkError(e)) return { sent, failed, offline: true };
      const x = e as ApiError; if (x.status === 409 && x.code === 'CONFLICT') { dropQueued(slug, s.key); sent++; continue; } // the same key is already recorded: it went through before
      write(qk(slug), queued(slug).map((q) => (q.key === s.key ? { ...q, error: x.message } : q))); failed++;
    }
  }
  return { sent, failed, offline: false };
}
