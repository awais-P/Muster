CREATE TYPE "public"."transition_kind" AS ENUM('advance', 'send_back', 'skip', 'complete', 'reopen', 'cancel');--> statement-breakpoint
CREATE TABLE "task_transitions" (
	"id" uuid PRIMARY KEY NOT NULL,
	"task_id" uuid NOT NULL,
	"from_stage_id" uuid,
	"to_stage_id" uuid,
	"kind" "transition_kind" NOT NULL,
	"reason" text,
	"actor_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "task_transitions_reason_required" CHECK ("task_transitions"."kind" NOT IN ('send_back', 'skip', 'cancel', 'reopen') OR "task_transitions"."reason" IS NOT NULL OR "task_transitions"."actor_id" IS NULL)
);
--> statement-breakpoint
ALTER TABLE "pipeline_stages" ADD COLUMN "skip_when_no_bugs" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "task_transitions" ADD CONSTRAINT "task_transitions_task_id_tasks_id_fk" FOREIGN KEY ("task_id") REFERENCES "public"."tasks"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_transitions" ADD CONSTRAINT "task_transitions_from_stage_id_pipeline_stages_id_fk" FOREIGN KEY ("from_stage_id") REFERENCES "public"."pipeline_stages"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_transitions" ADD CONSTRAINT "task_transitions_to_stage_id_pipeline_stages_id_fk" FOREIGN KEY ("to_stage_id") REFERENCES "public"."pipeline_stages"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_transitions" ADD CONSTRAINT "task_transitions_actor_id_memberships_id_fk" FOREIGN KEY ("actor_id") REFERENCES "public"."memberships"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "task_transitions_task_idx" ON "task_transitions" USING btree ("task_id","created_at");--> statement-breakpoint
UPDATE "pipeline_stages" SET "skip_when_no_bugs" = true WHERE "name" = 'Bug Fix';
