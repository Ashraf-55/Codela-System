-- updatedAt was mapped onto created_at in five tables, so every edit overwrote the creation date. Give them their own column; existing rows start equal to created_at (nothing is deleted).
ALTER TABLE `records` ADD `updated_at` text DEFAULT '' NOT NULL;--> statement-breakpoint
UPDATE `records` SET `updated_at` = `created_at`;--> statement-breakpoint
CREATE INDEX `records_tenant_type_upd_ix` ON `records` (`tenant_id`,`entity_type`,`updated_at`);--> statement-breakpoint
ALTER TABLE `search_index` ADD `updated_at` text DEFAULT '' NOT NULL;--> statement-breakpoint
UPDATE `search_index` SET `updated_at` = `created_at`;--> statement-breakpoint
ALTER TABLE `tenant_sites` ADD `updated_at` text DEFAULT '' NOT NULL;--> statement-breakpoint
UPDATE `tenant_sites` SET `updated_at` = `created_at`;--> statement-breakpoint
ALTER TABLE `leads` ADD `updated_at` text DEFAULT '' NOT NULL;--> statement-breakpoint
UPDATE `leads` SET `updated_at` = `created_at`;--> statement-breakpoint
ALTER TABLE `platform_settings` ADD `updated_at` text DEFAULT '' NOT NULL;--> statement-breakpoint
UPDATE `platform_settings` SET `updated_at` = `created_at`;
