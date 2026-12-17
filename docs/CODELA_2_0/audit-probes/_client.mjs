// Live probes against the running API: tenant isolation, IDOR, role boundaries, header/body tenant spoofing.
const B = 'http://localhost:4000/api/v1'; const PW = 'Demo-Pass-2026!';
export async function login(email, pw = PW) {
  const r = await fetch(`${B}/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email, password: pw }) });
  const set = r.headers.getSetCookie(); const cookie = set.map((c) => c.split(';')[0]).join('; '); const j = await r.json();
  const csrf = j.data?.csrfToken ?? (set.find((c) => c.startsWith('csrf=')) || '').split(';')[0].split('=')[1];
  if (!r.ok) throw new Error(`login ${email}: ${r.status} ${JSON.stringify(j)}`);
  return { cookie, csrf, tenantId: j.data?.tenant?.id ?? j.data?.tenantId, raw: j.data };
}
export const call = async (s, method, path, body, extra = {}) => { const r = await fetch(`${B}${path}`, { method, headers: { cookie: s.cookie, 'x-csrf-token': s.csrf, 'content-type': 'application/json', ...extra }, body: body ? JSON.stringify(body) : undefined }); let j; try { j = await r.json(); } catch { j = null; } return { status: r.status, j }; };
