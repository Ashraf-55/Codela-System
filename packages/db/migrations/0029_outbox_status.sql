-- P0-4: the outbox worker picks due messages by status, oldest first. Additive only.
CREATE INDEX IF NOT EXISTS `outbox_status_ix` ON `notification_outbox` (`status`,`created_at`);
