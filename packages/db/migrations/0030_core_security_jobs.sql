-- Phase 12 P1 (additive only: new nullable or defaulted columns, one new table; nothing dropped or rewritten).
-- P1-4: when a session was last used (idle timeout). Sessions from before this migration count from their creation.
ALTER TABLE `sessions` ADD `last_seen_at` text;
--> statement-breakpoint
-- P1-3: the owner can require two-step sign-in from the whole team. P1-4: the owner can shorten the idle timeout (minutes; empty = 12 hours).
ALTER TABLE `tenants` ADD `require_mfa` integer DEFAULT false NOT NULL;
--> statement-breakpoint
ALTER TABLE `tenants` ADD `idle_minutes` integer;
--> statement-breakpoint
-- P1-6: one row per background job run; the "running" row is the job's lock (one per job name).
CREATE TABLE IF NOT EXISTS `job_runs` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`status` text NOT NULL,
	`started_at` text NOT NULL,
	`finished_at` text,
	`count` integer DEFAULT 0 NOT NULL,
	`error` text
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS `job_runs_running_uq` ON `job_runs` (`name`) WHERE `status` = 'running';
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `job_runs_name_ix` ON `job_runs` (`name`,`started_at`);
