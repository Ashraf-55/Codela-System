import { isUniqueViolation } from '@codela/db';
import { ZodError } from 'zod';
import { createPlatformStaff } from './platform-admin';
import { closeDatabase, openDatabase } from './database';
import { loadEnv } from './env';

// Usage (PowerShell):  $env:ADMIN_EMAIL="you@codela.tech"; $env:ADMIN_PASSWORD="<strong password>"; npm run create-admin
// Usage (bash):        ADMIN_EMAIL=you@codela.tech ADMIN_PASSWORD='<strong password>' npm run create-admin
// Optional: ADMIN_NAME (default "Super Admin"). Passwords are bcrypt-hashed by createPlatformStaff; nothing is hardcoded or logged.
// Optional: ADMIN_TOTP_SECRET (base32, 16-64 characters): enrolls two-step sign-in now (automation and tests). Without it the
// admin is asked to turn it on at first sign-in, before anything else: platform staff must use it (P1-3).
function fail(msg: string): never { console.error(`[create-admin] ${msg}`); process.exit(1); }

async function main() {
  loadEnv();
  const email = process.env.ADMIN_EMAIL?.trim(), password = process.env.ADMIN_PASSWORD;
  if (!email || !password) fail('Set the ADMIN_EMAIL and ADMIN_PASSWORD environment variables (no credentials are hardcoded).');
  const { db } = await openDatabase({ migrate: true });
  try {
    const s = await createPlatformStaff(db, { email, password, name: process.env.ADMIN_NAME?.trim() || 'Super Admin', role: 'super_admin', department: 'management' }, { totpSecret: process.env.ADMIN_TOTP_SECRET?.trim() || undefined });
    console.log(`Created super admin ${s.email}${process.env.ADMIN_TOTP_SECRET ? ' (two-step sign-in enrolled)' : ' (turn on two-step sign-in at first sign-in)'}`);
    await closeDatabase(db);
  } catch (e) {
    if (e instanceof ZodError) fail(`Invalid input: ${e.issues.map((i) => `${i.path.join('.') || 'input'}: ${i.message}`).join('; ')}`);
    if (isUniqueViolation(e)) fail(`An account with the email ${email.toLowerCase()} already exists; nothing was changed.`);
    fail(String((e as Error)?.message ?? e));
  }
}
main().catch((e) => fail(String((e as Error)?.message ?? e)));
