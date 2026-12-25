import Anthropic from '@anthropic-ai/sdk';

/**
 * TD-4: the one language-model boundary of Codela AI. Everything else (tools, permissions, audit, cost cap) is provider-independent.
 * The real implementation is the Claude API through the official SDK; tests use FakeProvider, which implements the same interface.
 * Config comes from the environment only: ANTHROPIC_API_KEY (no key = the assistant shows "not configured"), AI_MODEL, AI_EFFORT.
 */
export type AiMessage = Anthropic.Beta.BetaMessageParam;
export type AiTool = Anthropic.Beta.BetaTool;
export type AiBlock = Anthropic.Beta.BetaContentBlock;
export interface AiUsage { inputTokens: number; outputTokens: number; cacheReadTokens: number; cacheWriteTokens: number }
export interface AiTurn { content: AiBlock[]; stopReason: string | null; usage: AiUsage; model: string }
export interface AiChatRequest { system: string; messages: AiMessage[]; tools: AiTool[]; maxTokens?: number }
export interface AiProvider { readonly name: string; readonly model: string; chat(req: AiChatRequest): Promise<AiTurn> }

export const DEFAULT_MODEL = 'claude-opus-5-5';
const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'] as const;

/** USD per million tokens [input, output] for the models this build knows; AI_PRICE_INPUT / AI_PRICE_OUTPUT override (for a model released later). */
const PRICES: Record<string, readonly [number, number]> = {
  'claude-fable-5-2': [8, 40], 'claude-opus-5-5': [4, 20], 'claude-opus-5': [5, 25], 'claude-opus-4-8': [5, 25],
  'claude-sonnet-5-5': [2, 10], 'claude-sonnet-5': [2, 10], 'claude-haiku-5-5': [0.1, 0.5],
};
/** Cost of one model call in integer micro-dollars (cache reads at a tenth of input, cache writes at 1.25x). Unknown model = the most expensive known price, so the cap errs on the safe side. */
export function costMicros(model: string, u: AiUsage, env: NodeJS.ProcessEnv = process.env): number {
  const known = PRICES[model] ?? PRICES['claude-fable-5-2'];
  const inP = Number(env.AI_PRICE_INPUT) || known[0], outP = Number(env.AI_PRICE_OUTPUT) || known[1];
  // tokens x (USD per million tokens) = micro-dollars
  return Math.ceil(u.inputTokens * inP + u.outputTokens * outP + u.cacheReadTokens * inP * 0.1 + u.cacheWriteTokens * inP * 1.25);
}

export class AnthropicProvider implements AiProvider {
  readonly name = 'anthropic';
  private client: Anthropic;
  constructor(apiKey: string, readonly model: string = DEFAULT_MODEL, private effort: (typeof EFFORTS)[number] = 'medium') {
    this.client = new Anthropic({ apiKey, timeout: 120_000, maxRetries: 2 });
  }
  async chat(req: AiChatRequest): Promise<AiTurn> {
    // Tools and the system prompt are fixed per product and role, so they are cached; the per-request question comes after them.
    const tools = req.tools.map((t, i) => (i === req.tools.length - 1 ? { ...t, cache_control: { type: 'ephemeral' as const } } : t));
    const r = await this.client.beta.messages.create({
      model: this.model, max_tokens: req.maxTokens ?? 16_000,
      system: [{ type: 'text', text: req.system, cache_control: { type: 'ephemeral' } }],
      tools, tool_choice: { type: 'auto' }, messages: req.messages,
      output_config: { effort: this.effort },
      betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default', // a safety decline is retried server-side on the recommended model
    });
    return { content: r.content, stopReason: r.stop_reason, model: r.model,
      usage: { inputTokens: r.usage.input_tokens, outputTokens: r.usage.output_tokens, cacheReadTokens: r.usage.cache_read_input_tokens ?? 0, cacheWriteTokens: r.usage.cache_creation_input_tokens ?? 0 } };
  }
}

/** The real provider when ANTHROPIC_API_KEY is set, otherwise null (the assistant then says it is not configured).
 *  AI_PROVIDER=demo (never in production) runs the offline DemoProvider, so the browser tests can exercise the whole flow without a key. */
export function providerFromEnv(env: NodeJS.ProcessEnv = process.env): AiProvider | null {
  if (env.AI_PROVIDER === 'demo' && env.NODE_ENV !== 'production') return new DemoProvider();
  if (env.AI_PROVIDER === 'openai') { // no default model: the operator names it
    const k = env.OPENAI_API_KEY?.trim(), model = env.AI_MODEL?.trim();
    return k && model ? new OpenAiCompatibleProvider(k, model, env.OPENAI_BASE_URL?.trim() || undefined) : null;
  }
  const key = env.ANTHROPIC_API_KEY?.trim(); if (!key) return null;
  const effort = (EFFORTS as readonly string[]).includes(env.AI_EFFORT ?? '') ? (env.AI_EFFORT as (typeof EFFORTS)[number]) : 'medium';
  return new AnthropicProvider(key, env.AI_MODEL?.trim() || DEFAULT_MODEL, effort);
}

/** A scripted turn for FakeProvider: text, and tool calls by name + input. */
export interface FakeStep { text?: string; tools?: { name: string; input: Record<string, unknown> }[]; usage?: Partial<AiUsage> }
/**
 * In-process provider for tests and local development without a key: replays a script. Each step is either fixed or a function of the
 * request it answers (so a test can react to what the tools returned). Every request it received is kept in `requests`.
 */
export class FakeProvider implements AiProvider {
  readonly name = 'fake';
  readonly requests: AiChatRequest[] = [];
  private i = 0;
  constructor(private script: (FakeStep | ((req: AiChatRequest) => FakeStep))[], readonly model = 'fake-model') {}
  async chat(req: AiChatRequest): Promise<AiTurn> {
    this.requests.push(structuredClone(req));
    const s = this.script[this.i++] ?? { text: 'done' }; const step = typeof s === 'function' ? s(req) : s;
    const content: AiBlock[] = [];
    if (step.text) content.push({ type: 'text', text: step.text, citations: null } as AiBlock);
    (step.tools ?? []).forEach((t, k) => content.push({ type: 'tool_use', id: `toolu_fake_${this.i}_${k}`, name: t.name, input: t.input } as AiBlock));
    return { content, stopReason: step.tools?.length ? 'tool_use' : 'end_turn', model: this.model,
      usage: { inputTokens: 1000, outputTokens: 200, cacheReadTokens: 0, cacheWriteTokens: 0, ...step.usage } };
  }
}

/**
 * Offline stand-in for local development and the browser tests (AI_PROVIDER=demo; refused in production): "add customer X" /
 * «أضف عميل X» suggests that customer, anything else reads the dashboard, then it answers from what the tool returned.
 */
export class DemoProvider implements AiProvider {
  readonly name = 'demo'; readonly model = 'demo';
  async chat(req: AiChatRequest): Promise<AiTurn> {
    const usage = { inputTokens: 100, outputTokens: 50, cacheReadTokens: 0, cacheWriteTokens: 0 };
    const first = req.messages.find((m) => m.role === 'user' && typeof m.content === 'string')?.content as string | undefined ?? '';
    const ar = /[\u0600-\u06FF]/.test(first.replace(/^\[today: [^\]]*\]\n/, ''));
    const last = req.messages.at(-1)!; const has = (n: string) => req.tools.some((t) => t.name === n);
    const reply = (text: string): AiTurn => ({ content: [{ type: 'text', text, citations: null } as AiBlock], stopReason: 'end_turn', model: this.model, usage });
    if (typeof last.content === 'string') {
      const m = /(?:add (?:a )?customer|أضف عميل(?:ًا|ا)?)\s*(?:named|اسمه)?\s*[:«"]?\s*([^»"\n]{2,80})/i.exec(last.content);
      const call = (name: string, input: Record<string, unknown>): AiTurn => ({ content: [{ type: 'tool_use', id: `toolu_demo_${req.messages.length}`, name, input } as AiBlock], stopReason: 'tool_use', model: this.model, usage });
      if (m && has('propose_create')) return call('propose_create', { entity: 'customer', data: { name: m[1].trim() } });
      if (has('dashboard')) return call('dashboard', {});
      return reply(ar ? 'لا أستطيع قراءة بيانات لهذا الحساب.' : 'I cannot read any data for this account.');
    }
    const results = (last.content as { type: string; content?: unknown; is_error?: boolean }[]).filter((b) => b.type === 'tool_result');
    const r = results[0]; let data: Record<string, unknown> = {}; try { data = JSON.parse(String(r?.content ?? '{}')); } catch { /* not JSON */ }
    if (r?.is_error) return reply(ar ? `تعذّر ذلك: ${String(data.message ?? '')}` : `That did not work: ${String(data.message ?? '')}`);
    if (data.proposalId) return reply(ar ? 'جهّزت الاقتراح بالأسفل. راجعه واضغط «تأكيد وحفظ» لحفظه.' : 'I prepared the suggestion below. Review it and press "Confirm & save" to save it.');
    const kpis = (data.kpis as { label?: string; labelAr?: string; value: number }[] | undefined) ?? [];
    return reply((ar ? 'أرقام لوحة التحكم: ' : 'Dashboard figures: ') + (kpis.slice(0, 6).map((k) => `${(ar ? k.labelAr : k.label) ?? ''}: ${k.value}`).join('، ') || (ar ? 'لا توجد أرقام بعد.' : 'none yet.')));
  }
}

type Block = { type: string; text?: string; id?: string; name?: string; input?: unknown; tool_use_id?: string; content?: unknown };
type Reply = { model?: string; choices?: { finish_reason?: string; message?: { content?: string | null; tool_calls?: { id: string; function: { name: string; arguments: string } }[] } }[];
  usage?: { prompt_tokens?: number; completion_tokens?: number; prompt_tokens_details?: { cached_tokens?: number } } };

/** The conversation in the assistant's one internal shape, translated to the chat-completions shape. */
function toMessages(req: AiChatRequest) {
  const out: Record<string, unknown>[] = [{ role: 'system', content: req.system }];
  for (const m of req.messages) {
    if (typeof m.content === 'string') { out.push({ role: m.role, content: m.content }); continue; }
    const blocks = m.content as unknown as Block[];
    const text = blocks.filter((b) => b.type === 'text').map((b) => b.text).join('\n');
    if (m.role === 'assistant') {
      const calls = blocks.filter((b) => b.type === 'tool_use').map((b) => ({ id: b.id, type: 'function', function: { name: b.name, arguments: JSON.stringify(b.input ?? {}) } }));
      out.push({ role: 'assistant', content: text || null, ...(calls.length ? { tool_calls: calls } : {}) });
    } else {
      for (const b of blocks) if (b.type === 'tool_result') out.push({ role: 'tool', tool_call_id: b.tool_use_id, content: String(b.content) });
      if (text) out.push({ role: 'user', content: text });
    }
  }
  return out;
}
const parseArgs = (s: string): unknown => { try { return JSON.parse(s || '{}'); } catch { return {}; /* the tool's schema refuses it */ } };

/** The second provider: any OpenAI-compatible chat-completions service (OpenAI, Azure-style gateways, a self-hosted model). */
export class OpenAiCompatibleProvider implements AiProvider {
  readonly name = 'openai';
  constructor(private apiKey: string, readonly model: string, private baseUrl = 'https://api.openai.com/v1', private fetchFn: typeof fetch = fetch) {}
  async chat(req: AiChatRequest): Promise<AiTurn> {
    const res = await this.fetchFn(`${this.baseUrl.replace(/\/+$/, '')}/chat/completions`, {
      method: 'POST', signal: AbortSignal.timeout(120_000),
      headers: { 'content-type': 'application/json', authorization: `Bearer ${this.apiKey}` },
      body: JSON.stringify({ model: this.model, max_completion_tokens: req.maxTokens ?? 16_000, messages: toMessages(req),
        ...(req.tools.length ? { tools: req.tools.map((t) => ({ type: 'function', function: { name: t.name, description: t.description, parameters: t.input_schema } })) } : {}) }),
    });
    if (!res.ok) throw new Error(`AI provider HTTP ${res.status}`);
    const body = (await res.json()) as Reply; const choice = body.choices?.[0];
    if (!choice?.message) throw new Error('AI provider returned no answer');
    const content: Block[] = [];
    if (choice.message.content) content.push({ type: 'text', text: choice.message.content });
    for (const c of choice.message.tool_calls ?? []) content.push({ type: 'tool_use', id: c.id, name: c.function.name, input: parseArgs(c.function.arguments) });
    const stop = choice.message.tool_calls?.length ? 'tool_use' : choice.finish_reason === 'length' ? 'max_tokens' : choice.finish_reason === 'content_filter' ? 'refusal' : 'end_turn';
    const cached = body.usage?.prompt_tokens_details?.cached_tokens ?? 0;
    return { content: content as unknown as AiBlock[], stopReason: stop, model: body.model ?? this.model,
      usage: { inputTokens: (body.usage?.prompt_tokens ?? 0) - cached, outputTokens: body.usage?.completion_tokens ?? 0, cacheReadTokens: cached, cacheWriteTokens: 0 } };
  }
}
