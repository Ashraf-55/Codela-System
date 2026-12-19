import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';

/**
 * Secrets the server must read back later (an ETA client secret, a webhook signing secret) are kept encrypted with AES-256-GCM
 * under SECRETS_KEY from the server's environment. Without SECRETS_KEY nothing secret is stored: callers check `secretsKeyReady()`
 * and answer 501 with a clear message instead. One implementation for every such secret (no copies per feature).
 */
export type Sealed = { iv: string; tag: string; data: string };
const secretKey = () => { const k = process.env.SECRETS_KEY; return k && k.length >= 16 ? createHash('sha256').update(k).digest() : null; };
export const secretsKeyReady = () => !!secretKey();
export function seal(plain: string): Sealed {
  const key = secretKey(); if (!key) throw new Error('SECRETS_KEY is not set');
  const iv = randomBytes(12); const c = createCipheriv('aes-256-gcm', key, iv); const data = Buffer.concat([c.update(plain, 'utf8'), c.final()]);
  return { iv: iv.toString('base64'), tag: c.getAuthTag().toString('base64'), data: data.toString('base64') };
}
/** The plain text, or null when the key is missing, changed, or the value was tampered with. */
export function unseal(v: Sealed): string | null {
  const key = secretKey(); if (!key) return null;
  try { const d = createDecipheriv('aes-256-gcm', key, Buffer.from(v.iv, 'base64')); d.setAuthTag(Buffer.from(v.tag, 'base64')); return Buffer.concat([d.update(Buffer.from(v.data, 'base64')), d.final()]).toString('utf8'); } catch { return null; }
}
