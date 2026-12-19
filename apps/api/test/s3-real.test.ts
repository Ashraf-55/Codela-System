import { describe, expect, it } from 'vitest';
import { AwsClient } from 'aws4fetch';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { deleteObject, getObject, putObject, type S3Config } from '../src/s3';

/* Real-service mode (env-gated): the same S3 client against a real S3-compatible server (the weekly restore drill starts one in CI).
   Set S3_TEST_ENDPOINT, S3_TEST_BUCKET, S3_TEST_ACCESS_KEY_ID, S3_TEST_SECRET_ACCESS_KEY (and S3_TEST_REGION). Skipped otherwise. */
const env = process.env;
const real: S3Config | null = env.S3_TEST_ENDPOINT && env.S3_TEST_BUCKET && env.S3_TEST_ACCESS_KEY_ID && env.S3_TEST_SECRET_ACCESS_KEY
  ? { endpoint: env.S3_TEST_ENDPOINT, bucket: env.S3_TEST_BUCKET, region: env.S3_TEST_REGION ?? 'us-east-1', accessKeyId: env.S3_TEST_ACCESS_KEY_ID, secretAccessKey: env.S3_TEST_SECRET_ACCESS_KEY, prefix: `codela-test-${Date.now()}/` }
  : null;

describe.skipIf(!real)('S3 client against a real S3-compatible server', () => {
  it('creates the test bucket if needed, then writes (buffer and streamed file), reads a range, deletes; a wrong secret is refused', async () => {
    const c = real!;
    await new AwsClient({ accessKeyId: c.accessKeyId, secretAccessKey: c.secretAccessKey, region: c.region, service: 's3' }).fetch(`${c.endpoint}/${c.bucket}`, { method: 'PUT' }); // exists already: ignored
    const small = await putObject(c, 'a/b.txt', Buffer.from('hello')); expect(small.etag).toMatch(/^[a-f0-9]{32}$/);
    const file = path.join(mkdtempSync(path.join(tmpdir(), 'codela-s3r-')), 'big.bin'); const big = Buffer.alloc(3_000_000); for (let i = 0; i < big.length; i++) big[i] = i % 251; writeFileSync(file, big);
    await putObject(c, 'a/big.bin', { file });
    const part = await getObject(c, 'a/big.bin', 'bytes=10-19'); expect(part.status).toBe(206); expect(Buffer.from(await part.arrayBuffer()).equals(big.subarray(10, 20))).toBe(true);
    expect(Buffer.from(await (await getObject(c, 'a/big.bin')).arrayBuffer()).equals(big)).toBe(true);
    expect(await (await getObject(c, 'a/b.txt')).text()).toBe('hello');
    await deleteObject(c, 'a/b.txt'); await deleteObject(c, 'a/big.bin');
    await expect(getObject(c, 'a/b.txt')).rejects.toMatchObject({ status: 404 });
    await expect(putObject({ ...c, secretAccessKey: `${c.secretAccessKey}x` }, 'a/x.txt', Buffer.from('x'))).rejects.toMatchObject({ status: 403 });
  }, 60_000);
});
