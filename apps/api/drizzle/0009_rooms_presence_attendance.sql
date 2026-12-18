CREATE TYPE "public"."clock_out_reason" AS ENUM('manual', 'auto_day_end', 'supervisor');--> statement-breakpoint
CREATE TYPE "public"."leave_reason" AS ENUM('left', 'disconnected', 'removed', 'room_locked', 'day_end');--> statement-breakpoint
CREATE TYPE "public"."room_access" AS ENUM('open', 'restricted', 'private');--> statement-breakpoint
CREATE TYPE "public"."room_kind" AS ENUM('team', 'project', 'meeting', 'social');--> statement-breakpoint
CREATE TYPE "public"."room_role" AS ENUM('host', 'member');--> statement-breakpoint
CREATE TABLE "holidays" (
	"id" uuid PRIMARY KEY NOT NULL,
	"org_id" uuid NOT NULL,
	"holiday_date" date NOT NULL,
	"name" varchar(80) NOT NULL
);
--> statement-breakpoint
CREATE TABLE "room_attendance" (
	"id" uuid PRIMARY KEY NOT NULL,
	"org_id" uuid NOT NULL,
	"room_id" uuid NOT NULL,
	"membership_id" uuid NOT NULL,
	"joined_at" timestamp with time zone DEFAULT now() NOT NULL,
	"left_at" timestamp with time zone,
	"leave_reason" "leave_reason",
	"duration_seconds" integer GENERATED ALWAYS AS ((extract(epoch from (left_at - joined_at)))::integer) STORED,
	"client" varchar(20),
	CONSTRAINT "room_attendance_order" CHECK ("room_attendance"."left_at" IS NULL OR "room_attendance"."left_at" >= "room_attendance"."joined_at")
);
--> statement-breakpoint
CREATE TABLE "room_members" (
	"room_id" uuid NOT NULL,
	"membership_id" uuid NOT NULL,
	"role" "room_role" DEFAULT 'member' NOT NULL,
	"added_by" uuid,
	"added_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "room_members_room_id_membership_id_pk" PRIMARY KEY("room_id","membership_id")
);
--> statement-breakpoint
CREATE TABLE "room_messages" (
	"id" uuid PRIMARY KEY NOT NULL,
	"room_id" uuid NOT NULL,
	"author_id" uuid,
	"parent_id" uuid,
	"body" text NOT NULL,
	"is_announcement" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"edited_at" timestamp with time zone,
	"deleted_at" timestamp with time zone,
	CONSTRAINT "room_messages_body_len" CHECK (char_length("room_messages"."body") BETWEEN 1 AND 4000)
);
--> statement-breakpoint
CREATE TABLE "rooms" (
	"id" uuid PRIMARY KEY NOT NULL,
	"org_id" uuid NOT NULL,
	"team_id" uuid,
	"name" varchar(80) NOT NULL,
	"description" text,
	"kind" "room_kind" DEFAULT 'team' NOT NULL,
	"access" "room_access" DEFAULT 'open' NOT NULL,
	"min_role" "member_role",
	"is_locked" boolean DEFAULT false NOT NULL,
	"max_participants" smallint,
	"is_archived" boolean DEFAULT false NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "work_breaks" (
	"id" uuid PRIMARY KEY NOT NULL,
	"work_session_id" uuid NOT NULL,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"ended_at" timestamp with time zone,
	"reason" varchar(80),
	CONSTRAINT "work_breaks_order" CHECK ("work_breaks"."ended_at" IS NULL OR "work_breaks"."ended_at" >= "work_breaks"."started_at")
);
--> statement-breakpoint
CREATE TABLE "work_sessions" (
	"id" uuid PRIMARY KEY NOT NULL,
	"org_id" uuid NOT NULL,
	"membership_id" uuid NOT NULL,
	"work_date" date NOT NULL,
	"clock_in_at" timestamp with time zone DEFAULT now() NOT NULL,
	"clock_out_at" timestamp with time zone,
	"clock_out_reason" "clock_out_reason",
	"late_minutes" smallint DEFAULT 0 NOT NULL,
	"early_leave_minutes" smallint DEFAULT 0 NOT NULL,
	"needs_review" boolean DEFAULT false NOT NULL,
	CONSTRAINT "work_sessions_order" CHECK ("work_sessions"."clock_out_at" IS NULL OR "work_sessions"."clock_out_at" >= "work_sessions"."clock_in_at")
);
--> statement-breakpoint
ALTER TABLE "holidays" ADD CONSTRAINT "holidays_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "room_attendance" ADD CONSTRAINT "room_attendance_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "room_attendance" ADD CONSTRAINT "room_attendance_room_id_rooms_id_fk" FOREIGN KEY ("room_id") REFERENCES "public"."rooms"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "room_attendance" ADD CONSTRAINT "room_attendance_membership_id_memberships_id_fk" FOREIGN KEY ("membership_id") REFERENCES "public"."memberships"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "room_members" ADD CONSTRAINT "room_members_room_id_rooms_id_fk" FOREIGN KEY ("room_id") REFERENCES "public"."rooms"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "room_members" ADD CONSTRAINT "room_members_membership_id_memberships_id_fk" FOREIGN KEY ("membership_id") REFERENCES "public"."memberships"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "room_members" ADD CONSTRAINT "room_members_added_by_memberships_id_fk" FOREIGN KEY ("added_by") REFERENCES "public"."memberships"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "room_messages" ADD CONSTRAINT "room_messages_room_id_rooms_id_fk" FOREIGN KEY ("room_id") REFERENCES "public"."rooms"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "room_messages" ADD CONSTRAINT "room_messages_author_id_memberships_id_fk" FOREIGN KEY ("author_id") REFERENCES "public"."memberships"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "room_messages" ADD CONSTRAINT "room_messages_parent_id_room_messages_id_fk" FOREIGN KEY ("parent_id") REFERENCES "public"."room_messages"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rooms" ADD CONSTRAINT "rooms_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rooms" ADD CONSTRAINT "rooms_team_id_teams_id_fk" FOREIGN KEY ("team_id") REFERENCES "public"."teams"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rooms" ADD CONSTRAINT "rooms_created_by_memberships_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."memberships"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "work_breaks" ADD CONSTRAINT "work_breaks_work_session_id_work_sessions_id_fk" FOREIGN KEY ("work_session_id") REFERENCES "public"."work_sessions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "work_sessions" ADD CONSTRAINT "work_sessions_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "work_sessions" ADD CONSTRAINT "work_sessions_membership_id_memberships_id_fk" FOREIGN KEY ("membership_id") REFERENCES "public"."memberships"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "holidays_org_date_uq" ON "holidays" USING btree ("org_id","holiday_date");--> statement-breakpoint
CREATE UNIQUE INDEX "room_attendance_one_open_uq" ON "room_attendance" USING btree ("membership_id") WHERE "room_attendance"."left_at" IS NULL;--> statement-breakpoint
CREATE INDEX "room_attendance_room_idx" ON "room_attendance" USING btree ("room_id","joined_at");--> statement-breakpoint
CREATE INDEX "room_attendance_member_idx" ON "room_attendance" USING btree ("membership_id","joined_at");--> statement-breakpoint
CREATE INDEX "room_members_member_idx" ON "room_members" USING btree ("membership_id");--> statement-breakpoint
CREATE INDEX "room_messages_room_idx" ON "room_messages" USING btree ("room_id","created_at");--> statement-breakpoint
CREATE INDEX "room_messages_parent_idx" ON "room_messages" USING btree ("parent_id");--> statement-breakpoint
CREATE UNIQUE INDEX "rooms_org_name_uq" ON "rooms" USING btree ("org_id",lower("name"));--> statement-breakpoint
CREATE INDEX "rooms_org_idx" ON "rooms" USING btree ("org_id","is_archived");--> statement-breakpoint
CREATE UNIQUE INDEX "work_breaks_one_open_uq" ON "work_breaks" USING btree ("work_session_id") WHERE "work_breaks"."ended_at" IS NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "work_sessions_one_open_uq" ON "work_sessions" USING btree ("membership_id") WHERE "work_sessions"."clock_out_at" IS NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "work_sessions_member_date_uq" ON "work_sessions" USING btree ("membership_id","work_date");--> statement-breakpoint
CREATE INDEX "work_sessions_org_date_idx" ON "work_sessions" USING btree ("org_id","work_date");