// Production entry for hosts that run ONE Node process per app (Hostinger Web Apps, LiteSpeed/Passenger-style runners).
// Everything runs in this single process:
//  * it listens right away (Hostinger requires the entry process itself to call listen() within 3 seconds);
//  * the website (Next.js) is served in-process (custom server);
//  * the API (Express) is built in-process too, and the website's server-side fetch() calls to the internal origin
//    http://codela-api.internal are handed to it in memory (apps/api/src/inproc.ts). No internal network is used — on
//    Hostinger, connections between processes on 127.0.0.1 are refused (ECONNREFUSED), and listen() calls in the
//    entry process are captured by the host.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createHash, randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const at = (p) => fileURLToPath(new URL(p, import.meta.url));
const root = at('../'), webDir = at('../apps/web/');
const webRequire = createRequire(at('../apps/web/package.json'));
const apiRequire = createRequire(at('../apps/api/package.json'));
const val = (v, d) => (v && v.trim() ? v.trim() : d); // an empty variable in a hosting panel counts as unset
const log = (m) => console.log(`[start-all] ${m}`);
const INTERNAL = 'http://codela-api.internal';
process.env.NODE_ENV = val(process.env.NODE_ENV, 'production'); // so NODE_ENV need not be set in the panel (setting it there makes npm skip build tools)

// Hostinger deploys each version into .../hbuilds/versions/<id>/: data kept there would vanish on the next deploy.
// Everything that must survive lives next to hbuilds, outside the web root. DATA_DIR overrides the place.
const hb = root.split(`${path.sep}hbuilds${path.sep}`);
const keep = val(process.env.DATA_DIR, hb.length > 1 ? path.join(hb[0], 'codela-v10-data') : at('../data'));
mkdirSync(keep, { recursive: true, mode: 0o700 });
for (const [k, d] of [['DATABASE_FILE', 'codela.db'], ['UPLOAD_DIR', 'uploads'], ['BACKUP_DIR', 'backups']]) {
  if (!path.isAbsolute(val(process.env[k], ''))) process.env[k] = path.join(keep, d);
}
// The key that seals stored secrets: made once and kept with the data (0600) unless the host's settings give one
if (!val(process.env.SECRETS_KEY)) {
  const f = path.join(keep, 'secrets.key'); if (!existsSync(f)) writeFileSync(f, randomBytes(32).toString('hex'), { mode: 0o600, flag: 'wx' });
  process.env.SECRETS_KEY = readFileSync(f, 'utf8').trim();
}
// A public address must never hand out paid plans for free: the sandbox gateway is for development only
if (process.env.PAYMENT_PROVIDER === 'sandbox' && process.env.ALLOW_SANDBOX_PAYMENTS !== '1') { delete process.env.PAYMENT_PROVIDER; log('PAYMENT_PROVIDER=sandbox ignored on a public server: payments are manual'); }
// Hostinger's web server appends the visitor's own address last (checked on the live site), so sign-in limits count each visitor and a forged header changes nothing
if (hb.length > 1) process.env.WEB_TRUST_PROXY_HOPS = val(process.env.WEB_TRUST_PROXY_HOPS, '1');
if (hb.length > 1) process.env.RATE_LIMIT_STORE = val(process.env.RATE_LIMIT_STORE, 'database'); // the host may run several copies of this process: they share one count
process.env.HEAVY_WORKERS = val(process.env.HEAVY_WORKERS, '1'); // shared plans cap threads

let handler = (_req, res) => { res.writeHead(503, { 'content-type': 'text/html; charset=utf-8', 'retry-after': '10' });
  res.end('<!doctype html><meta charset="utf-8"><meta http-equiv="refresh" content="10"><title>Codela</title><body style="font-family:system-ui;display:grid;place-items:center;min-height:90vh;color:#334"><div><h1>Codela is starting…</h1><p>This page refreshes by itself.</p></div>'); };
const h = (v) => String(v ?? '-').split(',').map((x) => createHash('sha256').update('t' + process.env.CSRF_SECRET + x.trim()).digest('hex').slice(0, 5)).join(',');
const server = createServer((req, res) => { if (req.url === '/hop-check') log(`hops pid=${process.pid} xff=${h(req.headers['x-forwarded-for'])} real=${h(req.headers['x-real-ip'])}`); handler(req, res); });
const webPort = Number(val(process.env.PORT, '3000')); // read once: the API's env loader may add variables later
server.listen(webPort, () => log(`listening on ${webPort}`)); // first thing: the host waits for this
let stopping = false;
function stop(code) { if (stopping) return; stopping = true; server.close(); setTimeout(() => process.exit(code), 2000).unref(); }
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => stop(0));

/** Load the TypeScript API in this process (tsx loader only while importing it) and route fetch(INTERNAL/...) to it in memory. */
async function mountApi() {
  const { register } = await import(pathToFileURL(apiRequire.resolve('tsx/esm/api')).href);
  const unregister = register();
  const { installCrashHandlers } = await import(pathToFileURL(at('../apps/api/src/monitoring.ts')).href);
  const { buildApi, firstAdmin } = await import(pathToFileURL(at('../apps/api/src/build.ts')).href);
  const { createBridge } = await import(pathToFileURL(at('../apps/api/src/inproc.ts')).href); // tested in apps/api/test/inprocess-bridge.test.ts
  await unregister();
  installCrashHandlers();
  const { app, db, name } = await buildApi();
  await firstAdmin(db, process.env).then((r) => log(`first admin: ${r}`), (e) => console.error(`[start-all] first admin not created: ${e?.issues ? e.issues.map((i) => i.message).join('; ') : e?.message}`));
  const bridge = createBridge(app);
  const realFetch = globalThis.fetch;
  globalThis.fetch = async function codelaFetch(input, init) {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    if (!url.startsWith(`${INTERNAL}/`)) return realFetch(input, init);
    const reqObj = input instanceof Request ? input : null;
    const method = (init?.method ?? reqObj?.method ?? 'GET').toUpperCase();
    const headers = Object.fromEntries(new Headers(init?.headers ?? reqObj?.headers ?? {}));
    let payload = init?.body ?? (reqObj && !['GET', 'HEAD'].includes(method) ? await reqObj.arrayBuffer() : undefined);
    if (payload instanceof ArrayBuffer) payload = Buffer.from(payload); else if (ArrayBuffer.isView(payload)) payload = Buffer.from(payload.buffer, payload.byteOffset, payload.byteLength);
    // the bridge presents the caller as 127.0.0.1 = the website itself, the same trusted hop the API saw before (TRUST_PROXY=loopback)
    const r = await bridge({ method, url: url.slice(INTERNAL.length), headers, payload });
    const out = new Headers(); for (const [k, v] of r.headers) out.append(k, v);
    const noBody = method === 'HEAD' || [101, 204, 205, 304].includes(r.status);
    return new Response(noBody ? null : r.body, { status: r.status, headers: out });
  };
  process.env.API_URL = INTERNAL; // read by the website's server code (lib/server-api.ts) when it first loads
  log(`API mounted in-process (db: ${name})`);
}

async function main() {
  // shared plans cannot run `next build` (process caps): scripts/hosting-branch.sh ships the built website
  if (!existsSync(at('../apps/web/.next/BUILD_ID'))) throw new Error('apps/web/.next is missing: run npm run build first');
  await mountApi();
  process.chdir(webDir);
  const app = webRequire('next')({ dev: false, dir: webDir });
  await app.prepare();
  const handle = app.getRequestHandler();
  handler = (req, res) => handle(req, res);
  try { const r = await fetch(`${INTERNAL}/api/v1/health`); log(`API self-check: HTTP ${r.status}`); } catch (e) { log(`API self-check FAILED: ${e?.message ?? e}`); }
  log('website ready');
}
main().catch((e) => { console.error(`[start-all] ${e?.stack ?? e}`); stop(1); });
