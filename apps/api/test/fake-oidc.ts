import { createHash, createSign, generateKeyPairSync, randomBytes, type KeyObject } from 'node:crypto';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';

/**
 * In-process OpenID Connect provider for tests: discovery, JWKS, authorization endpoint (the "user" is whoever `login()` set)
 * and a token endpoint that checks the client secret (Basic), the redirect URI and the PKCE verifier like a real provider.
 * `tamper` changes the next ID token (wrong key, alg none, wrong audience, expired, other nonce, unverified e-mail) for negative tests.
 */
export async function startFakeOidc(o: { clientId?: string; clientSecret?: string } = {}) {
  const clientId = o.clientId ?? 'codela-test'; const clientSecret = o.clientSecret ?? 'oidc-test-secret';
  const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 }); const other = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey;
  const kid = 'k1'; let user = { sub: 'u-1', email: 'someone@example.com', email_verified: true as boolean | string };
  const codes = new Map<string, { nonce: string; challenge: string; redirect: string; user: typeof user }>();
  type Tamper = 'wrong-key' | 'alg-none' | 'wrong-aud' | 'expired' | 'wrong-nonce' | 'wrong-iss' | 'hs256' | null; let tamper: Tamper = null;
  const calls: string[] = [];
  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', base); calls.push(`${req.method} ${url.pathname}`);
    const json = (status: number, b: unknown) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(b)); };
    if (url.pathname === '/.well-known/openid-configuration') return json(200, { issuer: base, authorization_endpoint: `${base}/auth`, token_endpoint: `${base}/token`, jwks_uri: `${base}/jwks`, token_endpoint_auth_methods_supported: ['client_secret_basic'], id_token_signing_alg_values_supported: ['RS256'] });
    if (url.pathname === '/jwks') return json(200, { keys: [{ ...(publicKey.export({ format: 'jwk' }) as object), kid, use: 'sig', alg: 'RS256' }] });
    if (url.pathname === '/auth') {
      const q = url.searchParams; if (q.get('client_id') !== clientId || q.get('code_challenge_method') !== 'S256' || q.get('response_type') !== 'code') return json(400, { error: 'invalid_request' });
      const code = randomBytes(16).toString('hex'); codes.set(code, { nonce: q.get('nonce')!, challenge: q.get('code_challenge')!, redirect: q.get('redirect_uri')!, user });
      res.writeHead(302, { location: `${q.get('redirect_uri')}?code=${code}&state=${encodeURIComponent(q.get('state')!)}` }); return res.end();
    }
    if (url.pathname === '/token' && req.method === 'POST') {
      const chunks: Buffer[] = []; for await (const c of req) chunks.push(c as Buffer); const f = new URLSearchParams(Buffer.concat(chunks).toString());
      const [id, secret] = Buffer.from(String(req.headers.authorization ?? '').replace(/^Basic /, ''), 'base64').toString().split(':').map(decodeURIComponent);
      if (id !== clientId || secret !== clientSecret) return json(401, { error: 'invalid_client' });
      const c = codes.get(f.get('code') ?? ''); codes.delete(f.get('code') ?? '');
      if (!c || f.get('redirect_uri') !== c.redirect || createHash('sha256').update(f.get('code_verifier') ?? '').digest('base64url') !== c.challenge) return json(400, { error: 'invalid_grant' });
      const now = Math.floor(Date.now() / 1000); const t = tamper; tamper = null;
      const claims = { iss: t === 'wrong-iss' ? 'https://evil.example' : base, aud: t === 'wrong-aud' ? 'someone-else' : clientId, sub: c.user.sub, email: c.user.email, email_verified: c.user.email_verified, nonce: t === 'wrong-nonce' ? 'other' : c.nonce, iat: now, exp: t === 'expired' ? now - 3600 : now + 300 };
      return json(200, { access_token: 'at', token_type: 'Bearer', id_token: idToken(claims, t) });
    }
    json(404, { error: 'not_found' });
  });
  function idToken(claims: object, t: Tamper): string {
    const enc = (x: object) => Buffer.from(JSON.stringify(x)).toString('base64url');
    if (t === 'alg-none') return `${enc({ alg: 'none', kid })}.${enc(claims)}.`;
    if (t === 'hs256') return `${enc({ alg: 'HS256', kid })}.${enc(claims)}.${Buffer.from('x').toString('base64url')}`;
    const head = `${enc({ alg: 'RS256', typ: 'JWT', kid })}.${enc(claims)}`; const key: KeyObject = t === 'wrong-key' ? other : privateKey;
    return `${head}.${createSign('RSA-SHA256').update(head).sign(key).toString('base64url')}`;
  }
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return { issuer: base, clientId, clientSecret, calls, login: (u: Partial<typeof user>) => { user = { ...user, ...u }; }, tamper: (t: Tamper) => { tamper = t; }, close: () => new Promise<void>((ok) => server.close(() => ok())) };
}
export type FakeOidc = Awaited<ReturnType<typeof startFakeOidc>>;
