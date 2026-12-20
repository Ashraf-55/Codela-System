-- CODELA 2.0 phases 4-5 on PostgreSQL (additive): report_exports + custom_reports schedule columns (SQLite 0038), rate_limit_hits (SQLite 0039).
CREATE TABLE "rate_limit_hits" (
	"key" text PRIMARY KEY NOT NULL,
	"count" bigint NOT NULL,
	"reset_at" bigint NOT NULL
);
--> statement-breakpoint
CREATE TABLE "report_exports" (
	"id" text PRIMARY KEY NOT NULL,
	"tenant_id" text NOT NULL,
	"report_id" text NOT NULL,
	"name" text NOT NULL,
	"money" boolean DEFAULT false NOT NULL,
	"rows" json NOT NULL,
	"created_by" text,
	"created_at" text DEFAULT (to_char(now() at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')) NOT NULL
);
--> statement-breakpoint
ALTER TABLE "custom_reports" ADD COLUMN "schedule" json;--> statement-breakpoint
ALTER TABLE "custom_reports" ADD COLUMN "next_run_at" text;--> statement-breakpoint
ALTER TABLE "report_exports" ADD CONSTRAINT "report_exports_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "rate_limit_hits_reset_ix" ON "rate_limit_hits" USING btree ("reset_at");--> statement-breakpoint
CREATE INDEX "report_exports_tenant_ix" ON "report_exports" USING btree ("tenant_id","created_at");--> statement-breakpoint
CREATE INDEX "report_exports_report_ix" ON "report_exports" USING btree ("report_id","created_at");--> statement-breakpoint
CREATE INDEX "custom_reports_due_ix" ON "custom_reports" USING btree ("next_run_at");