-- CODELA 2.0 phase 4 (additive only: one new table). A business's own extra fields on its records. Only the definitions live here;
-- the values are stored in each record's existing JSON (records.data, key "cf_<n>"), so adding a field never needs a migration.
CREATE TABLE IF NOT EXISTS `custom_fields` (
	`id` text PRIMARY KEY NOT NULL,
	`tenant_id` text NOT NULL,
	`entity` text NOT NULL,
	`key` text NOT NULL,
	`label_ar` text NOT NULL,
	`label_en` text NOT NULL,
	`type` text NOT NULL,
	`options` text DEFAULT '[]' NOT NULL,
	`in_list` integer DEFAULT false NOT NULL,
	`hidden` integer DEFAULT false NOT NULL,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')) NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`tenant_id`) REFERENCES `tenants`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS `custom_fields_key_uq` ON `custom_fields` (`tenant_id`,`entity`,`key`);
