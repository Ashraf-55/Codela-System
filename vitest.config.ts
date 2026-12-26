import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';
export default defineConfig({
  resolve: { alias: { '@': fileURLToPath(new URL('./apps/web/src', import.meta.url)) } }, // the web app's own import alias (apps/web/tsconfig.json)
  test: { env: { BCRYPT_COST: '4' }, setupFiles: process.env.TEST_PG_URL ? ['scripts/pg-test-setup.ts'] : [], include: ['packages/*/test/**/*.test.ts', 'apps/*/test/**/*.test.ts'] } });
