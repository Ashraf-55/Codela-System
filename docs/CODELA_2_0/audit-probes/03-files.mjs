import { login } from './_client.mjs';
const B = 'http://localhost:4000/api/v1'; const A = await login('demo-medical@demo.local'); const Z = await login('demo-business@demo.local'); const out = [];
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
const up = async (s, body, name) => { const r = await fetch(`${B}/tenant/files?purpose=document`, { method: 'POST', headers: { cookie: s.cookie, 'x-csrf-token': s.csrf, 'content-type': 'application/octet-stream', 'x-file-name': name }, body }); return [r.status, await r.json()]; };
const [st, j] = await up(A, png, 'a.png'); out.push(`A upload png: ${st} ${JSON.stringify(j).slice(0, 120)}`);
const id = j.data?.id;
if (id) { for (const [lbl, s] of [['A', A], ['B', Z]]) { const r = await fetch(`${B}/tenant/files/${id}`, { headers: { cookie: s.cookie } }); out.push(`${lbl} download own/other: ${r.status}`); }
  const r = await fetch(`${B}/public/files/${id}`); out.push(`public route for private attachment: ${r.status}`); }
out.push('html disguised as png: ' + JSON.stringify(await up(A, Buffer.from('<html><script>alert(1)</script></html>'), 'x.png')).slice(0, 150));
out.push('svg upload: ' + JSON.stringify(await up(A, Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"/>'), 'x.svg')).slice(0, 150));
out.push('traversal name: ' + JSON.stringify(await up(A, png, '../../etc/passwd.png')).slice(0, 200));
console.log(out.join('\n'));
