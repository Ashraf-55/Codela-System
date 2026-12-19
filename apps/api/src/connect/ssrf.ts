import { lookup as dnsLookup } from 'node:dns/promises';
import { isIP } from 'node:net';

/**
 * Where an outbound webhook may be sent (SSRF protection). A tenant types the URL, so the server must never be made to call
 * itself, the cloud metadata service, or anything on a private network:
 *  - https only in production (http is accepted outside production, for local receivers during development);
 *  - no user:password in the URL; ports 80/443/8000-9999 only;
 *  - every address the host resolves to must be public: loopback, private, link-local (169.254.x, the metadata service),
 *    CGNAT, multicast, reserved, unique-local and IPv4-mapped forms of those are refused;
 *  - the request then connects to the address that was checked (pinned), so a DNS answer cannot change in between.
 */
export type UrlCheck = { ok: true; url: URL } | { ok: false; reason: string };
const isProd = () => process.env.NODE_ENV === 'production';

function v4Blocked(ip: string): boolean {
  const [a, b] = ip.split('.').map(Number) as [number, number];
  return a === 0 || a === 10 || a === 127 || (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31)
    || (a === 192 && b === 168) || (a === 192 && b === 0) || (a === 198 && (b === 18 || b === 19)) || a >= 224;
}
/** True when `ip` (v4 or v6 text) is not a public unicast address. */
export function isBlockedAddress(ip: string): boolean {
  const kind = isIP(ip); if (kind === 4) return v4Blocked(ip);
  if (kind !== 6) return true;
  const x = ip.toLowerCase().replace(/^\[|\]$/g, '');
  const mapped = x.match(/^(?:0:0:0:0:0:ffff:|::ffff:)(\d+\.\d+\.\d+\.\d+)$/); if (mapped) return v4Blocked(mapped[1]!);
  const hexMapped = x.match(/^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/);
  if (hexMapped) { const hi = parseInt(hexMapped[1]!, 16), lo = parseInt(hexMapped[2]!, 16); return v4Blocked(`${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`); }
  // only global unicast (2000::/3) is public; inside it, documentation, Teredo and 6to4 (which can carry a private IPv4) are refused
  const first = parseInt(x.startsWith('::') ? '0' : x.split(':')[0]!, 16);
  if ((first & 0xe000) !== 0x2000) return true;
  return x.startsWith('2001:db8:') || x.startsWith('2001:0db8:') || /^2001:0?:/.test(x) || first === 0x2002;
}

/** The checks that need no network: scheme, credentials, port, a literal private address or an internal-only name. */
export function checkWebhookUrl(raw: string, o: { production?: boolean } = {}): UrlCheck {
  let url: URL; try { url = new URL(raw); } catch { return { ok: false, reason: 'Invalid URL' }; }
  const prod = o.production ?? isProd();
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && !prod)) return { ok: false, reason: prod ? 'The URL must start with https://' : 'The URL must start with https:// or http://' };
  if (url.username || url.password) return { ok: false, reason: 'The URL must not contain a user name or password' };
  if (raw.length > 500) return { ok: false, reason: 'The URL is too long' };
  const port = url.port ? Number(url.port) : url.protocol === 'https:' ? 443 : 80;
  if (![80, 443].includes(port) && !(port >= 8000 && port <= 9999)) return { ok: false, reason: 'This port is not allowed' };
  const host = url.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (isIP(host)) { if (isBlockedAddress(host)) return { ok: false, reason: 'Private and local addresses are not allowed' }; }
  else if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal') || !host.includes('.')) return { ok: false, reason: 'Private and local addresses are not allowed' };
  return { ok: true, url };
}

export type Resolve = (host: string) => Promise<string[]>;
export const defaultResolve: Resolve = async (host) => (await dnsLookup(host, { all: true, verbatim: true })).map((a) => a.address);
/** Resolves the host and returns the address to connect to, or why it is refused. */
export async function resolvePublic(url: URL, resolve: Resolve = defaultResolve): Promise<{ ok: true; address: string } | { ok: false; reason: string }> {
  const host = url.hostname.replace(/^\[|\]$/g, '');
  let addrs: string[]; try { addrs = isIP(host) ? [host] : await resolve(host); } catch { return { ok: false, reason: 'The host name could not be resolved' }; }
  if (!addrs.length) return { ok: false, reason: 'The host name could not be resolved' };
  if (addrs.some(isBlockedAddress)) return { ok: false, reason: 'The host resolves to a private or local address' };
  return { ok: true, address: addrs[0]! };
}
