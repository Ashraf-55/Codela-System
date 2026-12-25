import { beforeEach, describe, expect, it } from 'vitest';
import { createDb, seedPlatform } from '@codela/db';
import { createApp } from '../src/app';
import { AGENTS } from '../src/ai/agents';
import { FakeProvider, OpenAiCompatibleProvider, providerFromEnv, type AiProvider } from '../src/ai/provider';
import { PRODUCTS } from '../src/products/registry';
import { tenantClient, type TC } from './_helpers';

let fake = new FakeProvider([]);
const provider: AiProvider = { name: 'fake', model: 'fake-model', chat: (r) => fake.chat(r) };
let app: ReturnType<typeof createApp>; let o: TC;
const put = (body: object) => o.agent.put('/api/v1/tenant/ai/settings').set('x-csrf-token', o.csrf).send(body);
const ask = (agent?: string) => o.agent.post('/api/v1/tenant/ai/chat').set('x-csrf-token', o.csrf).send({ message: 'hi', ...(agent ? { agent } : {}) });

beforeEach(async () => {
  const db = createDb(':memory:'); seedPlatform(db);
  app = createApp({ db, aiProvider: provider, secureCookies: false, authRateLimitMax: 1000, publicFormRateLimitMax: 1000, globalRateLimitMax: 1_000_000, rootDomain: 'codela.test' });
  o = await tenantClient(app, 'agents', 'business'); await put({ enabled: true });
});

describe('Codela AI agents', () => {
  it('every entity and use case an agent names exists in some product (no dead scope)', () => {
    const keys = new Set(Object.values(PRODUCTS).flatMap((p) => p.entities.map((e) => e.key)));
    expect(AGENTS.flatMap((a) => a.entities ?? []).filter((k) => !keys.has(k))).toEqual([]);
  });
  it('an agent sees only its own record kinds; a request for another is refused', async () => {
    fake = new FakeProvider([{ tools: [{ name: 'list_records', input: { entity: 'invoice' } }] }, { text: 'ok' }]);
    const r = await ask('hr'); expect(r.status).toBe(200);
    expect(r.body.data.tools).toEqual([{ name: 'list_records', ok: false, code: 'INVALID_INPUT' }]);
    const tools = fake.requests[0].tools; const list = JSON.stringify(tools.find((t) => t.name === 'list_records')!.input_schema);
    expect(list).toContain('"employee"'); expect(list).not.toContain('"invoice"');
    expect(tools.map((t) => t.name)).not.toContain('dashboard');
  });
  it('can be switched off and on; sector agents belong to their product only', async () => {
    const ids = (await o.agent.get('/api/v1/tenant/ai/status')).body.data.agents.map((a: { id: string }) => a.id);
    expect(ids).toEqual(expect.arrayContaining(['finance', 'sales', 'marketing', 'hr', 'inventory', 'operations'])); expect(ids).not.toContain('medical');
    expect((await ask('medical')).status).toBe(404);
    expect((await put({ disabledAgents: ['finance'] })).status).toBe(200);
    fake = new FakeProvider([{ text: 'x' }]);
    const off = await ask('finance'); expect(off.status).toBe(403); expect(off.body.error.code).toBe('AI_AGENT_OFF'); expect(fake.requests).toHaveLength(0);
    await put({ disabledAgents: [] }); expect((await ask('finance')).status).toBe(200);
  });
});

describe('OpenAI-compatible provider', () => {
  it('needs both a key and a model', () => {
    expect(providerFromEnv({ AI_PROVIDER: 'openai', OPENAI_API_KEY: 'k' })).toBeNull();
    expect(providerFromEnv({ AI_PROVIDER: 'openai', OPENAI_API_KEY: 'k', AI_MODEL: 'm' })!.name).toBe('openai');
  });
  it('translates tool calls, tool results and usage', async () => {
    let sent: { messages: { role: string }[] } | undefined;
    const fetchFn = (async (_u: unknown, init: RequestInit) => { sent = JSON.parse(String(init.body)); return new Response(JSON.stringify({
      choices: [{ finish_reason: 'tool_calls', message: { content: null, tool_calls: [{ id: 'c2', function: { name: 'search', arguments: '{"query":"ali"}' } }] } }],
      usage: { prompt_tokens: 100, completion_tokens: 7, prompt_tokens_details: { cached_tokens: 40 } } })); }) as typeof fetch;
    const t = await new OpenAiCompatibleProvider('k', 'm', 'https://x.test/v1', fetchFn).chat({ system: 's', tools: [], messages: [
      { role: 'user', content: 'q' },
      { role: 'assistant', content: [{ type: 'tool_use', id: 'c1', name: 'dashboard', input: {} }] },
      { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'c1', content: '{}' }] }] });
    expect(sent!.messages.map((m) => m.role)).toEqual(['system', 'user', 'assistant', 'tool']);
    expect(t).toMatchObject({ stopReason: 'tool_use', usage: { inputTokens: 60, outputTokens: 7, cacheReadTokens: 40 } });
    expect(t.content[0]).toMatchObject({ type: 'tool_use', name: 'search', input: { query: 'ali' } });
  });
});
