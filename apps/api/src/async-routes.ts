import { createRequire } from 'node:module';

/*
 * Express 4 only catches errors a handler THROWS; a rejected promise from an async handler would never reach the error handler.
 * Database access is async (CODELA 2.0 stage 2), so route handlers and middleware are async: this makes Express treat a handler's
 * rejected promise exactly like a thrown error (next(err)), which is what Express 5 does natively. Imported once by app.ts.
 * Handlers that already catch and call next(e) themselves are unaffected.
 */
interface Layer { handle: (...a: unknown[]) => unknown; handle_request(req: unknown, res: unknown, next: (e?: unknown) => void): void; handle_error(err: unknown, req: unknown, res: unknown, next: (e?: unknown) => void): void }
const require = createRequire(import.meta.url);
const Layer = require('express/lib/router/layer.js') as { prototype: Layer & { __asyncRoutes?: boolean } };

const forward = (ret: unknown, next: (e?: unknown) => void) => {
  if (ret && typeof (ret as Promise<unknown>).then === 'function') (ret as Promise<unknown>).then(undefined, (e: unknown) => next(e ?? new Error('Rejected promise')));
};

if (!Layer.prototype.__asyncRoutes) {
  Layer.prototype.__asyncRoutes = true;
  Layer.prototype.handle_request = function handle(this: Layer, req, res, next) {
    const fn = this.handle;
    if (fn.length > 3) return next();
    try { forward(fn(req, res, next), next); } catch (err) { next(err); }
  };
  Layer.prototype.handle_error = function handleError(this: Layer, error, req, res, next) {
    const fn = this.handle;
    if (fn.length !== 4) return next(error);
    try { forward(fn(error, req, res, next), next); } catch (err) { next(err); }
  };
}
