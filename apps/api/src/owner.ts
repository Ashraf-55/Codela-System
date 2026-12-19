import { and, eq } from 'drizzle-orm';
import { memberships, roles, users, type Db, getOne } from '@codela/db';

/** E-mail address of the tenant owner (recipient of billing notices). */
export async function ownerEmail(db: Db, tenantId: string): Promise<string | undefined> {
  return (await getOne(db.select({ email: users.email }).from(memberships).innerJoin(users, eq(users.id, memberships.userId)).innerJoin(roles, eq(roles.id, memberships.roleId))
    .where(and(eq(memberships.tenantId, tenantId), eq(memberships.status, 'active'), eq(roles.name, 'owner')))))?.email;
}
