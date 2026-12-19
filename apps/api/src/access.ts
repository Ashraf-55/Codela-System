import { and, eq } from 'drizzle-orm';
import { memberships, rolePermissions, roles, type Db } from '@codela/db';

/** A member's active role in a business and that role's permissions (null when not an active member). One lookup for sessions, API keys and webhooks. */
export function activeRole(db: Db, userId: string, tenantId: string): { roleId: string; roleName: string; permissions: string[] } | null {
  const m = db.select({ roleId: memberships.roleId, roleName: roles.name }).from(memberships)
    .innerJoin(roles, eq(roles.id, memberships.roleId))
    .where(and(eq(memberships.userId, userId), eq(memberships.tenantId, tenantId), eq(memberships.status, 'active'))).get();
  if (!m) return null;
  return { ...m, permissions: db.select({ p: rolePermissions.permission }).from(rolePermissions).where(eq(rolePermissions.roleId, m.roleId)).all().map((r) => r.p) };
}
