CREATE TYPE "public"."bug_attribution" AS ENUM('pending', 'confirmed', 'disputed', 'none');--> statement-breakpoint
CREATE TYPE "public"."bug_close_reason" AS ENUM('fixed', 'cannot_reproduce', 'wont_fix', 'duplicate');--> statement-breakpoint
CREATE TYPE "public"."bug_severity" AS ENUM('low', 'medium', 'high', 'critical');--> statement-breakpoint
CREATE TYPE "public"."bug_status" AS ENUM('open', 'in_progress', 'fixed', 'verified', 'reopened', 'closed');--> statement-breakpoint
CREATE TABLE "bug_reports" (
	"id" uuid PRIMARY KEY NOT NULL,
	"org_id" uuid NOT NULL,
	"task_id" uuid NOT NULL,
	"number" integer NOT NULL,
	"title" varchar(200) NOT NULL,
	"description" text,
	"steps" text,
	"severity" "bug_severity" DEFAULT 'medium' NOT NULL,
	"status" "bug_status" DEFAULT 'open' NOT NULL,
	"close_reason" "bug_close_reason",
	"duplicate_of_id" uuid,
	"found_in_stage_id" uuid,
	"raised_by" uuid,
	"assigned_to" uuid,
	"responsible_id" uuid,
	"attribution" "bug_attribution" DEFAULT 'pending' NOT NULL,
	"attribution_note" text,
	"reopen_count" smallint DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"resolved_at" timestamp with time zone,
	"verified_at" timestamp with time zone,
	"closed_at" timestamp with time zone,
	CONSTRAINT "bug_reports_close_reason" CHECK (("bug_reports"."status" = 'closed') = ("bug_reports"."close_reason" IS NOT NULL)),
	CONSTRAINT "bug_reports_duplicate" CHECK ("bug_reports"."close_reason" IS DISTINCT FROM 'duplicate' OR "bug_reports"."duplicate_of_id" IS NOT NULL)
);
--> statement-breakpoint
ALTER TABLE "organizations" ADD COLUMN "next_bug_number" integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE "bug_reports" ADD CONSTRAINT "bug_reports_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bug_reports" ADD CONSTRAINT "bug_reports_task_id_tasks_id_fk" FOREIGN KEY ("task_id") REFERENCES "public"."tasks"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bug_reports" ADD CONSTRAINT "bug_reports_duplicate_of_id_bug_reports_id_fk" FOREIGN KEY ("duplicate_of_id") REFERENCES "public"."bug_reports"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bug_reports" ADD CONSTRAINT "bug_reports_found_in_stage_id_pipeline_stages_id_fk" FOREIGN KEY ("found_in_stage_id") REFERENCES "public"."pipeline_stages"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bug_reports" ADD CONSTRAINT "bug_reports_raised_by_memberships_id_fk" FOREIGN KEY ("raised_by") REFERENCES "public"."memberships"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bug_reports" ADD CONSTRAINT "bug_reports_assigned_to_memberships_id_fk" FOREIGN KEY ("assigned_to") REFERENCES "public"."memberships"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bug_reports" ADD CONSTRAINT "bug_reports_responsible_id_memberships_id_fk" FOREIGN KEY ("responsible_id") REFERENCES "public"."memberships"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "bug_reports_org_number_uq" ON "bug_reports" USING btree ("org_id","number");--> statement-breakpoint
CREATE INDEX "bug_reports_task_status_idx" ON "bug_reports" USING btree ("task_id","status");--> statement-breakpoint
CREATE INDEX "bug_reports_org_status_idx" ON "bug_reports" USING btree ("org_id","status");--> statement-breakpoint
CREATE INDEX "bug_reports_assigned_idx" ON "bug_reports" USING btree ("assigned_to","status");