CREATE TABLE `parties` (
	`id` text PRIMARY KEY NOT NULL,
	`tenant_id` text NOT NULL,
	`name` text NOT NULL,
	`phone` text,
	`phone_norm` text,
	`email` text,
	`email_norm` text,
	`address` text,
	`address_id` text,
	`notes` text,
	`merged_into` text,
	`batch` text,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')) NOT NULL,
	`updated_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')) NOT NULL,
	FOREIGN KEY (`tenant_id`) REFERENCES `tenants`(`id`) ON UPDATE no action ON DELETE restrict
);--> statement-breakpoint
CREATE INDEX `parties_tenant_phone_ix` ON `parties` (`tenant_id`,`phone_norm`);--> statement-breakpoint
CREATE INDEX `parties_tenant_email_ix` ON `parties` (`tenant_id`,`email_norm`);--> statement-breakpoint
CREATE INDEX `parties_tenant_name_ix` ON `parties` (`tenant_id`,`name`);--> statement-breakpoint
CREATE TABLE `party_roles` (
	`id` text PRIMARY KEY NOT NULL,
	`tenant_id` text NOT NULL,
	`party_id` text NOT NULL,
	`role` text NOT NULL,
	`batch` text,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')) NOT NULL,
	FOREIGN KEY (`tenant_id`) REFERENCES `tenants`(`id`) ON UPDATE no action ON DELETE restrict,
	FOREIGN KEY (`party_id`) REFERENCES `parties`(`id`) ON UPDATE no action ON DELETE cascade
);--> statement-breakpoint
CREATE UNIQUE INDEX `party_roles_uq` ON `party_roles` (`party_id`,`role`);--> statement-breakpoint
CREATE INDEX `party_roles_tenant_ix` ON `party_roles` (`tenant_id`,`role`);--> statement-breakpoint
CREATE TABLE `party_links` (
	`id` text PRIMARY KEY NOT NULL,
	`tenant_id` text NOT NULL,
	`party_id` text NOT NULL,
	`entity_type` text NOT NULL,
	`record_id` text NOT NULL,
	`batch` text,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')) NOT NULL,
	FOREIGN KEY (`tenant_id`) REFERENCES `tenants`(`id`) ON UPDATE no action ON DELETE restrict,
	FOREIGN KEY (`party_id`) REFERENCES `parties`(`id`) ON UPDATE no action ON DELETE cascade
);--> statement-breakpoint
CREATE UNIQUE INDEX `party_links_record_uq` ON `party_links` (`tenant_id`,`entity_type`,`record_id`);--> statement-breakpoint
CREATE INDEX `party_links_party_ix` ON `party_links` (`party_id`);--> statement-breakpoint
CREATE TABLE `party_merges` (
	`id` text PRIMARY KEY NOT NULL,
	`tenant_id` text NOT NULL,
	`from_party_id` text NOT NULL,
	`into_party_id` text NOT NULL,
	`snapshot` text NOT NULL,
	`actor_id` text,
	`undone_at` text,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')) NOT NULL,
	FOREIGN KEY (`tenant_id`) REFERENCES `tenants`(`id`) ON UPDATE no action ON DELETE restrict
);--> statement-breakpoint
CREATE INDEX `party_merges_tenant_ix` ON `party_merges` (`tenant_id`,`created_at`);--> statement-breakpoint
CREATE TABLE `addresses` (
	`id` text PRIMARY KEY NOT NULL,
	`tenant_id` text NOT NULL,
	`governorate` text,
	`city` text,
	`area` text,
	`street` text,
	`landmark` text,
	`lat` text,
	`lng` text,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')) NOT NULL,
	FOREIGN KEY (`tenant_id`) REFERENCES `tenants`(`id`) ON UPDATE no action ON DELETE restrict
);--> statement-breakpoint
CREATE INDEX `addresses_tenant_ix` ON `addresses` (`tenant_id`,`governorate`,`city`);
