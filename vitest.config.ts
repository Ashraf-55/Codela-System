import { defineConfig } from 'vitest/config';
export default defineConfig({ test: { env: { BCRYPT_COST: '4' }, globalSetup: ['packages/db/test/pg-global.ts'], include: ['packages/*/test/**/*.test.ts', 'apps/*/test/**/*.test.ts'] } });
