import { randomUUID } from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';

/**
 * Structured logs (P1-5, S5, TD-5): one JSON line per request on stdout (PM2 / systemd collect it). The line carries the
 * time, a request id (kept from a proxy's x-request-id when it is a plain token, otherwise new, and sent back to the
 * caller), the method, the path WITHOUT its query string, the status, the duration and the tenant, and `deprecated: true`
 * when the route is a deprecated one (audit L-1: its real use is measured from these lines). Never a body, a
 * cookie, a header value, a query string or a personal detail.
 */
export type LogSink = (line: string) => void;
const stdout: LogSink = (line) => { process.stdout.write(`${line}\n`); };
// whoever reads the logs can go away (EPIPE): the lines are lost, the server is not. Unhandled, the error reached the crash handler, which logs to the same closed pipe, for ever.
for (const s of [process.stdout, process.stderr]) s.on('error', () => {});
let sink: LogSink = stdout;
/** Writes one structured line (used by the request log and the background jobs). */
export function logLine(o: Record<string, unknown>) { sink(JSON.stringify({ time: new Date().toISOString(), ...o })); }

const SANE_ID = /^[A-Za-z0-9-]{8,64}$/;
declare module 'express-serve-static-core' { interface Request { requestId?: string } }

/** `log`: where lines go (tests pass their own); `false` turns the request log off (the unit-test default). */
export function requestLog(log?: LogSink | false) {
  if (log) sink = log;
  return (req: Request, res: Response, next: NextFunction) => {
    const given = req.get('x-request-id'); const id = given && SANE_ID.test(given) ? given : randomUUID();
    req.requestId = id; res.setHeader('x-request-id', id); const start = process.hrtime.bigint();
    if (log !== false) res.on('finish', () => {
      const status = res.statusCode;
      logLine({ level: status >= 500 ? 'error' : status >= 400 ? 'warn' : 'info', msg: 'request', requestId: id, method: req.method, path: req.originalUrl.split('?')[0], status,
        ms: Math.round(Number(process.hrtime.bigint() - start) / 1e5) / 10, tenantId: req.auth?.tenantId ?? null, ...(res.locals.deprecated ? { deprecated: true } : {}) });
    });
    next();
  };
}
