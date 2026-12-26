import { NextResponse, type NextRequest } from 'next/server';
import { MAP_FRAMES } from '@/lib/map-embed';

// Hosts that serve the Codela product itself; every other host is a tenant website (custom domain or <slug>.<ROOT_DOMAIN>).
const MAIN = (process.env.WEB_HOSTS ?? 'localhost,127.0.0.1').split(',').map((h) => h.trim().toLowerCase());
// Strict Content-Security-Policy with a per-request nonce, ON by default (P1-2, after every menu page was swept in Chromium,
// Firefox and WebKit with it on). Scripts may only run if they carry the nonce Next.js adds to its own scripts; inline styles
// stay allowed because the UI uses style attributes. Fonts are self-hosted (public/fonts), so no font host is allowed. CSP_STRICT=0 switches it off (an emergency switch, not a setting).
const STRICT = process.env.CSP_STRICT !== '0';
const DEV = process.env.NODE_ENV !== 'production';

function strictCsp(nonce: string): string {
  return ["default-src 'self'", `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'${DEV ? " 'unsafe-eval'" : ''}`, "style-src 'self' 'unsafe-inline'", "img-src 'self' data: blob: https:", "font-src 'self' data:", `frame-src ${MAP_FRAMES.join(' ')}`,
    `connect-src 'self'${DEV ? ' ws: wss:' : ''}`, "worker-src 'self'", "manifest-src 'self'", "object-src 'none'", "base-uri 'self'", "form-action 'self'", "frame-ancestors 'self'"].join('; ');
}

// Next.js 16 renamed the `middleware` file convention to `proxy` (the old name is deprecated and logs a warning).
export function proxy(req: NextRequest) {
  const host = (req.headers.get('host') ?? '').split(':')[0].toLowerCase();
  const p = req.nextUrl.pathname;
  const headers = new Headers(req.headers); let csp = '';
  // which business site this request renders (audit L-3: the root layout declares that site's content language); never taken from the visitor
  headers.delete('x-site-slug'); if (p.startsWith('/sites/')) headers.set('x-site-slug', p.split('/')[2] ?? '');
  if (STRICT) { const nonce = btoa(crypto.randomUUID()); csp = strictCsp(nonce); headers.set('x-nonce', nonce); headers.set('content-security-policy', csp); }
  const done = (res: NextResponse) => { if (csp) res.headers.set('content-security-policy', csp); return res; };
  if (MAIN.includes(host) || p.startsWith('/api/') || p.startsWith('/_next') || p.startsWith('/sites/')) return done(NextResponse.next({ request: { headers } }));
  headers.set('x-site-slug', '_host');
  const url = req.nextUrl.clone(); url.pathname = p === '/portal' || p.startsWith('/portal/') || p.startsWith('/doctors/') || p.startsWith('/properties/') || /^\/[a-z0-9]+(?:-[a-z0-9]+)*$/.test(p) ? `/sites/_host${p}` : '/sites/_host';
  return done(NextResponse.rewrite(url, { request: { headers } }));
}
// files in public/ are the same on every host: without the exclusion a business's own domain answered 404 for its web fonts
export const config = { matcher: ['/((?!_next/static|_next/image|fonts/|identity/|scene/|sw.js|favicon.ico|icon.svg).*)'] };
