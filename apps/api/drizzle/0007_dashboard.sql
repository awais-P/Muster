ALTER TABLE "projects" ADD COLUMN "stuck_after_days" smallint DEFAULT 3 NOT NULL;--> statement-breakpoint
ALTER TABLE "tasks" ADD COLUMN "stage_entered_at" timestamp with time zone DEFAULT now() NOT NULL;
