/* eslint-disable @typescript-eslint/no-require-imports -- a plain Node script (CommonJS), run with node directly */
// The job-role scenarios now live in e2e/tests/scenarios.spec.ts (Playwright, one copy). This keeps the old command working:
//   node scripts/scenarios.cjs [outDir]          Business roles (employee, manager, accountant); ONLY=employee|manager|accountant runs one
//   SUITE=fleet node scripts/scenarios.cjs       Fleet roles, in order, on a fresh demo seed
// Needs the e2e package once: cd e2e && npm install && npx playwright install chromium
const { spawnSync } = require('child_process'); const path = require('path');
const grep = process.env.SUITE === 'fleet' ? 'Fleet roles' : process.env.ONLY ? `Business roles .*${{ employee: 'employee', manager: 'department manager', accountant: 'accountant' }[process.env.ONLY] ?? process.env.ONLY}` : 'Business roles';
const args = ['playwright', 'test', 'tests/scenarios.spec.ts', '--project=chromium', '-g', grep, ...(process.argv[2] ? [`--output=${path.resolve(process.argv[2])}`] : [])];
const r = spawnSync('npx', args, { cwd: path.join(__dirname, '..', 'e2e'), stdio: 'inherit', shell: process.platform === 'win32' });
process.exit(r.status ?? 1);
