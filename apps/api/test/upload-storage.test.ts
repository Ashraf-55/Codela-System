import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { mkdtempSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createDb, files, seedPlatform } from '@codela/db';
import { createApp } from '../src/app';
import { localStorage, s3Storage, storageFromEnv } from '../src/uploads';
import { s3ConfigFromEnv } from '../src/s3';
import { tenantClient } from './_helpers';
import { startFakeS3, type FakeS3 } from './fake-s3';

/* Uploaded files on S3-compatible storage (UPLOAD_STORAGE=s3), behind the same routes: the same validation and access checks as on local disk,
   nothing written to the local upload folder, and the bytes come back exactly. Runs against an in-process S3 server that verifies signatures. */
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(64, 7)]);
const PDF = Buffer.from('%PDF-1.7\n%s3 test\n');
const MP4 = Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from('ftypisom'), Buffer.alloc(8), Buffer.from('0123456789abcdefghijklmnopqrstuvwxyz'.repeat(40))]);
const up = (t: { agent: request.Agent; csrf: string }, purpose: string, body: Buffer, name: string, qs = '') =>
  t.agent.post(`/api/v1/tenant/files?purpose=${purpose}${qs}`).set('x-csrf-token', t.csrf).set('x-file-name', encodeURIComponent(name)).set('content-type', 'application/octet-stream').send(body);
const bytes = (q: request.Test) => q.buffer(true).parse((res, cb) => { const c: Buffer[] = []; res.on('data', (d: Buffer) => c.push(d)); res.on('end', () => cb(null, Buffer.concat(c))); });

let s3: FakeS3;
beforeAll(async () => { s3 = await startFakeS3(); });
afterAll(async () => { await s3.close(); });
function build() {
  const dir = mkdtempSync(path.join(tmpdir(), 'codela-s3up-')); const db = createDb(':memory:'); seedPlatform(db);
  return { db, dir, app: createApp({ db, secureCookies: false, authRateLimitMax: 1000, rootDomain: 'codela.test', portalEmailVerification: false, uploadDir: dir, uploadStorage: s3Storage(s3.config('uploads/')) }) };
}

describe('upload storage on S3 (same routes, same checks)', () => {
  it('stores, serves and deletes files in the bucket under <tenant>/<key>; nothing on local disk', async () => {
    const { app, dir } = build(); const t = await tenantClient(app, 's3a', 'medical');
    const doc = await up(t, 'document', PDF, 'report.pdf'); expect(doc.status).toBe(201);
    const row = doc.body.data as { id: string; url: string };
    const keys = [...s3.objects.keys()].filter((k) => k.startsWith(`uploads/${t.tenantId}/`)); expect(keys).toHaveLength(1);
    expect(s3.objects.get(keys[0])!.body.equals(PDF)).toBe(true);
    expect(readdirSync(dir)).toEqual([]);
    const got = await bytes(t.agent.get(row.url)); expect(got.status).toBe(200); expect((got.body as Buffer).equals(PDF)).toBe(true);
    expect(got.headers['x-content-type-options']).toBe('nosniff'); expect(got.headers['content-security-policy']).toContain('sandbox'); expect(got.headers['content-disposition']).toMatch(/^attachment/);
    expect((await request(app).get(row.url)).status).toBe(401);                                             // still needs a session
    const other = await tenantClient(app, 's3b', 'medical'); expect((await other.agent.get(row.url)).status).toBe(404); // another tenant: indistinguishable from missing
    const logo = await up(t, 'logo', PNG, 'logo.png'); const pub = await bytes(request(app).get(logo.body.data.url));
    expect(pub.status).toBe(200); expect((pub.body as Buffer).equals(PNG)).toBe(true); expect(pub.headers['cache-control']).toContain('public');
    expect((await t.agent.delete(row.url).set('x-csrf-token', t.csrf)).status).toBe(200);
    expect(s3.objects.has(keys[0])).toBe(false);
  });

  it('rejected uploads never reach the bucket (validation runs first)', async () => {
    const { app } = build(); const t = await tenantClient(app, 's3c', 'medical'); const before = s3.objects.size;
    expect((await up(t, 'logo', Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'), 'x.png')).status).toBe(415);
    expect((await up(t, 'avatar', Buffer.concat([PNG, Buffer.alloc(3 * 1024 * 1024)]), 'big.png')).status).toBe(413);
    expect((await up(t, 'bogus', PNG, 'x.png')).status).toBe(400);
    expect(s3.objects.size).toBe(before);
  });

  it('when the bucket refuses a write the upload fails and no file row is left behind', async () => {
    const { app, db } = build(); const t = await tenantClient(app, 's3d', 'medical'); const rows = (await db.select().from(files)).length;
    s3.failNext(503, 3); const r = await up(t, 'document', PDF, 'a.pdf'); expect(r.status).toBe(500); // after its few retries
    expect((await db.select().from(files)).length).toBe(rows);
  });

  it('a file whose object is missing answers 404, not a server error', async () => {
    const { app } = build(); const t = await tenantClient(app, 's3e', 'medical');
    const doc = await up(t, 'document', PDF, 'gone.pdf'); for (const k of [...s3.objects.keys()]) if (k.startsWith(`uploads/${t.tenantId}/`)) s3.objects.delete(k);
    const r = await t.agent.get(doc.body.data.url); expect(r.status).toBe(404); expect(r.body.error.message).toBe('File content is missing');
  });

  it('lesson videos stream to the bucket and play back with byte ranges', async () => {
    const { app, dir } = build(); const o = await tenantClient(app, 's3v', 'learning');
    const ins = (await o.create('instructor', { name: 'Dr X' })).body.data; const c = (await o.create('course', { title: 'C', instructorId: ins.id, price: 5000 })).body.data; const l = (await o.create('lesson', { courseId: c.id, title: 'V', position: 1, kind: 'video', isPreview: true })).body.data;
    const v = await o.agent.post(`/api/v1/tenant/files/video?entityId=${l.id}`).set('x-csrf-token', o.csrf).set('x-file-name', 'a.mp4').set('content-type', 'application/octet-stream').send(MP4);
    expect(v.status).toBe(201); expect(v.body.data).toMatchObject({ mime: 'video/mp4', size: MP4.length });
    expect(readdirSync(dir)).toEqual([]); // the temp file went to the OS temp folder and is gone
    const key = [...s3.objects.keys()].find((k) => k.startsWith(`uploads/${o.tenantId}/`) && k.endsWith('.mp4'))!; expect(s3.objects.get(key)!.body.equals(MP4)).toBe(true);
    const part = await bytes(o.agent.get(v.body.data.url).set('Range', 'bytes=10-19'));
    expect(part.status).toBe(206); expect(part.headers['content-range']).toBe(`bytes 10-19/${MP4.length}`); expect((part.body as Buffer).equals(MP4.subarray(10, 20))).toBe(true);
    expect((await o.agent.get(v.body.data.url).set('Range', `bytes=${MP4.length + 5}-`)).status).toBe(416);
    const bad = await o.agent.post(`/api/v1/tenant/files/video?entityId=${l.id}`).set('x-csrf-token', o.csrf).set('content-type', 'application/octet-stream').send(Buffer.concat([Buffer.from('not a video at all'), Buffer.alloc(100)]));
    expect(bad.status).toBe(415);
  });

  it('profile pictures (staff) are stored, replaced and removed in the bucket', async () => {
    const { app } = build(); const t = await tenantClient(app, 's3p', 'business'); const mine = () => [...s3.objects.keys()].filter((k) => k.startsWith(`uploads/${t.tenantId}/`));
    const put = (b: Buffer) => t.agent.put('/api/v1/auth/me/avatar').set('x-csrf-token', t.csrf).set('content-type', 'application/octet-stream').send(b);
    expect((await put(PNG)).status).toBe(200); expect(mine()).toHaveLength(1);
    const PNG2 = Buffer.concat([PNG, Buffer.alloc(8, 9)]); expect((await put(PNG2)).status).toBe(200); expect(mine()).toHaveLength(1); // the old one is removed
    const img = await bytes(t.agent.get('/api/v1/auth/me/avatar')); expect((img.body as Buffer).equals(PNG2)).toBe(true);
    expect((await t.agent.delete('/api/v1/auth/me/avatar').set('x-csrf-token', t.csrf)).status).toBe(200); expect(mine()).toHaveLength(0);
  });
});

describe('upload storage choice', () => {
  it('local disk is the default; S3 needs every setting and refuses to start half-configured', () => {
    expect(storageFromEnv('/tmp/x', {}).kind).toBe('local');
    expect(storageFromEnv('/tmp/x', { UPLOAD_STORAGE: 'local' }).kind).toBe('local');
    expect(() => storageFromEnv('/tmp/x', { UPLOAD_STORAGE: 's3', UPLOAD_S3_BUCKET: 'b' })).toThrow(/UPLOAD_S3_ENDPOINT/);
    expect(storageFromEnv('/tmp/x', { UPLOAD_STORAGE: 's3', UPLOAD_S3_ENDPOINT: 'https://s3.example.com', UPLOAD_S3_BUCKET: 'b', UPLOAD_S3_ACCESS_KEY_ID: 'k', UPLOAD_S3_SECRET_ACCESS_KEY: 's' }).kind).toBe('s3');
    expect(() => s3ConfigFromEnv('UPLOAD', { UPLOAD_S3_ENDPOINT: 'ftp://x', UPLOAD_S3_BUCKET: 'b', UPLOAD_S3_ACCESS_KEY_ID: 'k', UPLOAD_S3_SECRET_ACCESS_KEY: 's' })).toThrow(/https/);
    expect(localStorage('/tmp/x').kind).toBe('local');
  });
});
