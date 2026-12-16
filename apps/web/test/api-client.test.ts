import { afterEach, describe, expect, it, vi } from 'vitest';
import { api, ApiError } from '../src/lib/api';

// A 200 whose JSON body cannot be read (Firefox aborts the read when the page navigates away mid-response)
// must not come back as a "success" with no data: callers do r.data.map(...) and the page crashed (sweep, Firefox, /app).
const res = (status: number, body: string, type = 'application/json') => new Response(body, { status, headers: { 'content-type': type } });

describe('api() client', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('returns the parsed body on success', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => res(200, '{"data":[1,2]}')));
    expect((await api<number[]>('/x')).data).toEqual([1, 2]);
  });

  it('a JSON response whose body cannot be read is an error, not empty data', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => res(200, '{"data":[1,')));
    const err = await api('/tenant/announcements').catch((e) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect(err.code).toBe('BAD_RESPONSE');
  });

  it('a non-JSON success keeps the old behaviour (empty object)', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => res(200, 'ok', 'text/plain')));
    expect(await api('/x')).toEqual({});
  });
});
