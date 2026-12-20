-- CODELA 2.0 Automation Studio (additive only: three nullable/defaulted columns and three new tables). A rule with steps is a workflow;
-- existing rules have no steps and keep running their actions exactly as before.
ALTER TABLE `automation_rules` ADD `steps` text;
--> statement-breakpoint
ALTER TABLE `automation_rules` ADD `version` integer DEFAULT 1 NOT NULL;
--> statement-breakpoint
ALTER TABLE `automation_rules` ADD `next_run_at` text;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `automation_rules_due_ix` ON `automation_rules` (`next_run_at`);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `automation_rule_versions` (
	`id` text PRIMARY KEY NOT NULL,
	`tenant_id` text NOT NULL,
	`rule_id` text NOT NULL,
	`version` integer NOT NULL,
	`def` text NOT NULL,
	`created_by` text,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')) NOT NULL,
	FOREIGN KEY (`tenant_id`) REFERENCES `tenants`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS `automation_rule_versions_uq` ON `automation_rule_versions` (`tenant_id`,`rule_id`,`version`);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `automation_instances` (
	`id` text PRIMARY KEY NOT NULL,
	`tenant_id` text NOT NULL,
	`rule_id` text NOT NULL,
	`version` integer NOT NULL,
	`entity` text NOT NULL,
	`record_id` text NOT NULL,
	`event_key` text NOT NULL,
	`status` text NOT NULL,
	`cursor` text,
	`owner_id` text NOT NULL,
	`context` text DEFAULT '{}' NOT NULL,
	`wake_at` text,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')) NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`tenant_id`) REFERENCES `tenants`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS `automation_instances_event_uq` ON `automation_instances` (`tenant_id`,`rule_id`,`event_key`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `automation_instances_due_ix` ON `automation_instances` (`status`,`wake_at`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `automation_instances_rule_ix` ON `automation_instances` (`rule_id`,`created_at`);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `automation_step_logs` (
	`id` text PRIMARY KEY NOT NULL,
	`tenant_id` text NOT NULL,
	`instance_id` text NOT NULL,
	`step_id` text NOT NULL,
	`type` text NOT NULL,
	`status` text NOT NULL,
	`detail` text DEFAULT '{}' NOT NULL,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')) NOT NULL,
	FOREIGN KEY (`tenant_id`) REFERENCES `tenants`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `automation_step_logs_instance_ix` ON `automation_step_logs` (`tenant_id`,`instance_id`,`created_at`);
