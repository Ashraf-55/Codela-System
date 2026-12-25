// npm run verify — everything a change must pass, in one command (P0-8):
//   1. npm run check: lint, typecheck, unit + API tests (Vitest), production build of the web app
//   2. a fresh database with the demo data (seed:demo) and a throw-away platform admin (create-admin, random password and two-step sign-in secret)
//   3. the API and the built web app on their own ports (4100 / 3100), so a running dev server is not disturbed
//   4. the Playwright suite against them (Chromium + phone), then the page-weight budget (e2e/scripts/site-size.mjs). --all-browsers adds the screen sweep in Firefox and WebKit; --lighthouse adds the Lighthouse bar
// Options: --skip-check (step 1 already done), --all-browsers, --projects=firefox,webkit (only these), --lighthouse, -- <extra playwright args>.  Reports go to $VERIFY_OUT (default: the OS temp folder), never into the repo.
import { spawn, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const argv = process.argv.slice(2); const extra = argv.includes('--') ? argv.slice(argv.indexOf('--') + 1) : [];
const has = (f) => argv.slice(0, argv.includes('--') ? argv.indexOf('--') : undefined).includes(f);
const API_PORT = Number(process.env.VERIFY_API_PORT ?? 4100); const WEB_PORT = Number(process.env.VERIFY_WEB_PORT ?? 3100);
const OUT = process.env.VERIFY_OUT ?? join(tmpdir(), 'codela-verify'); rmSync(OUT, { recursive: true, force: true }); mkdirSync(OUT, { recursive: true });
const DB = join(OUT, 'verify.db'); const win = process.platform === 'win32';
const step = (t) => console.log(`\n=== ${t}`);
const run = (cmd, args, opts = {}) => { const r = spawnSync(cmd, args, { cwd: ROOT, stdio: 'inherit', shell: win, ...opts, env: { ...process.env, ...opts.env } }); if (r.status !== 0) { console.error(`\nverify: "${cmd} ${args.join(' ')}" failed`); stop(); process.exit(r.status ?? 1); } };
const procs = [];
const start = (name, cmd, args, cwd, env) => { const p = spawn(cmd, args, { cwd, env: { ...process.env, ...env }, shell: win, detached: !win, stdio: ['ignore', 'pipe', 'pipe'] }); let log = ''; const keep = (d) => { log = (log + d).slice(-20_000); }; p.stdout.on('data', keep); p.stderr.on('data', keep); p.on('exit', (c) => { if (c && !stopping) { console.error(`\nverify: ${name} stopped (exit ${c}). Last output:\n${log}`); } }); procs.push(p); return p; };
let stopping = false;
function stop() { stopping = true; for (const p of procs) { try { if (win) spawnSync('taskkill', ['/pid', String(p.pid), '/T', '/F']); else process.kill(-p.pid, 'SIGTERM'); } catch { /* already gone */ } } }
for (const [sig, code] of [['SIGINT', 130], ['SIGTERM', 143]]) process.on(sig, () => { stop(); process.exit(code); }); // a stopped run leaves no server behind
async function waitFor(url, what) { for (let i = 0; i < 120; i++) { try { const r = await fetch(url); if (r.status < 500) return; } catch { /* not up yet */ } await new Promise((r) => setTimeout(r, 1000)); } stop(); console.error(`verify: ${what} did not start (${url})`); process.exit(1); }

if (!has('--skip-check')) { step('1/4 lint, typecheck, Vitest, build'); run('npm', ['run', 'check']); }

step('2/4 fresh database: demo data + a throw-away admin');
// platform staff must use two-step sign-in (P1-3): the throw-away admin is enrolled with a random secret the browser tests use
const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const admin = { email: 'verify-admin@codela.test', password: `${randomBytes(18).toString('base64url')}Aa1!`, totp: [...randomBytes(32)].map((b) => B32[b % 32]).join('') };
const dbEnv = { DATABASE_FILE: DB };
run('npm', ['run', 'seed:demo'], { env: dbEnv, stdio: ['ignore', 'ignore', 'inherit'] });
run('npm', ['run', 'create-admin'], { env: { ...dbEnv, ADMIN_EMAIL: admin.email, ADMIN_PASSWORD: admin.password, ADMIN_TOTP_SECRET: admin.totp } });

step(`3/4 API on :${API_PORT}, web on :${WEB_PORT}`);
start('API', 'npm', ['run', 'start:api'], ROOT, { ...dbEnv, PORT: String(API_PORT), E2E_RELAX_RATE_LIMITS: '1', SECRETS_KEY: process.env.SECRETS_KEY ?? 'verify-only-secrets-key-not-for-production', AI_PROVIDER: 'demo' }); // AI_PROVIDER demo: the offline AI model on CI (no key). SECRETS_KEY: webhooks and ETA secrets are sealed with it
start('web', 'npx', ['next', 'start', '-p', String(WEB_PORT)], join(ROOT, 'apps/web'), { API_URL: `http://127.0.0.1:${API_PORT}` });
await waitFor(`http://127.0.0.1:${API_PORT}/api/v1/health`, 'the API'); await waitFor(`http://127.0.0.1:${WEB_PORT}/login`, 'the web app');

step('4/4 Playwright');
const only = argv.find((a) => a.startsWith('--projects='))?.split('=')[1].split(',');
const projects = (only ?? ['chromium', 'mobile', ...(has('--all-browsers') ? ['firefox', 'webkit'] : [])]).map((p) => `--project=${p}`);
const e2eEnv = { E2E_BASE_URL: `http://localhost:${WEB_PORT}`, E2E_ADMIN_EMAIL: admin.email, E2E_ADMIN_PASSWORD: admin.password, E2E_ADMIN_TOTP_SECRET: admin.totp, E2E_NO_VIDEO: '1', PLAYWRIGHT_HTML_OUTPUT_DIR: join(OUT, 'report'), PLAYWRIGHT_HTML_OPEN: 'never' };
const pw = spawnSync('npx', ['playwright', 'test', ...projects, '--retries=0', '--reporter=list,html', `--output=${join(OUT, 'results')}`, ...extra], { cwd: join(ROOT, 'e2e'), stdio: 'inherit', shell: win, env: { ...process.env, ...e2eEnv } });
let failed = pw.status !== 0;
// the weight each public page loads before its first paint stays within its budget (performance plan, stage 0)
if (!failed) { step('page weight'); failed = spawnSync('npm', ['run', 'size'], { cwd: join(ROOT, 'e2e'), stdio: 'inherit', shell: win, env: { ...process.env, E2E_BASE_URL: `http://localhost:${WEB_PORT}` } }).status !== 0; }
if (!failed && has('--lighthouse')) { step('Lighthouse'); failed = spawnSync('npm', ['run', 'lighthouse'], { cwd: join(ROOT, 'e2e'), stdio: 'inherit', shell: win, env: { ...process.env, E2E_BASE_URL: `http://localhost:${WEB_PORT}` } }).status !== 0; }
stop();
console.log(failed ? `\nverify: FAILED (report: ${join(OUT, 'report')})` : `\nverify: all green (report: ${join(OUT, 'report')})`);
process.exit(failed ? 1 : 0);
