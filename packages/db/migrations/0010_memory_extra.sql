CREATE TYPE "app"."episode_kind" AS ENUM('conversation', 'routine_run', 'group_window', 'task', 'monthly_rollup');--> statement-breakpoint
CREATE TYPE "app"."procedure_origin" AS ENUM('user_stated', 'offer_accepted');--> statement-breakpoint
CREATE TYPE "app"."procedure_status" AS ENUM('active', 'paused', 'retired');--> statement-breakpoint
CREATE TYPE "app"."review_kind" AS ENUM('proposed_batch', 'conflict', 'stale', 'entity_merge', 'procedure_offer', 'quarantine_notice');--> statement-breakpoint
CREATE TYPE "app"."review_status" AS ENUM('queued', 'asked', 'answered', 'expired', 'declined');--> statement-breakpoint
CREATE TABLE "app"."episode_facts" (
	"episode_id" uuid NOT NULL,
	"fact_id" uuid NOT NULL,
	CONSTRAINT "episode_facts_episode_id_fact_id_pk" PRIMARY KEY("episode_id","fact_id")
);
--> statement-breakpoint
ALTER TABLE "app"."episode_facts" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "app"."episodes" (
	"id" uuid PRIMARY KEY NOT NULL,
	"owner_user_id" uuid,
	"household_id" uuid,
	"group_id" uuid,
	"visibility" "app"."visibility" NOT NULL,
	"kind" "app"."episode_kind" NOT NULL,
	"title" text,
	"summary" text,
	"started_at" timestamp with time zone NOT NULL,
	"ended_at" timestamp with time zone NOT NULL,
	"observed_at" timestamp with time zone NOT NULL,
	"embedding" vector(1024),
	"dirty" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "episodes_group_iff_group_id" CHECK (("app"."episodes"."visibility" = 'group') = ("app"."episodes"."group_id" is not null))
);
--> statement-breakpoint
ALTER TABLE "app"."episodes" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "app"."memory_review_items" (
	"id" uuid PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"kind" "app"."review_kind" NOT NULL,
	"fact_ids" uuid[] DEFAULT '{}'::uuid[] NOT NULL,
	"payload" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"priority" integer DEFAULT 0 NOT NULL,
	"status" "app"."review_status" DEFAULT 'queued' NOT NULL,
	"asked_at" timestamp with time zone,
	"expires_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "memory_review_batch_size" CHECK ("app"."memory_review_items"."kind" <> 'proposed_batch' or cardinality("app"."memory_review_items"."fact_ids") between 1 and 5)
);
--> statement-breakpoint
ALTER TABLE "app"."memory_review_items" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "app"."procedures" (
	"id" uuid PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"applies_to" text NOT NULL,
	"instruction" text NOT NULL,
	"status" "app"."procedure_status" DEFAULT 'active' NOT NULL,
	"origin" "app"."procedure_origin" NOT NULL,
	"source_fact_id" uuid,
	"times_applied" integer DEFAULT 0 NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "procedures_short" CHECK (length("app"."procedures"."instruction") <= 300)
);
--> statement-breakpoint
ALTER TABLE "app"."procedures" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "app"."profile_versions" (
	"id" uuid PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"scope" text NOT NULL,
	"blocks" jsonb NOT NULL,
	"token_count" integer NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"mirrored_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "app"."profile_versions" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "app"."turn_memory_use" (
	"turn_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"fact_id" uuid,
	"procedure_id" uuid,
	"episode_id" uuid,
	"rank" integer NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "turn_memory_use_one_target" CHECK (num_nonnulls("app"."turn_memory_use"."fact_id", "app"."turn_memory_use"."procedure_id", "app"."turn_memory_use"."episode_id") = 1)
);
--> statement-breakpoint
ALTER TABLE "app"."turn_memory_use" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "app"."episode_facts" ADD CONSTRAINT "episode_facts_episode_id_episodes_id_fk" FOREIGN KEY ("episode_id") REFERENCES "app"."episodes"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."episode_facts" ADD CONSTRAINT "episode_facts_fact_id_memory_facts_id_fk" FOREIGN KEY ("fact_id") REFERENCES "app"."memory_facts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."episodes" ADD CONSTRAINT "episodes_owner_user_id_users_id_fk" FOREIGN KEY ("owner_user_id") REFERENCES "app"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."episodes" ADD CONSTRAINT "episodes_household_id_households_id_fk" FOREIGN KEY ("household_id") REFERENCES "app"."households"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."episodes" ADD CONSTRAINT "episodes_group_id_chat_groups_id_fk" FOREIGN KEY ("group_id") REFERENCES "app"."chat_groups"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."memory_review_items" ADD CONSTRAINT "memory_review_items_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "app"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."procedures" ADD CONSTRAINT "procedures_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "app"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."procedures" ADD CONSTRAINT "procedures_source_fact_id_memory_facts_id_fk" FOREIGN KEY ("source_fact_id") REFERENCES "app"."memory_facts"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."profile_versions" ADD CONSTRAINT "profile_versions_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "app"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."turn_memory_use" ADD CONSTRAINT "turn_memory_use_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "app"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."turn_memory_use" ADD CONSTRAINT "turn_memory_use_fact_id_memory_facts_id_fk" FOREIGN KEY ("fact_id") REFERENCES "app"."memory_facts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."turn_memory_use" ADD CONSTRAINT "turn_memory_use_procedure_id_procedures_id_fk" FOREIGN KEY ("procedure_id") REFERENCES "app"."procedures"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."turn_memory_use" ADD CONSTRAINT "turn_memory_use_episode_id_episodes_id_fk" FOREIGN KEY ("episode_id") REFERENCES "app"."episodes"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "episodes_owner_time_idx" ON "app"."episodes" USING btree ("owner_user_id","started_at");--> statement-breakpoint
CREATE INDEX "episodes_embedding_idx" ON "app"."episodes" USING hnsw ("embedding" vector_cosine_ops);--> statement-breakpoint
CREATE INDEX "memory_review_user_status_idx" ON "app"."memory_review_items" USING btree ("user_id","status");--> statement-breakpoint
CREATE INDEX "profile_versions_user_scope_idx" ON "app"."profile_versions" USING btree ("user_id","scope","created_at");--> statement-breakpoint
CREATE INDEX "turn_memory_use_turn_idx" ON "app"."turn_memory_use" USING btree ("turn_id");--> statement-breakpoint
CREATE POLICY "episode_facts_via_episode" ON "app"."episode_facts" AS PERMISSIVE FOR ALL TO public USING (exists (select 1 from app.episodes e where e.id = "app"."episode_facts"."episode_id")) WITH CHECK (exists (select 1 from app.episodes e where e.id = "app"."episode_facts"."episode_id"));--> statement-breakpoint
CREATE POLICY "episodes_read" ON "app"."episodes" AS PERMISSIVE FOR SELECT TO public USING ((
    (app_private.current_scope() = 'private' and (
      ("app"."episodes"."visibility" = 'private' and "app"."episodes"."owner_user_id" = app_private.current_user_id())
      or ("app"."episodes"."visibility" = 'household' and "app"."episodes"."household_id" in (select app_private.my_household_ids()))
    ))
    or (app_private.current_scope() = 'group' and "app"."episodes"."visibility" = 'group' and "app"."episodes"."group_id" = app_private.current_group_id()
      and "app"."episodes"."group_id" in (select app_private.my_group_ids()) and "app"."episodes"."observed_at" >= app_private.group_visible_from("app"."episodes"."group_id"))
  ));--> statement-breakpoint
CREATE POLICY "episodes_insert" ON "app"."episodes" AS PERMISSIVE FOR INSERT TO public WITH CHECK ((
    (app_private.current_scope() = 'private' and "app"."episodes"."owner_user_id" = app_private.current_user_id() and (
      ("app"."episodes"."visibility" = 'private' and "app"."episodes"."household_id" is null and "app"."episodes"."group_id" is null)
      or ("app"."episodes"."visibility" = 'household' and "app"."episodes"."group_id" is null
        and "app"."episodes"."household_id" in (select app_private.my_household_ids()))
    ))
    or (app_private.current_scope() = 'group' and "app"."episodes"."visibility" = 'group' and "app"."episodes"."owner_user_id" is null
      and "app"."episodes"."group_id" = app_private.current_group_id() and "app"."episodes"."group_id" in (select app_private.my_group_ids()))
  ));--> statement-breakpoint
CREATE POLICY "memory_review_owner" ON "app"."memory_review_items" AS PERMISSIVE FOR ALL TO public USING ("app"."memory_review_items"."user_id" = app_private.current_user_id()) WITH CHECK ("app"."memory_review_items"."user_id" = app_private.current_user_id());--> statement-breakpoint
CREATE POLICY "procedures_owner" ON "app"."procedures" AS PERMISSIVE FOR ALL TO public USING ("app"."procedures"."user_id" = app_private.current_user_id()) WITH CHECK ("app"."procedures"."user_id" = app_private.current_user_id());--> statement-breakpoint
CREATE POLICY "profile_versions_owner" ON "app"."profile_versions" AS PERMISSIVE FOR ALL TO public USING ("app"."profile_versions"."user_id" = app_private.current_user_id()) WITH CHECK ("app"."profile_versions"."user_id" = app_private.current_user_id());--> statement-breakpoint
CREATE POLICY "turn_memory_use_owner" ON "app"."turn_memory_use" AS PERMISSIVE FOR ALL TO public USING ("app"."turn_memory_use"."user_id" = app_private.current_user_id()) WITH CHECK ("app"."turn_memory_use"."user_id" = app_private.current_user_id());