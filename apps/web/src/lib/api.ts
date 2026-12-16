export class ApiError extends Error {
  fieldMessages?: Record<string, { ar: string; en: string }>; fieldCodes?: Record<string, string>; messageAr?: string;
  constructor(public status: number, public code: string, message: string, public fields?: Record<string, string[]>) { super(message); }
}
/** The language the visitor chose (cookie `locale`, default Arabic) — used to show server messages in that language (plan 4.1). */
const currentLocale = (): 'ar' | 'en' => (typeof document !== 'undefined' && /(?:^|; )locale=en(?:;|$)/.test(document.cookie) ? 'en' : 'ar');
interface ErrBody { error?: { code?: string; message?: string; messageAr?: string; fields?: Record<string, string[]>; fieldMessages?: Record<string, { ar: string; en: string }>; fieldCodes?: Record<string, string> } }
export function toApiError(status: number, json: ErrBody | undefined, fallback: string): ApiError {
  const e = json?.error; const loc = currentLocale();
  const fields = e?.fieldMessages ? Object.fromEntries(Object.entries(e.fieldMessages).map(([k, m]) => [k, [m[loc]]])) : e?.fields;
  const err = new ApiError(status, e?.code ?? 'ERROR', loc === 'ar' && e?.messageAr ? e.messageAr : e?.message ?? fallback, fields);
  err.fieldMessages = e?.fieldMessages; err.fieldCodes = e?.fieldCodes; err.messageAr = e?.messageAr; return err;
}
export type Scope = 'tenant' | 'platform' | 'portal';
const cookie = (name: string) => (typeof document === 'undefined' ? '' : document.cookie.split('; ').find((c) => c.startsWith(name + '='))?.split('=')[1] ?? '');

export type RefTitles = Record<string, Record<string, string>>;
export interface Res<T> { data: T; meta?: { total: number; page: number; pageSize: number; refTitles?: RefTitles; labels?: Record<string, [string, string]> } }
/** The app shell listens here: names the server sends for references this user cannot list themselves (so they are never shown as raw ids). */
let refTitlesListener: ((t: RefTitles) => void) | null = null;
export const onRefTitles = (fn: ((t: RefTitles) => void) | null) => { refTitlesListener = fn; };
/** Browser API client. All calls go through the same-origin proxy (/api/v1/*), which forwards cookies and the tenant host. */
export async function api<T = any>(path: string, opts: { method?: string; body?: unknown; scope?: Scope; site?: string } = {}): Promise<Res<T>> {
  const method = opts.method ?? 'GET';
  const headers: Record<string, string> = {};
  if (opts.body !== undefined) headers['content-type'] = 'application/json';
  if (method !== 'GET') { const t = cookie(opts.scope === 'platform' ? 'pcsrf' : opts.scope === 'portal' ? 'cust_csrf' : 'csrf'); if (t) headers['x-csrf-token'] = t; }
  if (opts.site) headers['x-codela-site'] = opts.site;
  const res = await fetch(`/api/v1${path}`, { method, headers, body: opts.body === undefined ? undefined : JSON.stringify(opts.body), credentials: 'same-origin', cache: 'no-store' });
  let broken = false; const json = await res.json().catch(() => { broken = true; return {}; });
  if (!res.ok) {
    const err = toApiError(res.status, json, res.statusText);
    // P1-4: the session ended after inactivity: back to the sign-in page, which says why
    if (err.code === 'SESSION_IDLE' && typeof window !== 'undefined' && opts.scope !== 'portal') window.location.assign(opts.scope === 'platform' ? '/admin/login?idle=1' : '/login?idle=1');
    throw err;
  }
  // A JSON success whose body could not be read (e.g. Firefox aborts it when the page navigates away) is an error, never empty data
  if (broken && /json/i.test(res.headers.get('content-type') ?? '')) throw new ApiError(res.status, 'BAD_RESPONSE', 'The server response could not be read');
  const titles = (json as Res<T>).meta?.refTitles; if (titles && refTitlesListener && Object.keys(titles).length) refTitlesListener(titles);
  return json as Res<T>;
}

/** Uploads a file (raw body, type detected server-side from the bytes). Returns the stored file record incl. its url. */
/** Every row of a tenant list, 100 per request (the API maximum), stopping at the total or after maxPages. `query` is the rest of the query string, e.g. 'date_from=2026-12-01'. */
export async function listAll<T = any>(entity: string, query = '', maxPages = 10): Promise<T[]> {
  const out: T[] = [];
  for (let p = 1; p <= maxPages; p++) { const r = await api<T[]>(`/tenant/p/${entity}?page=${p}&pageSize=100${query ? `&${query}` : ''}`); out.push(...r.data); if (!r.data.length || out.length >= (r.meta?.total ?? 0)) break; }
  return out;
}

export async function uploadFile(purpose: string, file: File): Promise<{ id: string; url: string; name: string; mime: string; size: number }> {
  const t = cookie('csrf'); const headers: Record<string, string> = { 'content-type': 'application/octet-stream', 'x-file-name': encodeURIComponent(file.name) };
  if (t) headers['x-csrf-token'] = t;
  const res = await fetch(`/api/v1/tenant/files?purpose=${encodeURIComponent(purpose)}`, { method: 'POST', headers, body: file, credentials: 'same-origin', cache: 'no-store' });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw toApiError(res.status, json, res.statusText);
  return json.data;
}

/** Uploads a lesson's hosted video (streamed, with progress) or its downloadable material, tied to that lesson. Returns the stored file; the caller then saves `fileId` on the lesson. */
export function uploadLessonMedia(kind: 'video' | 'material', lessonId: string, file: File, onProgress?: (pct: number) => void): Promise<{ id: string; name: string; mime: string; size: number }> {
  return new Promise((resolve, reject) => {
    const t = cookie('csrf'); const xhr = new XMLHttpRequest();
    xhr.open('POST', kind === 'video' ? `/api/v1/tenant/files/video?entityId=${encodeURIComponent(lessonId)}` : `/api/v1/tenant/files?purpose=education&entityType=lesson&entityId=${encodeURIComponent(lessonId)}`);
    xhr.setRequestHeader('content-type', 'application/octet-stream'); xhr.setRequestHeader('x-file-name', encodeURIComponent(file.name)); if (t) xhr.setRequestHeader('x-csrf-token', t);
    xhr.upload.onprogress = (e) => { if (e.lengthComputable) onProgress?.(Math.round((e.loaded / e.total) * 100)); };
    xhr.onerror = () => reject(new ApiError(0, 'NETWORK', 'Network error while uploading'));
    xhr.onload = () => { let j: any = {}; try { j = JSON.parse(xhr.responseText); } catch { /* not JSON */ } if (xhr.status >= 200 && xhr.status < 300) resolve(j.data); else reject(toApiError(xhr.status, j, xhr.statusText)); };
    xhr.send(file);
  });
}
