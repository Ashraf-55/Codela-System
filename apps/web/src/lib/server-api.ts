import { cache } from 'react';
import { headers } from 'next/headers';
export const API_URL = process.env.API_URL ?? 'http://127.0.0.1:4000';
export const ROOT_DOMAIN = process.env.ROOT_DOMAIN ?? 'localhost';

type ApiResult<T> = { ok: boolean; status: number; data: T | null; meta?: any };
/** Server-side API call (GET only). `tenantHost` selects the tenant for public site endpoints. The same path for the same host is fetched once per server render (React cache), so the root layout and a site page share one request. */
export function serverApi<T = any>(path: string, tenantHost?: string): Promise<ApiResult<T>> { return get(path, tenantHost) as Promise<ApiResult<T>>; }
const get = cache(async (path: string, tenantHost?: string): Promise<ApiResult<any>> => {
  try {
    const h: Record<string, string> = {}; if (tenantHost) h['x-forwarded-host'] = tenantHost;
    const res = await fetch(`${API_URL}/api/v1${path}`, { headers: h, cache: 'no-store' });
    const json = await res.json().catch(() => ({}));
    return { ok: res.ok, status: res.status, data: res.ok ? json.data : null, meta: json.meta };
  } catch { return { ok: false, status: 503, data: null }; }
});
export const requestHost = async () => (await headers()).get('host') ?? '';
/** The host a business site is served on: its own domain (`_host`, rewritten by proxy.ts) or <slug>.<ROOT_DOMAIN>. */
export const siteHost = async (slug: string) => (slug === '_host' ? await requestHost() : `${slug}.${ROOT_DOMAIN}`);
