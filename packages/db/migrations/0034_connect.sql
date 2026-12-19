-- CODELA 2.0 Phase 3 (Connect). Additive only: two new tables and one new nullable column; nothing dropped or rewritten.
-- Tenant API keys: only the SHA-256 of the key is stored, with a short visible prefix. Scopes are existing permission keys.
CREATE TABLE IF NOT EXISTS `api_keys` (
	`id` text PRIMARY KEY NOT NULL,
	`tenant_id` text NOT NULL REFERENCES `tenants`(`id`) ON DELETE cascade,
	`created_by` text NOT NULL REFERENCES `users`(`id`) ON DELETE cascade,
	`name` text NOT NULL,
	`prefix` text NOT NULL,
	`key_hash` text NOT NULL,
	`scopes` text NOT NULL,
	`expires_at` text,
	`revoked_at` text,
	`last_used_at` text,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')) NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS `api_keys_hash_uq` ON `api_keys` (`key_hash`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `api_keys_tenant_ix` ON `api_keys` (`tenant_id`,`created_at`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `api_keys_creator_ix` ON `api_keys` (`created_by`);
--> statement-breakpoint
-- Outbound webhook endpoints. Deliveries are rows of the existing notification_outbox (channel 'webhook'), not a second queue.
-- The signing secret is stored sealed with SECRETS_KEY (AES-256-GCM) because every delivery must be signed with it.
CREATE TABLE IF NOT EXISTS `webhook_endpoints` (
	`id` text PRIMARY KEY NOT NULL,
	`tenant_id` text NOT NULL REFERENCES `tenants`(`id`) ON DELETE cascade,
	`created_by` text NOT NULL REFERENCES `users`(`id`) ON DELETE cascade,
	`url` text NOT NULL,
	`description` text,
	`events` text NOT NULL,
	`secret` text NOT NULL,
	`status` text DEFAULT 'active' NOT NULL,
	`failure_count` integer DEFAULT 0 NOT NULL,
	`disabled_reason` text,
	`last_delivery_at` text,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')) NOT NULL,
	`updated_at` text NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `webhook_endpoints_tenant_ix` ON `webhook_endpoints` (`tenant_id`,`status`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `webhook_endpoints_creator_ix` ON `webhook_endpoints` (`created_by`);
--> statement-breakpoint
-- The HTTP status of a webhook delivery's last attempt (empty for messages).
ALTER TABLE `notification_outbox` ADD `response_status` integer;
