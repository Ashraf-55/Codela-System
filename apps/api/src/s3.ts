import { AwsClient } from 'aws4fetch';
import { createHash } from 'node:crypto';
import { createReadStream, statSync } from 'node:fs';
import { Readable } from 'node:stream';

/**
 * The one S3-compatible object-storage client (AWS S3, Cloudflare R2, Backblaze B2, MinIO), used by the off-server backups (plan M-2)
 * and by the S3 upload storage driver. Path-style URLs, SigV4 signing (aws4fetch), payload integrity through Content-MD5,
 * which the storage service checks before it accepts the object. Credentials come only from the environment and are never logged.
 */
export interface S3Config { endpoint: string; bucket: string; region: string; accessKeyId: string; secretAccessKey: string; prefix: string }

/** Reads <PREFIX>_S3_ENDPOINT / _BUCKET / _REGION / _ACCESS_KEY_ID / _SECRET_ACCESS_KEY (and optional _PREFIX). null when any required one is missing. */
export function s3ConfigFromEnv(name: 'BACKUP' | 'UPLOAD', env: NodeJS.ProcessEnv = process.env): S3Config | null {
  const v = (k: string) => (env[`${name}_S3_${k}`] ?? '').trim();
  const c = { endpoint: v('ENDPOINT').replace(/\/+$/, ''), bucket: v('BUCKET'), region: v('REGION') || 'auto', accessKeyId: v('ACCESS_KEY_ID'), secretAccessKey: v('SECRET_ACCESS_KEY'), prefix: v('PREFIX') };
  if (!c.endpoint || !c.bucket || !c.accessKeyId || !c.secretAccessKey) return null;
  if (!/^https?:\/\//.test(c.endpoint)) throw new Error(`${name}_S3_ENDPOINT must start with https:// (or http:// for a local test server)`);
  return c;
}

export class S3Error extends Error { constructor(public status: number, message: string) { super(message); } }

const clients = new WeakMap<S3Config, AwsClient>();
const client = (c: S3Config) => { let a = clients.get(c); if (!a) { a = new AwsClient({ accessKeyId: c.accessKeyId, secretAccessKey: c.secretAccessKey, region: c.region, service: 's3', retries: 2 }); clients.set(c, a); } return a; }; // a few quick retries on 5xx, never minutes
const SAFE_OBJECT_KEY = /^[A-Za-z0-9._\-/]+$/;
export function objectUrl(c: S3Config, key: string): string {
  const full = `${c.prefix}${key}`;
  if (!SAFE_OBJECT_KEY.test(full) || full.split('/').some((p) => p === '..' || p === '.')) throw new Error('Invalid object key');
  return `${c.endpoint}/${encodeURIComponent(c.bucket)}/${full}`;
}
const fail = async (r: Response, what: string) => { const body = (await r.text().catch(() => '')).slice(0, 300).replace(/\s+/g, ' '); return new S3Error(r.status, `${what} failed: HTTP ${r.status} ${/<Code>([^<]+)<\/Code>/.exec(body)?.[1] ?? ''}`.trim()); };

async function md5OfFile(file: string): Promise<string> { const h = createHash('md5'); for await (const chunk of createReadStream(file)) h.update(chunk as Buffer); return h.digest('base64'); }

/** PUT an object from a Buffer or a file on disk (streamed). The service rejects it unless the bytes match Content-MD5; the returned ETag is checked too. */
export async function putObject(c: S3Config, key: string, body: Buffer | { file: string }, o: { contentType?: string; meta?: Record<string, string> } = {}): Promise<{ etag: string }> {
  const isBuf = Buffer.isBuffer(body);
  const md5 = isBuf ? createHash('md5').update(body).digest('base64') : await md5OfFile(body.file);
  const size = isBuf ? body.length : statSync(body.file).size;
  const headers: Record<string, string> = { 'content-type': o.contentType ?? 'application/octet-stream', 'content-md5': md5, 'content-length': String(size) };
  for (const [k, v] of Object.entries(o.meta ?? {})) headers[`x-amz-meta-${k}`] = v;
  const payload = isBuf ? body : (Readable.toWeb(createReadStream(body.file)) as ReadableStream<Uint8Array>);
  const r = await client(c).fetch(objectUrl(c, key), { method: 'PUT', headers, body: payload as BodyInit, ...(isBuf ? {} : { duplex: 'half' }) } as RequestInit);
  if (!r.ok) throw await fail(r, `upload of ${key}`);
  const etag = (r.headers.get('etag') ?? '').replace(/"/g, '');
  const hex = Buffer.from(md5, 'base64').toString('hex');
  if (etag && /^[a-f0-9]{32}$/.test(etag) && etag !== hex) throw new S3Error(502, `upload of ${key}: stored object does not match (ETag ${etag})`);
  return { etag };
}

/** GET an object (optionally one byte range). Throws S3Error 404 when it does not exist. */
export async function getObject(c: S3Config, key: string, range?: string): Promise<Response> {
  const r = await client(c).fetch(objectUrl(c, key), { method: 'GET', headers: range ? { range } : {} });
  if (!r.ok && r.status !== 206) throw await fail(r, `download of ${key}`);
  return r;
}

/** DELETE an object. Used only by the upload storage driver when a user deletes a file; backups never delete anything remotely. */
export async function deleteObject(c: S3Config, key: string): Promise<void> {
  const r = await client(c).fetch(objectUrl(c, key), { method: 'DELETE' });
  if (!r.ok && r.status !== 404) throw await fail(r, `delete of ${key}`);
}
