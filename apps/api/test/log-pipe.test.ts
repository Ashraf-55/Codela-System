import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer, type AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const freePort = () => new Promise<number>((r) => { const s = createServer().listen(0, () => { const { port } = s.address() as AddressInfo; s.close(() => r(port)); }); });

// The program that collects the logs can go away while the API runs (a restarted log shipper, a closed terminal). Writing to the
// closed pipe raises EPIPE; that used to reach the crash handler, which logs to the same pipe: the server span for ever and ate the memory.
describe('logs when nobody reads them any more', () => {
  it('a closed log pipe loses the lines, not the server', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'codela-log-')); const port = await freePort();
    const child = spawn(process.execPath, ['--import', 'tsx', 'src/server.ts'], { cwd: join(__dirname, '..'), stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, NODE_ENV: 'development', PORT: String(port), DATABASE_FILE: join(dir, 'log.db'), DATABASE_URL: '', SENTRY_DSN: '' } });
    try {
      await new Promise<void>((ok, no) => { child.stdout!.on('data', (d: Buffer) => { if (String(d).includes('"listening"')) ok(); }); child.on('exit', (c) => no(new Error(`the API stopped (${c})`))); });
      child.stdout!.destroy(); child.stderr!.destroy();
      for (let i = 0; i < 4; i++) { // each request writes a line to the closed pipe
        const r = await fetch(`http://127.0.0.1:${port}/api/v1/health`, { signal: AbortSignal.timeout(3000) }); expect(r.status).toBe(200); await new Promise((x) => setTimeout(x, 150));
      }
      expect(child.exitCode).toBeNull();
    } finally { child.kill('SIGKILL'); rmSync(dir, { recursive: true, force: true }); }
  }, 60_000);
});
