import { createHash, createHmac } from 'node:crypto';
import { createServer, type IncomingMessage } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { S3Config } from '../src/s3';

/**
 * In-process S3-compatible server for tests (path-style, one bucket). It checks what a real service checks and what our code relies on:
 * the AWS SigV4 signature (computed independently here from the canonical request), Content-MD5 of every PUT, and Range on GET.
 * `ops` records every call, so a test can prove e.g. that backups never DELETE. `failNext` makes the next call(s) fail with a status.
 */
export async function startFakeS3(o: { bucket?: string; accessKeyId?: string; secretAccessKey?: string; region?: string } = {}) {
  const bucket = o.bucket ?? 'test-bucket'; const accessKeyId = o.accessKeyId ?? 'AKIDTEST'; const secretAccessKey = o.secretAccessKey ?? 'test-secret-key'; const region = o.region ?? 'auto';
  const objects = new Map<string, { body: Buffer; meta: Record<string, string>; contentType: string }>();
  const ops: { method: string; key: string; status: number }[] = []; let failNext: number | null = null; let failTimes = 0;

  const body = (req: IncomingMessage) => new Promise<Buffer>((ok, bad) => { const c: Buffer[] = []; req.on('data', (d: Buffer) => c.push(d)); req.on('end', () => ok(Buffer.concat(c))); req.on('error', bad); });
  const hmac = (k: Buffer | string, s: string) => createHmac('sha256', k).update(s).digest();
  function signatureOk(req: IncomingMessage, url: URL): boolean {
    const auth = String(req.headers.authorization ?? ''); const m = /^AWS4-HMAC-SHA256 Credential=([^/]+)\/(\d{8})\/([^/]+)\/s3\/aws4_request, ?SignedHeaders=([^,]+), ?Signature=([a-f0-9]{64})$/.exec(auth);
    if (!m || m[1] !== accessKeyId || m[3] !== region) return false;
    const signed = m[4].split(';'); if (!signed.includes('host') || !signed.includes('x-amz-date')) return false;
    const amzDate = String(req.headers['x-amz-date'] ?? ''); const payload = String(req.headers['x-amz-content-sha256'] ?? '');
    const canonicalQuery = [...url.searchParams].map(([k, v]) => [encodeURIComponent(k), encodeURIComponent(v)]).sort().map(([k, v]) => `${k}=${v}`).join('&');
    const canonical = [req.method, url.pathname, canonicalQuery, ...signed.map((h) => `${h}:${String(req.headers[h] ?? '').trim().replace(/\s+/g, ' ')}`), '', signed.join(';'), payload].join('\n');
    const scope = `${m[2]}/${region}/s3/aws4_request`;
    const toSign = ['AWS4-HMAC-SHA256', amzDate, scope, createHash('sha256').update(canonical).digest('hex')].join('\n');
    const key = hmac(hmac(hmac(hmac(`AWS4${secretAccessKey}`, m[2]), region), 's3'), 'aws4_request');
    return hmac(key, toSign).toString('hex') === m[5];
  }
  const xmlError = (code: string) => `<?xml version="1.0" encoding="UTF-8"?><Error><Code>${code}</Code></Error>`;

  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://x'); const [, b, ...rest] = url.pathname.split('/'); const key = decodeURIComponent(rest.join('/'));
    const done = (status: number, text = '', headers: Record<string, string> = {}) => { ops.push({ method: req.method ?? '', key, status }); res.writeHead(status, headers); res.end(text); };
    const data = await body(req);
    if (failNext) { const s = failNext; if (--failTimes <= 0) failNext = null; return done(s, xmlError('InternalError')); }
    if (!signatureOk(req, url)) return done(403, xmlError('SignatureDoesNotMatch'));
    if (b !== bucket) return done(404, xmlError('NoSuchBucket'));
    if (req.method === 'PUT') {
      const md5 = createHash('md5').update(data).digest('base64');
      if (req.headers['content-md5'] !== md5) return done(400, xmlError('BadDigest'));
      const meta = Object.fromEntries(Object.entries(req.headers).filter(([k]) => k.startsWith('x-amz-meta-')).map(([k, v]) => [k.slice(11), String(v)]));
      objects.set(key, { body: data, meta, contentType: String(req.headers['content-type'] ?? 'application/octet-stream') });
      return done(200, '', { etag: `"${createHash('md5').update(data).digest('hex')}"` });
    }
    const obj = objects.get(key);
    if (req.method === 'DELETE') { objects.delete(key); return done(204); }
    if (req.method === 'GET' || req.method === 'HEAD') {
      if (!obj) return done(404, xmlError('NoSuchKey'));
      const r = /^bytes=(\d+)-(\d+)$/.exec(String(req.headers.range ?? ''));
      if (r) { const s = Number(r[1]); const e = Math.min(Number(r[2]), obj.body.length - 1); return done(206, req.method === 'HEAD' ? '' : obj.body.subarray(s, e + 1) as unknown as string, { 'content-range': `bytes ${s}-${e}/${obj.body.length}`, 'content-length': String(e - s + 1) }); }
      return done(200, req.method === 'HEAD' ? '' : obj.body as unknown as string, { 'content-type': obj.contentType, 'content-length': String(obj.body.length) });
    }
    done(405, xmlError('MethodNotAllowed'));
  });
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
  const endpoint = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const config = (prefix = ''): S3Config => ({ endpoint, bucket, region, accessKeyId, secretAccessKey, prefix });
  return { endpoint, bucket, objects, ops, config, failNext: (status: number, times = 1) => { failNext = status; failTimes = times; }, close: () => new Promise<void>((ok) => server.close(() => ok())) };
}
export type FakeS3 = Awaited<ReturnType<typeof startFakeS3>>;
