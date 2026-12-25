import type { Db } from '@codela/db';
import { HttpError } from '../errors';
import { resumeAutomation } from '../products/store';
import type { productOf } from '../products/routes';
import { dueRuns, getRule, recordRunNow } from './store';

/** Runs the delayed rules that are due (scheduler). One that can no longer run is logged as cancelled, so it is not tried again. */
export async function runDueDelays(db: Db, product: typeof productOf, now = new Date().toISOString()): Promise<void> {
  for (const run of await dueRuns(db, now)) {
    const rule = await getRule(db, run.tenantId, run.ruleId);
    const ownerId = rule?.ownerId ?? '';
    try {
      await resumeAutomation({ db, tenantId: run.tenantId, userId: ownerId, product: await product(db, run.tenantId) }, db, run.id, 'timer');
    } catch (e) {
      if (e instanceof HttpError && e.status === 429) continue; // the hourly limit: try on a later tick
      await recordRunNow(db, { tenantId: run.tenantId, ruleId: run.ruleId, ownerId, entity: run.entity, recordId: run.recordId, event: run.event, status: 'cancelled', depth: 0, detail: { error: { message: e instanceof HttpError ? e.message : 'Unexpected error' } } });
    }
  }
}
