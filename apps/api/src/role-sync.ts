import { and, eq } from 'drizzle-orm';
import { rolePermissions, roles, tenants, type Db, getOne } from '@codela/db';
import { getProduct } from './products/registry';

const perms = (m: Record<string, string[]>) => Object.entries(m).flatMap(([mod, acts]) => acts.map((a) => `${mod}.${a}`));

/** Permissions a product-specific role should hold (undefined for roles that are not product-defined). Each permission once:
 *  several entities share a module, and a repeated new permission made the start-up sync insert it twice (found by the M-3 upgrade test). */
export function productRolePermissions(slug: string, role: string): string[] | undefined {
  const p = getProduct(slug); if (!p) return undefined;
  const once = (xs: string[]) => [...new Set(xs)];
  if (role === 'manager') return once(p.entities.map((e) => `${e.module}.*`));
  if (role === 'employee') return once(perms(p.employeeModules));
  const r = p.roles?.[role]; return r ? once(perms(r.modules)) : undefined;
}

/** Idempotent and additive: gives existing tenants the permissions of modules/roles added after they registered. Never removes anything. */
export async function syncRolePermissions(db: Db) {
  for (const t of await db.select().from(tenants)) {
    for (const r of await db.select().from(roles).where(eq(roles.tenantId, t.id))) {
      const want = productRolePermissions(t.productSlug, r.name); if (!want) continue;
      const have = new Set((await db.select().from(rolePermissions).where(eq(rolePermissions.roleId, r.id))).map((x) => x.permission));
      for (const p of want) if (!have.has(p)) await db.insert(rolePermissions).values({ roleId: r.id, permission: p }).onConflictDoNothing(); // another API instance starting at the same moment may add it first
    }
  }
}

/** Returns the role row of a tenant, creating it from the product definition when it is a product role that was never used before. */
export async function ensureProductRole(db: Db, tenantId: string, slug: string, name: string) {
  let role = await getOne(db.select().from(roles).where(and(eq(roles.tenantId, tenantId), eq(roles.name, name)))); if (role) return role;
  const want = getProduct(slug)?.roles?.[name] ? productRolePermissions(slug, name) : undefined; if (!want) return undefined;
  role = await getOne(db.insert(roles).values({ tenantId, name, isSystem: true }).returning());
  for (const p of want) await db.insert(rolePermissions).values({ roleId: role.id, permission: p });
  return role;
}
