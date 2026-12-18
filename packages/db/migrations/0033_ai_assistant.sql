-- CODELA 2.0 Phase 2 (Codela AI). Additive only: three new tables, nothing changed or dropped.
-- Per business: AI on/off (off until the owner turns it on), its own monthly cap (empty = the platform default), and the separate medical-data consent.
CREATE TABLE IF NOT EXISTS `ai_settings` (
	`tenant_id` text PRIMARY KEY NOT NULL,
	`enabled` integer DEFAULT false NOT NULL,
	`monthly_budget_micros` integer,
	`medical_consent_at` text,
	`medical_consent_by` text,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`tenant_id`) REFERENCES `tenants`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
-- Tokens and cost (integer micro-dollars, no floats) per business per calendar month: the cost cap reads this row.
CREATE TABLE IF NOT EXISTS `ai_usage` (
	`id` text PRIMARY KEY NOT NULL,
	`tenant_id` text NOT NULL,
	`month` text NOT NULL,
	`requests` integer DEFAULT 0 NOT NULL,
	`input_tokens` integer DEFAULT 0 NOT NULL,
	`output_tokens` integer DEFAULT 0 NOT NULL,
	`cost_micros` integer DEFAULT 0 NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`tenant_id`) REFERENCES `tenants`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS `ai_usage_tenant_month_uq` ON `ai_usage` (`tenant_id`,`month`);
--> statement-breakpoint
-- A change the assistant suggested. It is never applied by the model: only the same user confirming it runs it, through the normal create/update route.
CREATE TABLE IF NOT EXISTS `ai_proposals` (
	`id` text PRIMARY KEY NOT NULL,
	`tenant_id` text NOT NULL,
	`user_id` text NOT NULL,
	`kind` text NOT NULL,
	`entity` text NOT NULL,
	`record_id` text,
	`data` text NOT NULL,
	`status` text DEFAULT 'pending' NOT NULL,
	`result_id` text,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')) NOT NULL,
	`decided_at` text,
	FOREIGN KEY (`tenant_id`) REFERENCES `tenants`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `ai_proposals_tenant_ix` ON `ai_proposals` (`tenant_id`,`user_id`,`status`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `ai_proposals_user_ix` ON `ai_proposals` (`user_id`);
