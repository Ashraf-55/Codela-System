import type { NextFunction, Request, Response } from 'express';
import { and, eq } from 'drizzle-orm';
import { getOne, tenantFeatureFlags, type Db } from '@codela/db';
import { HttpError } from './errors';

/** The features a platform operator can switch off for one business. All are on unless an override says otherwise. */
export const FEATURES = { ai: { ar: 'مساعد الذكاء الاصطناعي', en: 'AI assistant' }, automation: { ar: 'الأتمتة', en: 'Automation' }, developers: { ar: 'المطورون والتكاملات', en: 'Developers and integrations' } } as const;
export type Feature = keyof typeof FEATURES;
export const isFeature = (k: string): k is Feature => Object.prototype.hasOwnProperty.call(FEATURES, k);

export async function featureOn(db: Db, tenantId: string, feature: Feature): Promise<boolean> {
  const row = await getOne(db.select({ enabled: tenantFeatureFlags.enabled }).from(tenantFeatureFlags).where(and(eq(tenantFeatureFlags.tenantId, tenantId), eq(tenantFeatureFlags.flag, feature))));
  return row ? row.enabled : true;
}
export async function featureStates(db: Db, tenantId: string): Promise<{ key: Feature; enabled: boolean }[]> {
  const rows = await db.select().from(tenantFeatureFlags).where(eq(tenantFeatureFlags.tenantId, tenantId));
  return (Object.keys(FEATURES) as Feature[]).map((key) => ({ key, enabled: rows.find((r) => r.flag === key)?.enabled ?? true }));
}
export async function setFeature(db: Db, tenantId: string, feature: Feature, enabled: boolean): Promise<void> {
  await db.insert(tenantFeatureFlags).values({ tenantId, flag: feature, enabled, updatedAt: new Date().toISOString() })
    .onConflictDoUpdate({ target: [tenantFeatureFlags.tenantId, tenantFeatureFlags.flag], set: { enabled, updatedAt: new Date().toISOString() } });
}
/** Route guard: refuses a business that has this feature switched off. */
export const requireFeature = (db: Db, feature: Feature) => async (req: Request, _res: Response, next: NextFunction) => {
  try { if (!(await featureOn(db, req.auth!.tenantId, feature))) throw new HttpError(403, 'FEATURE_OFF', 'This feature is switched off for your business'); next(); } catch (e) { next(e); }
};
