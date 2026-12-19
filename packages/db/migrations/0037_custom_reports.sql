-- CODELA 2.0 phase 4 (additive only: one new table). Reports a business builds itself. Each row is a report definition of the same
-- shape as the built-in ones (entity, group by, count or sum, filter) and runs through the same report engine; `pinned` puts it on the dashboard.
CREATE TABLE IF NOT EXISTS `custom_reports` (
	`id` text PRIMARY KEY NOT NULL,
	`tenant_id` text NOT NULL,
	`name` text NOT NULL,
	`def` text NOT NULL,
	`pinned` integer DEFAULT false NOT NULL,
	`created_by` text,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')) NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`tenant_id`) REFERENCES `tenants`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `custom_reports_tenant_ix` ON `custom_reports` (`tenant_id`,`created_at`);
