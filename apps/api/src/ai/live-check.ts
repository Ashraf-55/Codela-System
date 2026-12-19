/**
 * Codela AI live check: confirms the REAL AI service works with this server's configuration. The automated tests use a fake
 * provider, so they prove the logic, not the connection; run this on staging (or production) once the key is set:
 *
 *   ANTHROPIC_API_KEY=... [AI_MODEL=...] npm run ai:live-check
 *
 * Exit codes: 0 = all checks passed, 2 = no key configured (nothing was called), 1 = a check failed (the reason is printed).
 * It spends a few cents of API credit. It uses a throw-away in-memory database: no real business data is sent.
 * Checks: 1) a tool-use round trip with the provider directly; 2) the whole assistant stack (permissions, tools, audit, cost
 * record) on an in-memory business, answering from a real dashboard figure; 3) a suggested change is not saved before confirmation.
 */
import request from 'supertest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { auditLogs, createDb, seedPlatform } from '@codela/db';
import { createApp } from '../app';
import { costMicros, providerFromEnv } from './provider';

const ok = (m: string) => console.log(`  ✔ ${m}`);
const fail = (m: string): never => { console.error(`  ✘ ${m}`); process.exit(1); };

async function main() {
  if (!process.env.ANTHROPIC_API_KEY?.trim()) { console.error('Codela AI live check: ANTHROPIC_API_KEY is not set, so nothing was called. Set it in the server environment and run again.'); process.exit(2); }
  const provider = providerFromEnv({ ...process.env, AI_PROVIDER: '' })!;
  console.log(`Codela AI live check — provider ${provider.name}, model ${provider.model}`);

  // 1) the provider itself: one tool call and the answer after its result
  const tools = [{ name: 'get_number', description: 'Returns the number the user asks about.', input_schema: { type: 'object' as const, properties: {}, additionalProperties: false } }];
  const t1 = await provider.chat({ system: 'Use the tool to answer.', tools, messages: [{ role: 'user', content: 'Call get_number, then tell me the number.' }] });
  const use = t1.content.find((b) => b.type === 'tool_use') as { id: string } | undefined;
  if (t1.stopReason !== 'tool_use' || !use) fail(`expected a tool call, got stop reason ${t1.stopReason}`);
  const t2 = await provider.chat({ system: 'Use the tool to answer.', tools, messages: [{ role: 'user', content: 'Call get_number, then tell me the number.' }, { role: 'assistant', content: t1.content as never }, { role: 'user', content: [{ type: 'tool_result', tool_use_id: use!.id, content: '{"number": 4711}' }] }] });
  const text = t2.content.filter((b) => b.type === 'text').map((b) => (b as { text: string }).text).join(' ');
  if (!text.includes('4711')) fail(`the answer did not use the tool result: ${text.slice(0, 200)}`);
  ok(`tool round trip (served by ${t2.model}; ${t1.usage.inputTokens + t2.usage.inputTokens} input / ${t1.usage.outputTokens + t2.usage.outputTokens} output tokens, ${costMicros(t2.model, t2.usage) + costMicros(t1.model, t1.usage)} micro-USD)`);

  // 2) the whole assistant on a throw-away business
  const db = createDb(':memory:'); seedPlatform(db);
  const app = createApp({ db, aiProvider: provider, secureCookies: false, log: false, rootDomain: 'live-check.test', uploadDir: mkdtempSync(path.join(tmpdir(), 'codela-ai-live-')) });
  const agent = request.agent(app);
  const r = await agent.post('/api/v1/auth/register-business').send({ businessName: 'Live check', slug: `live${Date.now().toString(36)}`, productSlug: 'business', name: 'Owner', email: `o${Date.now()}@live-check.test`, password: 'Str0ng-Pass!1' });
  if (r.status !== 201) fail(`could not create the test business (${r.status})`);
  const csrf = r.body.data.csrfToken as string; const w = (u: string, b: object) => agent.post(u).set('x-csrf-token', csrf).send(b);
  await agent.put('/api/v1/tenant/ai/settings').set('x-csrf-token', csrf).send({ enabled: true });
  for (const name of ['Alpha Co', 'Beta Co', 'Gamma Co']) await w('/api/v1/tenant/p/customer', { name });
  const a = await w('/api/v1/tenant/ai/chat', { message: 'How many customers do I have? Answer with the number.' });
  if (a.status !== 200) fail(`assistant request failed: ${a.status} ${JSON.stringify(a.body.error ?? {})}`);
  if (!a.body.data.tools.length) fail('the assistant answered without reading any data');
  if (!/\b3\b|٣|three/i.test(a.body.data.reply)) fail(`unexpected answer: ${String(a.body.data.reply).slice(0, 200)}`);
  if (!(await db.select().from(auditLogs)).some((x) => x.action === 'ai.request')) fail('no ai.request audit entry');
  ok(`assistant answered from the data (${a.body.data.tools.map((x: { name: string }) => x.name).join(', ')}), audited, cost recorded: ${a.body.data.usage.costMicros} micro-USD`);

  // 3) a suggested change stays a suggestion
  const s = await w('/api/v1/tenant/ai/chat', { message: 'Please add a new customer named Delta Co.' });
  const n = (await agent.get('/api/v1/tenant/p/customer')).body.meta.total;
  if (s.status !== 200 || n !== 3) fail(`a change was saved without confirmation (customers: ${n})`);
  ok(s.body.data.proposals.length ? 'the new customer was suggested and not saved before confirmation' : 'nothing was saved (the model did not suggest the change; check the reply wording)');
  console.log('Codela AI live check passed.');
}
main().catch((e) => { console.error(`  ✘ ${(e as Error)?.constructor?.name ?? 'Error'}: ${String((e as Error)?.message ?? e).slice(0, 300)}`); process.exit(1); });
