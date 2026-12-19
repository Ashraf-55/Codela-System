-- CODELA 2.0 phase 4 (additive only: two new tables, nothing dropped or rewritten).
-- Automation rules a business writes itself ("when X happens, do Y"). They run on the same record events as the status messages (afterSave).
CREATE TABLE IF NOT EXISTS `automation_rules` (
	`id` text PRIMARY KEY NOT NULL,
	`tenant_id` text NOT NULL,
	`name` text NOT NULL,
	`entity` text NOT NULL,
	`trigger` text NOT NULL,
	`conditions` text DEFAULT '[]' NOT NULL,
	`actions` text NOT NULL,
	`enabled` integer DEFAULT true NOT NULL,
	`owner_id` text NOT NULL,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')) NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`tenant_id`) REFERENCES `tenants`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `automation_rules_entity_ix` ON `automation_rules` (`tenant_id`,`entity`,`enabled`);
--> statement-breakpoint
-- One row per rule run (and per skipped run: loop, depth, rate limit, permission). Kept when a rule is deleted: it is the history.
CREATE TABLE IF NOT EXISTS `automation_runs` (
	`id` text PRIMARY KEY NOT NULL,
	`tenant_id` text NOT NULL,
	`rule_id` text NOT NULL,
	`entity` text NOT NULL,
	`record_id` text NOT NULL,
	`event` text NOT NULL,
	`status` text NOT NULL,
	`depth` integer DEFAULT 0 NOT NULL,
	`detail` text DEFAULT '{}' NOT NULL,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')) NOT NULL,
	FOREIGN KEY (`tenant_id`) REFERENCES `tenants`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `automation_runs_tenant_ix` ON `automation_runs` (`tenant_id`,`created_at`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `automation_runs_rule_ix` ON `automation_runs` (`rule_id`,`created_at`);
