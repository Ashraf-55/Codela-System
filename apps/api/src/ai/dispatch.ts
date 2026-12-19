import type { Request, RequestHandler, Response } from 'express';

/** The outcome of an inner request: its status and JSON body (an error is returned as the HttpError/ZodError the route threw). */
export interface Inner { status: number; body: any; error?: unknown }
export type Dispatch = (parent: Request, method: 'GET' | 'POST' | 'PATCH', url: string, body?: unknown) => Promise<Inner>;

/**
 * TD-4: the assistant's tools ARE the existing routes. An inner request runs through the same router stack (the read-only-subscription
 * guard, `requirePermission`, the product routes' permission and own-rows scope, validation, hooks, search index and audit) as the
 * signed-in user who asked: it carries that request's `auth` (already authenticated and CSRF-checked) and nothing else from the model.
 * The tenant comes from the session, never from tool input.
 */
export function makeDispatch(stack: RequestHandler): Dispatch {
  return (parent, method, url, body) => new Promise<Inner>((resolve) => {
    const u = new URL(url, 'http://inner');
    const query: Record<string, string> = {}; u.searchParams.forEach((v, k) => { query[k] = v; });
    const req = Object.create(parent) as Request & Record<string, unknown>;
    Object.assign(req, { method, url: u.pathname + u.search, originalUrl: `/api/v1${u.pathname}${u.search}`, baseUrl: '', query, body: body ?? {}, params: {}, auth: parent.auth, _parsedUrl: undefined });
    let done = false; const finish = (r: Inner) => { if (!done) { done = true; resolve(r); } };
    const res = {
      statusCode: 200, headersSent: false, locals: {},
      status(c: number) { this.statusCode = c; return this; }, set() { return this; }, setHeader() { return this; }, getHeader() { return undefined; }, type() { return this; }, vary() { return this; },
      json(b: unknown) { finish({ status: this.statusCode, body: b }); return this; },
      send(b: unknown) { finish({ status: this.statusCode, body: typeof b === 'string' ? { text: b.slice(0, 2000) } : b }); return this; },
      end() { finish({ status: this.statusCode, body: null }); return this; },
    };
    try {
      stack(req, res as unknown as Response, (err?: unknown) => {
        if (!err) return finish({ status: 404, body: { error: { code: 'NOT_FOUND', message: 'Route not found' } } });
        const e = err as { status?: number; code?: string; message?: string; name?: string };
        finish({ status: e.name === 'ZodError' ? 400 : e.status ?? 500, body: { error: { code: e.name === 'ZodError' ? 'VALIDATION_ERROR' : e.code ?? 'INTERNAL', message: e.name === 'ZodError' ? 'Invalid input' : e.message ?? 'Error' } }, error: err });
      });
    } catch (err) { finish({ status: 500, body: { error: { code: 'INTERNAL', message: 'Internal error' } }, error: err }); }
  });
}
