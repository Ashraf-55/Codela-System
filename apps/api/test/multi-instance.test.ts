import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { existsSync, mkdtempSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';

/*
 * Phase 5: two real API processes on one database, the way production runs them (deploy/Caddyfile.api-pool,
 * deploy/systemd/codela-api@.service): one migrates, the other waits for it; with Caddy in front, requests are spread over
 * both, a session and the sign-in limit are shared, the limit counts per visitor (X-Forwarded-For kept from the web app),
 * and the pool keeps serving when one instance stops.
 *
 * Database: MULTI_INSTANCE_DATABASE_URL (the PostgreSQL the launch runs on, once the PostgreSQL driver is in) is passed to both
 * processes as DATABASE_URL; without it both use one temporary SQLite file, which only stands in for it.
 * Caddy: CADDY_BIN or `caddy` on the PATH, version 2.7 or later (trusted_proxies); without one the Caddy part is skipped and says so.
 */
const SERVER = path.join(__dirname, '..', 'src', 'server.ts');
const ROOT = path.join(__dirname, '..', '..', '..');
const POOL_CONFIG = path.join(ROOT, 'deploy', 'Caddyfile.api-pool');
const dbEnv: Record<string, string> = process.env.MULTI_INSTANCE_DATABASE_URL
  ? { DATABASE_URL: process.env.MULTI_INSTANCE_DATABASE_URL }
  : { DATABASE_FILE: path.join(mkdtempSync(path.join(tmpdir(), 'codela-multi-')), 'db.sqlite'), DATABASE_URL: '' }; // '': not the test run's own database

function caddyBin(): string | null {
  for (const c of [process.env.CADDY_BIN, 'caddy'].filter(Boolean) as string[]) {
    const v = spawnSync(c, ['version'], { encoding: 'utf8' });
    const m = /v?(\d+)\.(\d+)/.exec(v.stdout ?? ''); if (v.status === 0 && m && (Number(m[1]) > 2 || Number(m[2]) >= 7)) return c;
  }
  return null;
}
const CADDY = caddyBin();
const freePort = () => new Promise<number>((resolve) => { const s = createServer(); s.listen(0, '127.0.0.1', () => { const p = (s.address() as { port: number }).port; s.close(() => resolve(p)); }); });

interface Proc { child: ChildProcess; out: string[]; exited: Promise<number | null> }
const procs: Proc[] = [];
function start(cmd: string, args: string[], env: Record<string, string>): Proc {
  const { VITEST: _v, VITEST_WORKER_ID: _w, ...base } = process.env; // real processes: request log on, as in production
  const child = spawn(cmd, args, { env: { ...base, NODE_ENV: 'development', ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
  const out: string[] = []; child.stdout!.on('data', (d) => out.push(String(d))); child.stderr!.on('data', (d) => out.push(String(d)));
  const p = { child, out, exited: new Promise<number | null>((r) => child.on('exit', (code) => r(code))) }; procs.push(p); return p;
}
const api = (port: number, env: Record<string, string> = {}) => start(process.execPath, ['--import', 'tsx', SERVER], { ...dbEnv, PORT: String(port), RATE_LIMIT_STORE: 'database', ...env });
async function up(url: string, p?: Proc) {
  for (let i = 0; i < 200; i++) {
    try { if ((await fetch(url)).ok) return; } catch { /* not yet */ }
    if (p && p.child.exitCode !== null) throw new Error(`exited ${p.child.exitCode}: ${p.out.join('').slice(-2000)}`);
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`${url} did not come up`);
}
const served = (p: Proc) => p.out.join('').split('\n').filter((l) => l.includes('"msg":"request"')).length;
afterAll(() => { for (const p of procs) if (p.child.exitCode === null) p.child.kill('SIGTERM'); });

describe(`two API instances on one database (${dbEnv.DATABASE_URL ? 'DATABASE_URL' : 'temporary SQLite file standing in for PostgreSQL'})`, () => {
  let a: Proc, b: Proc, pa = 0, pb = 0;

  it('the instance that does not migrate waits (exit 75) until the one that migrates has started; then both serve', async () => {
    pa = await freePort(); pb = await freePort();
    const early = api(pb, { MIGRATE_ON_START: '0' });
    expect(await early.exited).toBe(75);
    expect(early.out.join('')).toMatch(/API not started yet: \d+ migration\(s\) .* are not applied yet/);
    a = api(pa, { MIGRATE_ON_START: '1' }); await up(`http://127.0.0.1:${pa}/api/v1/health`, a);
    b = api(pb, { MIGRATE_ON_START: '0' }); await up(`http://127.0.0.1:${pb}/api/v1/health`, b);
  }, 120_000);

  it.skipIf(!CADDY)(`behind Caddy (${CADDY ?? 'no Caddy 2.7+ found: set CADDY_BIN'}): spread, shared session, one sign-in limit per visitor, survives one instance stopping`, async () => {
    const pool = await freePort();
    const caddy = start(CADDY!, ['run', '--config', POOL_CONFIG, '--adapter', 'caddyfile'], { API_POOL_PORT: String(pool), API_UPSTREAMS: `127.0.0.1:${pa} 127.0.0.1:${pb}`, XDG_DATA_HOME: mkdtempSync(path.join(tmpdir(), 'caddy-')), XDG_CONFIG_HOME: mkdtempSync(path.join(tmpdir(), 'caddy-')) });
    const P = `http://127.0.0.1:${pool}/api/v1`; await up(`${P}/health`, caddy);
    const before = [served(a), served(b)];

    // a business registered through the pool; its session works whichever instance answers
    const reg = await fetch(`${P}/auth/register-business`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ businessName: 'Pool Co', slug: 'poolco', productSlug: 'business', name: 'Owner', email: 'o@poolco.test', password: 'Str0ng-Pass!1' }) });
    expect(reg.status).toBe(201);
    const cookie = reg.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
    for (let i = 0; i < 6; i++) expect((await fetch(`${P}/auth/me`, { headers: { cookie } })).status).toBe(200);
    expect(served(a) - before[0]).toBeGreaterThan(0); expect(served(b) - before[1]).toBeGreaterThan(0); // both instances answered

    // the sign-in limit (30 per 15 minutes per visitor) holds across both instances, and counts per visitor, not per proxy
    const login = (ip: string) => fetch(`${P}/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-forwarded-for': ip }, body: JSON.stringify({ email: 'nobody@poolco.test', password: 'Wrong-Pass-1!' }) });
    const codes: number[] = []; for (let i = 0; i < 31; i++) codes.push((await login('203.0.113.7')).status);
    expect(codes.slice(0, 30)).not.toContain(429); expect(codes[30]).toBe(429); // with each instance counting alone, 60 would pass
    expect((await login('203.0.113.8')).status).not.toBe(429); // another visitor is not blocked

    // one instance stops: the pool keeps answering from the other, and the session is still valid
    a.child.kill('SIGTERM'); await a.exited;
    for (let i = 0; i < 4; i++) expect((await fetch(`${P}/auth/me`, { headers: { cookie } })).status).toBe(200);
  }, 120_000);
});

it('the pool configuration file exists for the deployment', () => { expect(existsSync(POOL_CONFIG)).toBe(true); });
