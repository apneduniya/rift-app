CREATE TYPE "app"."profile_candidate_status" AS ENUM('proposed', 'confirmed', 'removed');--> statement-breakpoint
CREATE TYPE "app"."profile_kind" AS ENUM('child', 'partner', 'helper', 'school', 'platform', 'work', 'regular_event', 'key_contact', 'upcoming_date');--> statement-breakpoint
CREATE TYPE "app"."profile_scan_status" AS ENUM('queued', 'reading', 'extracting', 'ready', 'failed');--> statement-breakpoint
CREATE TABLE "app"."profile_candidate_sources" (
	"candidate_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"account" text NOT NULL,
	"source_type" text NOT NULL,
	"source_id" text NOT NULL,
	"observed_at" timestamp with time zone,
	"quote" text,
	CONSTRAINT "profile_candidate_sources_candidate_id_source_type_source_id_pk" PRIMARY KEY("candidate_id","source_type","source_id"),
	CONSTRAINT "profile_candidate_sources_type" CHECK ("app"."profile_candidate_sources"."source_type" in ('mail', 'event'))
);
--> statement-breakpoint
ALTER TABLE "app"."profile_candidate_sources" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "app"."profile_candidates" (
	"id" uuid PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"scan_id" uuid NOT NULL,
	"kind" "app"."profile_kind" NOT NULL,
	"key" text NOT NULL,
	"details" jsonb NOT NULL,
	"status" "app"."profile_candidate_status" DEFAULT 'proposed' NOT NULL,
	"saved_at" timestamp with time zone,
	"member_id" uuid,
	"fact_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "app"."profile_candidates" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "app"."profile_scans" (
	"id" uuid PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"status" "app"."profile_scan_status" DEFAULT 'queued' NOT NULL,
	"claimed_at" timestamp with time zone,
	"started_at" timestamp with time zone,
	"finished_at" timestamp with time zone,
	"mails_read" integer DEFAULT 0 NOT NULL,
	"events_read" integer DEFAULT 0 NOT NULL,
	"accounts_read" integer DEFAULT 0 NOT NULL,
	"error" text,
	"refs" jsonb,
	"turn_id" uuid,
	"saved_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "profile_scans_counts" CHECK ("app"."profile_scans"."mails_read" >= 0 and "app"."profile_scans"."events_read" >= 0)
);
--> statement-breakpoint
ALTER TABLE "app"."profile_scans" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "app"."profile_candidate_sources" ADD CONSTRAINT "profile_candidate_sources_candidate_id_profile_candidates_id_fk" FOREIGN KEY ("candidate_id") REFERENCES "app"."profile_candidates"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."profile_candidate_sources" ADD CONSTRAINT "profile_candidate_sources_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "app"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."profile_candidates" ADD CONSTRAINT "profile_candidates_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "app"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."profile_candidates" ADD CONSTRAINT "profile_candidates_scan_id_profile_scans_id_fk" FOREIGN KEY ("scan_id") REFERENCES "app"."profile_scans"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."profile_candidates" ADD CONSTRAINT "profile_candidates_member_id_household_members_id_fk" FOREIGN KEY ("member_id") REFERENCES "app"."household_members"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."profile_candidates" ADD CONSTRAINT "profile_candidates_fact_id_memory_facts_id_fk" FOREIGN KEY ("fact_id") REFERENCES "app"."memory_facts"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."profile_scans" ADD CONSTRAINT "profile_scans_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "app"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "profile_candidate_sources_account_idx" ON "app"."profile_candidate_sources" USING btree ("user_id","account");--> statement-breakpoint
CREATE UNIQUE INDEX "profile_candidates_scan_key_uq" ON "app"."profile_candidates" USING btree ("scan_id","key");--> statement-breakpoint
CREATE INDEX "profile_candidates_user_idx" ON "app"."profile_candidates" USING btree ("user_id","status");--> statement-breakpoint
CREATE UNIQUE INDEX "profile_scans_one_open_uq" ON "app"."profile_scans" USING btree ("user_id") WHERE "app"."profile_scans"."status" in ('queued', 'reading', 'extracting');--> statement-breakpoint
CREATE INDEX "profile_scans_queued_idx" ON "app"."profile_scans" USING btree ("created_at") WHERE "app"."profile_scans"."status" = 'queued';--> statement-breakpoint
CREATE INDEX "profile_scans_user_idx" ON "app"."profile_scans" USING btree ("user_id","created_at");--> statement-breakpoint
CREATE POLICY "owner_all" ON "app"."profile_candidate_sources" AS PERMISSIVE FOR ALL TO public USING ("app"."profile_candidate_sources"."user_id" = app_private.current_user_id()) WITH CHECK ("app"."profile_candidate_sources"."user_id" = app_private.current_user_id() and exists (select 1 from app.profile_candidates c where c.id = "app"."profile_candidate_sources"."candidate_id"));--> statement-breakpoint
CREATE POLICY "owner_all" ON "app"."profile_candidates" AS PERMISSIVE FOR ALL TO public USING ("app"."profile_candidates"."user_id" = app_private.current_user_id()) WITH CHECK ("app"."profile_candidates"."user_id" = app_private.current_user_id() and exists (select 1 from app.profile_scans s where s.id = "app"."profile_candidates"."scan_id"));--> statement-breakpoint
CREATE POLICY "owner_all" ON "app"."profile_scans" AS PERMISSIVE FOR ALL TO public USING ("app"."profile_scans"."user_id" = app_private.current_user_id()) WITH CHECK ("app"."profile_scans"."user_id" = app_private.current_user_id());