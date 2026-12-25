-- CODELA 2.0, feature flags (additive only: one new table). A platform operator's on / off override of one feature for one
-- business; no row means the feature's default (on).
CREATE TABLE IF NOT EXISTS `tenant_feature_flags` (
	`id` text PRIMARY KEY NOT NULL,
	`tenant_id` text NOT NULL,
	`flag` text NOT NULL,
	`enabled` integer NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`tenant_id`) REFERENCES `tenants`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS `tenant_flag_uq` ON `tenant_feature_flags` (`tenant_id`,`flag`);
