import { and, eq } from 'drizzle-orm';
import { memberships, rolePermissions, roles, users, type Db, getOne } from '@codela/db';

/** A member's active role in a business and that role's permissions (null unless both the account and the membership are active).
 *  The one lookup for sessions, API keys, webhooks and automation rules (which act with their owner's permissions). */
export async function activeRole(db: Db, userId: string, tenantId: string): Promise<{ roleId: string; roleName: string; permissions: string[] } | null> {
  const m = await getOne(db.select({ roleId: memberships.roleId, roleName: roles.name }).from(memberships)
    .innerJoin(roles, eq(roles.id, memberships.roleId)).innerJoin(users, eq(users.id, memberships.userId))
    .where(and(eq(memberships.userId, userId), eq(memberships.tenantId, tenantId), eq(memberships.status, 'active'), eq(users.status, 'active'))));
  if (!m) return null;
  return { ...m, permissions: (await db.select({ p: rolePermissions.permission }).from(rolePermissions).where(eq(rolePermissions.roleId, m.roleId))).map((r) => r.p) };
}
