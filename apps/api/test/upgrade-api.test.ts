import { describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import request from 'supertest';
import { createDb, seedPlatform, DIALECT } from '@codela/db';
import { createApp } from '../src/app';
import { openSnapshot, snapshotFiles } from '../../../packages/db/test/snapshot-helpers';

/* Plan M-3: after upgrading an older demo database the app still serves it (sample routes), and the API refuses to start
   when the copy that must come before a new migration cannot be made. */
const PRODUCTS = ['medical', 'realestate', 'ecommerce', 'restaurant', 'automotive', 'learning', 'construction', 'booking', 'fleet', 'business'];

describe.skipIf(DIALECT === 'pg')('the API on an upgraded database (M-3)', () => {
  for (const snap of snapshotFiles()) {
    it(`${snap}: every demo owner signs in and sees their records`, async () => {
      const dir = mkdtempSync(path.join(tmpdir(), 'codela-upapi-')); const db = createDb(openSnapshot(snap, dir), { backupDir: path.join(dir, 'b') }); seedPlatform(db);
      const app = createApp({ db, secureCookies: false, authRateLimitMax: 1000 });
      for (const p of PRODUCTS) {
        const agent = request.agent(app);
        const login = await agent.post('/api/v1/auth/login').send({ email: `demo-${p}@demo.local`, password: 'Demo-Pass-2026!' });
        expect(login.status, `${p} login`).toBe(200);
        const me = await agent.get('/api/v1/auth/me'); expect(me.status, `${p} me`).toBe(200);
      }
      const agent = request.agent(app); await agent.post('/api/v1/auth/login').send({ email: 'demo-medical@demo.local', password: 'Demo-Pass-2026!' });
      const patients = await agent.get('/api/v1/tenant/p/patient?pageSize=100'); expect(patients.status).toBe(200); expect(patients.body.data.length).toBeGreaterThanOrEqual(2);
      db.$client.close();
    }, 60_000); // ten real sign-ins on a full-size demo database; slow on a busy CI machine
  }

  it('the API refuses to start, with a clear log line, when the pre-migration copy fails', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'codela-upapi-')); const file = openSnapshot(snapshotFiles()[0], dir);
    const blocker = path.join(dir, 'not-a-dir'); writeFileSync(blocker, 'x');
    const r = spawnSync(process.execPath, ['--import', 'tsx', path.join(__dirname, '..', 'src', 'server.ts')], {
      env: { ...process.env, DATABASE_FILE: file, BACKUP_DIR: path.join(blocker, 'backups'), PORT: '0', NODE_ENV: 'test' }, encoding: 'utf8', timeout: 60_000 });
    expect(r.status).toBe(1);
    expect(r.stdout + r.stderr).toMatch(/API not started: pre-migration backup failed/);
    expect(r.stdout).not.toMatch(/"msg":"listening"/);
  }, 90_000);
});
