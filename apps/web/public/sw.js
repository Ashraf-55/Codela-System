/* Codela offline counter (Auto parts): keeps the counter page and what it needs to open readable while the connection is down.
   Only these requests are touched; everything else goes straight to the network as usual. Sales made offline are queued by the page itself, never here. */
const CACHE = 'codela-counter-v1';
const PAGES = ['/app/counter'];
const API = ['/api/v1/auth/me', '/api/v1/tenant/p-meta', '/api/v1/tenant/auto/catalog', '/api/v1/tenant/p/branch?pageSize=100'];
self.addEventListener('install', () => { self.skipWaiting(); });
self.addEventListener('activate', (e) => { e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k.startsWith('codela-counter-') && k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim())); });
const networkFirst = async (req) => {
  const c = await caches.open(CACHE);
  try { const res = await fetch(req); if (res.ok) c.put(req, res.clone()); return res; }
  catch (err) { const hit = await c.match(req, { ignoreVary: true }); if (hit) return hit; throw err; }
};
const cacheFirst = async (req) => { const c = await caches.open(CACHE); const hit = await c.match(req); if (hit) return hit; const res = await fetch(req); if (res.ok) c.put(req, res.clone()); return res; };
self.addEventListener('fetch', (e) => {
  const req = e.request; if (req.method !== 'GET') return; const u = new URL(req.url); if (u.origin !== self.location.origin) return;
  if (u.pathname.startsWith('/_next/static/') || u.pathname.startsWith('/fonts/')) return e.respondWith(cacheFirst(req));
  if (req.mode === 'navigate' && PAGES.includes(u.pathname)) return e.respondWith(networkFirst(req));
  if (API.includes(u.pathname + u.search)) return e.respondWith(networkFirst(req));
});
