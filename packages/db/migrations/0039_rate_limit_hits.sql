-- CODELA 2.0 phase 5, more than one API instance (additive only: one new table). Request counters of the rate limiters
-- (sign-in, public forms, the API as a whole, the assistant), shared by every instance when RATE_LIMIT_STORE=database,
-- so a limit means the same with two instances as with one. One row per limiter and client; expired rows are pruned hourly.
CREATE TABLE IF NOT EXISTS `rate_limit_hits` (
	`key` text PRIMARY KEY NOT NULL,
	`count` integer NOT NULL,
	`reset_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `rate_limit_hits_reset_ix` ON `rate_limit_hits` (`reset_at`);
