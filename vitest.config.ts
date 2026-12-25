import { defineConfig } from 'vitest/config';
export default defineConfig({ test: { env: { BCRYPT_COST: '4' }, setupFiles: process.env.TEST_PG_URL ? ['scripts/pg-test-setup.ts'] : [], include: ['packages/*/test/**/*.test.ts', 'apps/*/test/**/*.test.ts'] } });
