import type { Db } from '@codela/db';
import { runJob } from './jobs';
import { retryDue, type Providers } from './outbox';
import { queueAppointmentReminders, queueRenewalNotices } from './reminders';
import { queueBusinessAlerts } from './business-alerts';
import { runFleetIncidents } from './fleet-incidents';
import { runStoreHolds } from './store-holds';
import { queueLearningNotices, scrubOldLearningNotices } from './learning-notices';
import { runReportSchedules } from './products/report-schedule';
import { productOf } from './products/routes';
import { runWorkflowsDue } from './automation/engine';
import { providerFromEnv } from './ai/provider';

/** The periodic jobs. They live here, not in outbox.ts, so the outbox (infrastructure) never imports the product code that queues messages into it (audit M-1). */
export function startOutboxWorker(db: Db, providers: Providers, everyMs = 60_000) {
  let lastReminders = 0;
  // P1-6: both jobs go through runJob: each run is recorded in job_runs and never overlaps itself
  const t = setInterval(() => {
    const now = Date.now();
    if (now - lastReminders >= 3_600_000) { lastReminders = now; void runJob(db, 'outbox.reminders', async () => { await queueAppointmentReminders(db); await queueRenewalNotices(db); await queueBusinessAlerts(db); await runFleetIncidents(db); await runStoreHolds(db); await queueLearningNotices(db); await scrubOldLearningNotices(db); }); }
    void runJob(db, 'reports.scheduled', () => runReportSchedules(db, productOf)); // Advanced reports: due exports (each knows its own next time)
    void runJob(db, 'automation.workflows', () => runWorkflowsDue(db, { product: productOf, ai: providerFromEnv() })); // workflows: due delays, retries, AI steps and scheduled flows
    void runJob(db, 'outbox.retry', () => retryDue(db, providers));
  }, everyMs); t.unref(); return () => clearInterval(t);
}
