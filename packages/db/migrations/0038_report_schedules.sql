-- CODELA 2.0 phase 4, Advanced reports (additive only: two new columns and one new table). A built report can be exported on a schedule;
-- each run keeps its figures in report_exports. Existing reports are unchanged (no schedule).
ALTER TABLE `custom_reports` ADD `schedule` text;
--> statement-breakpoint
ALTER TABLE `custom_reports` ADD `next_run_at` text;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `custom_reports_due_ix` ON `custom_reports` (`next_run_at`);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `report_exports` (
	`id` text PRIMARY KEY NOT NULL,
	`tenant_id` text NOT NULL,
	`report_id` text NOT NULL,
	`name` text NOT NULL,
	`money` integer DEFAULT false NOT NULL,
	`rows` text NOT NULL,
	`created_by` text,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')) NOT NULL,
	FOREIGN KEY (`tenant_id`) REFERENCES `tenants`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `report_exports_tenant_ix` ON `report_exports` (`tenant_id`,`created_at`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `report_exports_report_ix` ON `report_exports` (`report_id`,`created_at`);
