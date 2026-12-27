import { MigrationsPendingError, PreMigrationBackupError } from '@codela/db';
import { logLine } from './request-log';
import { buildApi } from './build';
import { loadEnv } from './env';
import { installCrashHandlers } from './monitoring';

loadEnv();
installCrashHandlers();
const port = Number(process.env.PORT ?? 4000);
buildApi().then(({ app, name }) => app.listen(port, () => logLine({ level: 'info', msg: 'listening', port, db: name })), (e: unknown) => {
  if (e instanceof MigrationsPendingError) { logLine({ level: 'warn', msg: `API not started yet: ${e.message}` }); process.exit(75); } // EX_TEMPFAIL: the service manager starts it again
  logLine({ level: 'fatal', msg: e instanceof PreMigrationBackupError ? `API not started: ${e.message}` : 'API not started', error: String(e instanceof Error ? e.message : e).slice(0, 300) }); process.exit(1);
});
