import { dropTestDatabases } from '../src/client.pg';

// Vitest on PostgreSQL (DATABASE_URL=postgres://…): every createDb() in a test is its own database; they are dropped after the run.
export default function setup() {
  const url = process.env.DATABASE_URL ?? '';
  if (!/^postgres(ql)?:/.test(url)) return undefined;
  return async () => { await dropTestDatabases(url); };
}
