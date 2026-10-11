CREATE TYPE "app"."people_tier" AS ENUM('household_adult', 'family', 'helper', 'friend', 'contact', 'unknown');--> statement-breakpoint
CREATE TYPE "app"."alias_type" AS ENUM('name', 'nickname', 'role');--> statement-breakpoint
CREATE TYPE "app"."entity_kind" AS ENUM('person', 'pet', 'place', 'org', 'school', 'activity');--> statement-breakpoint
CREATE TYPE "app"."fact_entity_role" AS ENUM('subject', 'object', 'mention');--> statement-breakpoint
CREATE TYPE "app"."fact_kind" AS ENUM('identity', 'relationship', 'preference', 'routine', 'goal', 'commitment', 'contact', 'health', 'standing_instruction', 'other');--> statement-breakpoint
CREATE TYPE "app"."fact_status" AS ENUM('proposed', 'inferred', 'confirmed', 'corrected', 'forgotten', 'quarantined', 'merged', 'expired');--> statement-breakpoint
CREATE TYPE "app"."sensitive_class" AS ENUM('health', 'money', 'religion', 'family_problem', 'work');--> statement-breakpoint
CREATE TYPE "app"."source_trust" AS ENUM('user_direct', 'household_adult', 'group_message', 'own_data', 'email', 'forward', 'web', 'import', 'agent_inference');--> statement-breakpoint
CREATE TYPE "app"."source_type" AS ENUM('message', 'group_message', 'email', 'event', 'import', 'user_edit', 'web', 'routine_run');--> statement-breakpoint
CREATE TYPE "app"."visibility" AS ENUM('private', 'household', 'group');--> statement-breakpoint
CREATE TABLE "app"."chat_group_members" (
	"group_id" uuid NOT NULL,
	"identity_id" uuid,
	"external_id" text NOT NULL,
	"user_id" uuid,
	"tier" "app"."people_tier" DEFAULT 'unknown' NOT NULL,
	"joined_at" timestamp with time zone NOT NULL,
	"left_at" timestamp with time zone,
	CONSTRAINT "chat_group_members_group_id_external_id_pk" PRIMARY KEY("group_id","external_id")
);
--> statement-breakpoint
ALTER TABLE "app"."chat_group_members" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "app"."chat_groups" (
	"id" uuid PRIMARY KEY NOT NULL,
	"external_id" text NOT NULL,
	"added_by" uuid,
	"confirmed_at" timestamp with time zone,
	"left_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "chat_groups_external_id_unique" UNIQUE("external_id")
);
--> statement-breakpoint
ALTER TABLE "app"."chat_groups" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "app"."entities" (
	"id" uuid PRIMARY KEY NOT NULL,
	"owner_user_id" uuid,
	"household_id" uuid,
	"group_id" uuid,
	"visibility" "app"."visibility" NOT NULL,
	"kind" "app"."entity_kind" NOT NULL,
	"display_name" text NOT NULL,
	"rift_user_id" uuid,
	"is_minor" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "entities_group_iff_group_id" CHECK (("app"."entities"."visibility" = 'group') = ("app"."entities"."group_id" is not null))
);
--> statement-breakpoint
ALTER TABLE "app"."entities" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "app"."entity_aliases" (
	"id" uuid PRIMARY KEY NOT NULL,
	"entity_id" uuid NOT NULL,
	"alias" text NOT NULL,
	"alias_type" "app"."alias_type" NOT NULL,
	"speaker_user_id" uuid,
	CONSTRAINT "entity_aliases_role_has_speaker" CHECK ("app"."entity_aliases"."alias_type" <> 'role' or "app"."entity_aliases"."speaker_user_id" is not null)
);
--> statement-breakpoint
ALTER TABLE "app"."entity_aliases" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "app"."fact_entities" (
	"fact_id" uuid NOT NULL,
	"entity_id" uuid NOT NULL,
	"role" "app"."fact_entity_role" NOT NULL,
	CONSTRAINT "fact_entities_fact_id_entity_id_role_pk" PRIMARY KEY("fact_id","entity_id","role")
);
--> statement-breakpoint
ALTER TABLE "app"."fact_entities" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "app"."memory_fact_sources" (
	"fact_id" uuid NOT NULL,
	"source_id" uuid NOT NULL,
	"evidence_quote" text NOT NULL,
	CONSTRAINT "memory_fact_sources_fact_id_source_id_pk" PRIMARY KEY("fact_id","source_id")
);
--> statement-breakpoint
ALTER TABLE "app"."memory_fact_sources" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "app"."memory_facts" (
	"id" uuid PRIMARY KEY NOT NULL,
	"owner_user_id" uuid,
	"household_id" uuid,
	"group_id" uuid,
	"visibility" "app"."visibility" NOT NULL,
	"statement" text NOT NULL,
	"statement_hash" text NOT NULL,
	"kind" "app"."fact_kind" NOT NULL,
	"sensitive_class" "app"."sensitive_class",
	"status" "app"."fact_status" NOT NULL,
	"vouched_by_user" boolean DEFAULT false NOT NULL,
	"confidence" real NOT NULL,
	"freshness" real DEFAULT 1 NOT NULL,
	"revision" integer DEFAULT 1 NOT NULL,
	"num_seen" integer DEFAULT 1 NOT NULL,
	"observed_at" timestamp with time zone NOT NULL,
	"last_seen_at" timestamp with time zone NOT NULL,
	"last_confirmed_at" timestamp with time zone,
	"valid_from" timestamp with time zone,
	"valid_to" timestamp with time zone,
	"forget_after" timestamp with time zone,
	"superseded_by" uuid,
	"primary_source_id" uuid NOT NULL,
	"embedding" vector(1024),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "memory_facts_group_iff_group_id" CHECK (("app"."memory_facts"."visibility" = 'group') = ("app"."memory_facts"."group_id" is not null)),
	CONSTRAINT "memory_facts_owner_unless_group" CHECK ("app"."memory_facts"."visibility" = 'group' or "app"."memory_facts"."owner_user_id" is not null),
	CONSTRAINT "memory_facts_household_iff_household_id" CHECK (("app"."memory_facts"."visibility" = 'household') = ("app"."memory_facts"."household_id" is not null)),
	CONSTRAINT "memory_facts_sensitive_stays_private" CHECK ("app"."memory_facts"."sensitive_class" is null or "app"."memory_facts"."visibility" = 'private'),
	CONSTRAINT "memory_facts_confidence_range" CHECK ("app"."memory_facts"."confidence" between 0 and 1)
);
--> statement-breakpoint
ALTER TABLE "app"."memory_facts" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "app"."source_refs" (
	"id" uuid PRIMARY KEY NOT NULL,
	"owner_user_id" uuid,
	"household_id" uuid,
	"group_id" uuid,
	"visibility" "app"."visibility" NOT NULL,
	"source_type" "app"."source_type" NOT NULL,
	"source_id" text NOT NULL,
	"trust" "app"."source_trust" NOT NULL,
	"observed_at" timestamp with time zone NOT NULL,
	"turn_id" uuid,
	"tainted_turn" boolean DEFAULT false NOT NULL
);
--> statement-breakpoint
ALTER TABLE "app"."source_refs" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "app"."chat_group_members" ADD CONSTRAINT "chat_group_members_group_id_chat_groups_id_fk" FOREIGN KEY ("group_id") REFERENCES "app"."chat_groups"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."chat_group_members" ADD CONSTRAINT "chat_group_members_identity_id_channel_identities_id_fk" FOREIGN KEY ("identity_id") REFERENCES "app"."channel_identities"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."chat_group_members" ADD CONSTRAINT "chat_group_members_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "app"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."chat_groups" ADD CONSTRAINT "chat_groups_added_by_users_id_fk" FOREIGN KEY ("added_by") REFERENCES "app"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."entities" ADD CONSTRAINT "entities_owner_user_id_users_id_fk" FOREIGN KEY ("owner_user_id") REFERENCES "app"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."entities" ADD CONSTRAINT "entities_household_id_households_id_fk" FOREIGN KEY ("household_id") REFERENCES "app"."households"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."entities" ADD CONSTRAINT "entities_group_id_chat_groups_id_fk" FOREIGN KEY ("group_id") REFERENCES "app"."chat_groups"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."entities" ADD CONSTRAINT "entities_rift_user_id_users_id_fk" FOREIGN KEY ("rift_user_id") REFERENCES "app"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."entity_aliases" ADD CONSTRAINT "entity_aliases_entity_id_entities_id_fk" FOREIGN KEY ("entity_id") REFERENCES "app"."entities"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."entity_aliases" ADD CONSTRAINT "entity_aliases_speaker_user_id_users_id_fk" FOREIGN KEY ("speaker_user_id") REFERENCES "app"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."fact_entities" ADD CONSTRAINT "fact_entities_fact_id_memory_facts_id_fk" FOREIGN KEY ("fact_id") REFERENCES "app"."memory_facts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."fact_entities" ADD CONSTRAINT "fact_entities_entity_id_entities_id_fk" FOREIGN KEY ("entity_id") REFERENCES "app"."entities"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."memory_fact_sources" ADD CONSTRAINT "memory_fact_sources_fact_id_memory_facts_id_fk" FOREIGN KEY ("fact_id") REFERENCES "app"."memory_facts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."memory_fact_sources" ADD CONSTRAINT "memory_fact_sources_source_id_source_refs_id_fk" FOREIGN KEY ("source_id") REFERENCES "app"."source_refs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."memory_facts" ADD CONSTRAINT "memory_facts_owner_user_id_users_id_fk" FOREIGN KEY ("owner_user_id") REFERENCES "app"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."memory_facts" ADD CONSTRAINT "memory_facts_household_id_households_id_fk" FOREIGN KEY ("household_id") REFERENCES "app"."households"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."memory_facts" ADD CONSTRAINT "memory_facts_group_id_chat_groups_id_fk" FOREIGN KEY ("group_id") REFERENCES "app"."chat_groups"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."memory_facts" ADD CONSTRAINT "memory_facts_superseded_by_memory_facts_id_fk" FOREIGN KEY ("superseded_by") REFERENCES "app"."memory_facts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."memory_facts" ADD CONSTRAINT "memory_facts_primary_source_id_source_refs_id_fk" FOREIGN KEY ("primary_source_id") REFERENCES "app"."source_refs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."source_refs" ADD CONSTRAINT "source_refs_owner_user_id_users_id_fk" FOREIGN KEY ("owner_user_id") REFERENCES "app"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."source_refs" ADD CONSTRAINT "source_refs_household_id_households_id_fk" FOREIGN KEY ("household_id") REFERENCES "app"."households"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."source_refs" ADD CONSTRAINT "source_refs_group_id_chat_groups_id_fk" FOREIGN KEY ("group_id") REFERENCES "app"."chat_groups"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "chat_group_members_user_idx" ON "app"."chat_group_members" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "entity_aliases_trgm_idx" ON "app"."entity_aliases" USING gin ("alias" gin_trgm_ops);--> statement-breakpoint
CREATE INDEX "fact_entities_entity_idx" ON "app"."fact_entities" USING btree ("entity_id");--> statement-breakpoint
CREATE UNIQUE INDEX "memory_facts_live_statement_uq" ON "app"."memory_facts" USING btree (coalesce("owner_user_id", "group_id"),"statement_hash") WHERE "app"."memory_facts"."status" in ('proposed', 'inferred', 'confirmed');--> statement-breakpoint
CREATE INDEX "memory_facts_embedding_idx" ON "app"."memory_facts" USING hnsw ("embedding" vector_cosine_ops);--> statement-breakpoint
CREATE INDEX "memory_facts_search_idx" ON "app"."memory_facts" USING gin (to_tsvector('simple', "statement"));--> statement-breakpoint
CREATE INDEX "memory_facts_owner_status_idx" ON "app"."memory_facts" USING btree ("owner_user_id","status");--> statement-breakpoint
CREATE INDEX "source_refs_owner_idx" ON "app"."source_refs" USING btree ("owner_user_id","observed_at");--> statement-breakpoint
CREATE POLICY "chat_group_members_member_read" ON "app"."chat_group_members" AS PERMISSIVE FOR SELECT TO public USING ("app"."chat_group_members"."group_id" in (select app_private.my_group_ids()));--> statement-breakpoint
CREATE POLICY "chat_groups_member_read" ON "app"."chat_groups" AS PERMISSIVE FOR SELECT TO public USING ("app"."chat_groups"."id" in (select app_private.my_group_ids()));--> statement-breakpoint
CREATE POLICY "entities_read" ON "app"."entities" AS PERMISSIVE FOR SELECT TO public USING ((
    (app_private.current_scope() = 'private' and (
      ("app"."entities"."visibility" = 'private' and "app"."entities"."owner_user_id" = app_private.current_user_id())
      or ("app"."entities"."visibility" = 'household' and "app"."entities"."household_id" in (select app_private.my_household_ids()))
    ))
    or (app_private.current_scope() = 'group' and "app"."entities"."visibility" = 'group' and "app"."entities"."group_id" = app_private.current_group_id()
      and "app"."entities"."group_id" in (select app_private.my_group_ids()))
  ));--> statement-breakpoint
CREATE POLICY "entities_insert" ON "app"."entities" AS PERMISSIVE FOR INSERT TO public WITH CHECK ((
    (app_private.current_scope() = 'private' and "app"."entities"."owner_user_id" = app_private.current_user_id() and (
      ("app"."entities"."visibility" = 'private' and "app"."entities"."household_id" is null and "app"."entities"."group_id" is null)
      or ("app"."entities"."visibility" = 'household' and "app"."entities"."group_id" is null
        and "app"."entities"."household_id" in (select app_private.my_household_ids()))
    ))
    or (app_private.current_scope() = 'group' and "app"."entities"."visibility" = 'group' and "app"."entities"."owner_user_id" is null
      and "app"."entities"."group_id" = app_private.current_group_id() and "app"."entities"."group_id" in (select app_private.my_group_ids()))
  ));--> statement-breakpoint
CREATE POLICY "entities_update" ON "app"."entities" AS PERMISSIVE FOR UPDATE TO public USING (app_private.current_scope() = 'private' and "app"."entities"."owner_user_id" = app_private.current_user_id() and (
    (app_private.current_scope() = 'private' and (
      ("app"."entities"."visibility" = 'private' and "app"."entities"."owner_user_id" = app_private.current_user_id())
      or ("app"."entities"."visibility" = 'household' and "app"."entities"."household_id" in (select app_private.my_household_ids()))
    ))
    or (app_private.current_scope() = 'group' and "app"."entities"."visibility" = 'group' and "app"."entities"."group_id" = app_private.current_group_id()
      and "app"."entities"."group_id" in (select app_private.my_group_ids()))
  )) WITH CHECK ((
    (app_private.current_scope() = 'private' and "app"."entities"."owner_user_id" = app_private.current_user_id() and (
      ("app"."entities"."visibility" = 'private' and "app"."entities"."household_id" is null and "app"."entities"."group_id" is null)
      or ("app"."entities"."visibility" = 'household' and "app"."entities"."group_id" is null
        and "app"."entities"."household_id" in (select app_private.my_household_ids()))
    ))
    or (app_private.current_scope() = 'group' and "app"."entities"."visibility" = 'group' and "app"."entities"."owner_user_id" is null
      and "app"."entities"."group_id" = app_private.current_group_id() and "app"."entities"."group_id" in (select app_private.my_group_ids()))
  ));--> statement-breakpoint
CREATE POLICY "entity_aliases_via_entity" ON "app"."entity_aliases" AS PERMISSIVE FOR ALL TO public USING (exists (select 1 from app.entities e where e.id = "app"."entity_aliases"."entity_id")) WITH CHECK (exists (select 1 from app.entities e where e.id = "app"."entity_aliases"."entity_id"));--> statement-breakpoint
CREATE POLICY "fact_entities_via_fact" ON "app"."fact_entities" AS PERMISSIVE FOR ALL TO public USING (exists (select 1 from app.memory_facts f where f.id = "app"."fact_entities"."fact_id")) WITH CHECK (exists (select 1 from app.memory_facts f where f.id = "app"."fact_entities"."fact_id")
        and exists (select 1 from app.entities e where e.id = "app"."fact_entities"."entity_id"));--> statement-breakpoint
CREATE POLICY "memory_fact_sources_via_fact" ON "app"."memory_fact_sources" AS PERMISSIVE FOR ALL TO public USING (exists (select 1 from app.memory_facts f where f.id = "app"."memory_fact_sources"."fact_id")) WITH CHECK (exists (select 1 from app.memory_facts f where f.id = "app"."memory_fact_sources"."fact_id"));--> statement-breakpoint
CREATE POLICY "memory_facts_read" ON "app"."memory_facts" AS PERMISSIVE FOR SELECT TO public USING ("app"."memory_facts"."status" not in ('forgotten', 'quarantined', 'merged') and (
    (app_private.current_scope() = 'private' and (
      ("app"."memory_facts"."visibility" = 'private' and "app"."memory_facts"."owner_user_id" = app_private.current_user_id())
      or ("app"."memory_facts"."visibility" = 'household' and "app"."memory_facts"."household_id" in (select app_private.my_household_ids()))
    ))
    or (app_private.current_scope() = 'group' and "app"."memory_facts"."visibility" = 'group' and "app"."memory_facts"."group_id" = app_private.current_group_id()
      and "app"."memory_facts"."group_id" in (select app_private.my_group_ids()) and "app"."memory_facts"."observed_at" >= app_private.group_visible_from("app"."memory_facts"."group_id"))
  ));--> statement-breakpoint
CREATE POLICY "memory_facts_insert" ON "app"."memory_facts" AS PERMISSIVE FOR INSERT TO public WITH CHECK ((
    (app_private.current_scope() = 'private' and "app"."memory_facts"."owner_user_id" = app_private.current_user_id() and (
      ("app"."memory_facts"."visibility" = 'private' and "app"."memory_facts"."household_id" is null and "app"."memory_facts"."group_id" is null)
      or ("app"."memory_facts"."visibility" = 'household' and "app"."memory_facts"."group_id" is null
        and "app"."memory_facts"."household_id" in (select app_private.my_household_ids()))
    ))
    or (app_private.current_scope() = 'group' and "app"."memory_facts"."visibility" = 'group' and "app"."memory_facts"."owner_user_id" is null
      and "app"."memory_facts"."group_id" = app_private.current_group_id() and "app"."memory_facts"."group_id" in (select app_private.my_group_ids()))
  ));--> statement-breakpoint
CREATE POLICY "memory_facts_update" ON "app"."memory_facts" AS PERMISSIVE FOR UPDATE TO public USING (app_private.current_scope() = 'private' and "app"."memory_facts"."owner_user_id" = app_private.current_user_id() and (
    (app_private.current_scope() = 'private' and (
      ("app"."memory_facts"."visibility" = 'private' and "app"."memory_facts"."owner_user_id" = app_private.current_user_id())
      or ("app"."memory_facts"."visibility" = 'household' and "app"."memory_facts"."household_id" in (select app_private.my_household_ids()))
    ))
    or (app_private.current_scope() = 'group' and "app"."memory_facts"."visibility" = 'group' and "app"."memory_facts"."group_id" = app_private.current_group_id()
      and "app"."memory_facts"."group_id" in (select app_private.my_group_ids()) and "app"."memory_facts"."observed_at" >= app_private.group_visible_from("app"."memory_facts"."group_id"))
  )) WITH CHECK ("app"."memory_facts"."status" not in ('forgotten', 'quarantined', 'merged') and (
    (app_private.current_scope() = 'private' and "app"."memory_facts"."owner_user_id" = app_private.current_user_id() and (
      ("app"."memory_facts"."visibility" = 'private' and "app"."memory_facts"."household_id" is null and "app"."memory_facts"."group_id" is null)
      or ("app"."memory_facts"."visibility" = 'household' and "app"."memory_facts"."group_id" is null
        and "app"."memory_facts"."household_id" in (select app_private.my_household_ids()))
    ))
    or (app_private.current_scope() = 'group' and "app"."memory_facts"."visibility" = 'group' and "app"."memory_facts"."owner_user_id" is null
      and "app"."memory_facts"."group_id" = app_private.current_group_id() and "app"."memory_facts"."group_id" in (select app_private.my_group_ids()))
  ));--> statement-breakpoint
CREATE POLICY "source_refs_read" ON "app"."source_refs" AS PERMISSIVE FOR SELECT TO public USING ((
    (app_private.current_scope() = 'private' and (
      ("app"."source_refs"."visibility" = 'private' and "app"."source_refs"."owner_user_id" = app_private.current_user_id())
      or ("app"."source_refs"."visibility" = 'household' and "app"."source_refs"."household_id" in (select app_private.my_household_ids()))
    ))
    or (app_private.current_scope() = 'group' and "app"."source_refs"."visibility" = 'group' and "app"."source_refs"."group_id" = app_private.current_group_id()
      and "app"."source_refs"."group_id" in (select app_private.my_group_ids()) and "app"."source_refs"."observed_at" >= app_private.group_visible_from("app"."source_refs"."group_id"))
  ));--> statement-breakpoint
CREATE POLICY "source_refs_insert" ON "app"."source_refs" AS PERMISSIVE FOR INSERT TO public WITH CHECK ((
    (app_private.current_scope() = 'private' and "app"."source_refs"."owner_user_id" = app_private.current_user_id() and (
      ("app"."source_refs"."visibility" = 'private' and "app"."source_refs"."household_id" is null and "app"."source_refs"."group_id" is null)
      or ("app"."source_refs"."visibility" = 'household' and "app"."source_refs"."group_id" is null
        and "app"."source_refs"."household_id" in (select app_private.my_household_ids()))
    ))
    or (app_private.current_scope() = 'group' and "app"."source_refs"."visibility" = 'group' and "app"."source_refs"."owner_user_id" is null
      and "app"."source_refs"."group_id" = app_private.current_group_id() and "app"."source_refs"."group_id" in (select app_private.my_group_ids()))
  ));