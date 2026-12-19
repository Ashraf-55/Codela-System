import { pathToFileURL } from 'node:url';
import { PaymobClient, paymobConfigFromEnv } from '../providers/paymob';
import { providersFromEnv } from '../providers/notify';
import { loadEnv } from '../env';

/*
 * Live check against the REAL provider, for the owner to run once keys exist:   npm run connect:live-check -- paymob|whatsapp|sms|email
 * The automated tests only ever talk to fakes; this is the one place that calls the real service. It never prints a key.
 *  - paymob:   gets an auth token, then registers a 1.00 EGP test order and prints the hosted payment page (nothing is charged unless
 *              someone pays on it; use Paymob's test card on a test integration). `--auth-only` stops after the token.
 *  - whatsapp: reads the phone number's profile from the Cloud API; with LIVE_CHECK_TO=+20... also sends one text message.
 *  - sms:      reads the Twilio account; with LIVE_CHECK_TO also sends one SMS.
 *  - email:    lists the Resend domains; with LIVE_CHECK_TO=you@example.com also sends one e-mail.
 * Exit codes: 0 passed, 1 the provider answered with an error, 2 keys missing (nothing was called), 64 bad usage.
 */
export const TARGETS = ['paymob', 'whatsapp', 'sms', 'email'] as const;
type Target = (typeof TARGETS)[number];
const NEEDS: Record<Target, string[]> = {
  paymob: ['PAYMOB_API_KEY', 'PAYMOB_INTEGRATION_ID', 'PAYMOB_IFRAME_ID', 'PAYMOB_HMAC_SECRET'],
  whatsapp: ['WHATSAPP_TOKEN', 'WHATSAPP_PHONE_NUMBER_ID'],
  sms: ['TWILIO_ACCOUNT_SID', 'TWILIO_AUTH_TOKEN', 'TWILIO_FROM'],
  email: ['RESEND_API_KEY', 'EMAIL_FROM'],
};
const RECEIPTS: Record<Target, string> = {
  paymob: 'Paymob dashboard → transaction processed callback: <api>/api/v1/webhooks/paymob ; response callback: <web>/api/v1/webhooks/paymob/return',
  whatsapp: 'Meta app → Webhooks: <api>/api/v1/webhooks/whatsapp (WHATSAPP_VERIFY_TOKEN, WHATSAPP_APP_SECRET)',
  sms: 'Delivery receipts go to <api>/api/v1/webhooks/twilio-status when PUBLIC_API_URL is set',
  email: 'Resend → Webhooks: <api>/api/v1/webhooks/resend (RESEND_WEBHOOK_SECRET)',
};

export async function liveCheck(target: string, args: string[] = [], env: NodeJS.ProcessEnv = process.env, fetchImpl: typeof fetch = fetch, log: (s: string) => void = console.log): Promise<number> {
  if (!(TARGETS as readonly string[]).includes(target)) { log(`Usage: npm run connect:live-check -- ${TARGETS.join('|')} [--auth-only]`); return 64; }
  const t = target as Target; const missing = NEEDS[t].filter((k) => !env[k]);
  if (missing.length) { log(`NOT CONFIGURED: ${t} needs ${missing.join(', ')}. Nothing was sent to the provider. Set them in the server environment (never in chat or git), then run this again.`); return 2; }
  const to = env.LIVE_CHECK_TO?.trim();
  try {
    if (t === 'paymob') {
      const cfg = paymobConfigFromEnv(env); if (!cfg) { log('NOT CONFIGURED: PAYMOB_INTEGRATION_ID and PAYMOB_IFRAME_ID must be numbers.'); return 2; }
      const c = new PaymobClient({ ...cfg, fetchImpl }); await c.authToken(); log('OK  Paymob accepted the API key (auth token issued).');
      if (!args.includes('--auth-only')) {
        const r = await c.createCheckout({ amountCents: 100, currency: 'EGP', merchantOrderId: `codela-live-check-${Date.now()}`, billing: { name: 'Codela Check', email: 'check@example.com' } });
        log(`OK  Test order ${r.orderId} registered (1.00 EGP). Open to pay with a TEST card: ${r.paymentUrl}`);
        log('    Then confirm the callback arrived: the order shows in Paymob and the server log has POST /api/v1/webhooks/paymob 200.');
      }
    } else {
      const ok = async (r: Response, what: string) => { if (!r.ok) throw new Error(`${what} responded ${r.status}: ${(await r.text().catch(() => '')).slice(0, 200)}`); return r.json() as Promise<Record<string, unknown>>; };
      if (t === 'whatsapp') { const j = await ok(await fetchImpl(`https://graph.facebook.com/v21.0/${encodeURIComponent(env.WHATSAPP_PHONE_NUMBER_ID!)}?fields=display_phone_number,verified_name,quality_rating`, { headers: { authorization: `Bearer ${env.WHATSAPP_TOKEN}` } }), 'WhatsApp Cloud API'); log(`OK  WhatsApp number ${j.display_phone_number ?? '?'} (${j.verified_name ?? 'unverified name'}, quality ${j.quality_rating ?? '?'}).`); }
      if (t === 'sms') { const j = await ok(await fetchImpl(`https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(env.TWILIO_ACCOUNT_SID!)}.json`, { headers: { authorization: `Basic ${Buffer.from(`${env.TWILIO_ACCOUNT_SID}:${env.TWILIO_AUTH_TOKEN}`).toString('base64')}` } }), 'Twilio'); log(`OK  Twilio account status: ${j.status ?? '?'} (${j.type ?? '?'}).`); }
      if (t === 'email') { const j = await ok(await fetchImpl('https://api.resend.com/domains', { headers: { authorization: `Bearer ${env.RESEND_API_KEY}` } }), 'Resend'); const d = (j.data as { name: string; status: string }[] | undefined) ?? []; log(`OK  Resend domains: ${d.map((x) => `${x.name} (${x.status})`).join(', ') || 'none'}.`); }
      if (to) {
        const p = providersFromEnv(env, fetchImpl)[t === 'sms' ? 'sms' : t]!;
        const sent = await p.send({ to, subject: 'Codela live check', body: 'Codela: this is a one-time connection check. لا داعي للرد.' });
        log(`OK  One message sent to ${to}${sent && sent.id ? ` (provider id ${sent.id})` : ''}. Check that it arrived.`);
      } else log('    Set LIVE_CHECK_TO to also send one real message.');
    }
    log(`    Receipts: ${RECEIPTS[t]}`);
    return 0;
  } catch (e) { log(`FAILED: ${(e as Error).message}`); return 1; }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) { loadEnv(); void liveCheck(process.argv[2] ?? '', process.argv.slice(3)).then((code) => process.exit(code)); }
