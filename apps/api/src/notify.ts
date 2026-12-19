import { notifications, type Db } from '@codela/db';
export async function notifyTenant(db: Db, tenantId: string, type: string, title: string, body = '', userId: string | null = null) {
  await db.insert(notifications).values({ tenantId, userId, type, title, body });
}
