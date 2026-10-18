CREATE TABLE "app"."browser_tasks" (
	"id" uuid PRIMARY KEY NOT NULL,
	"household_id" uuid NOT NULL,
	"item_id" uuid NOT NULL,
	"requested_by" uuid NOT NULL,
	"state" text DEFAULT 'queued' NOT NULL,
	"result" text,
	"box_ref" text,
	"lease_until" timestamp with time zone,
	"started_at" timestamp with time zone,
	"finished_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "browser_tasks_state" CHECK ("app"."browser_tasks"."state" in ('queued', 'running', 'waiting_check', 'done', 'needs_check', 'failed'))
);
--> statement-breakpoint
ALTER TABLE "app"."browser_tasks" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "app"."school_portal_items" (
	"id" uuid PRIMARY KEY NOT NULL,
	"household_id" uuid NOT NULL,
	"child_member_id" uuid NOT NULL,
	"item_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"title" text NOT NULL,
	"subject" text,
	"due_at" timestamp with time zone,
	"status" text,
	"grade" text,
	"source_label" text NOT NULL,
	"external_id" text NOT NULL,
	"seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	"removed_at" timestamp with time zone,
	CONSTRAINT "school_portal_items_kind" CHECK ("app"."school_portal_items"."kind" in ('assignment', 'test', 'grade')),
	CONSTRAINT "school_portal_items_status" CHECK ("app"."school_portal_items"."status" is null or "app"."school_portal_items"."status" in ('due', 'late', 'done')),
	CONSTRAINT "school_portal_items_title" CHECK (length("app"."school_portal_items"."title") between 1 and 200)
);
--> statement-breakpoint
ALTER TABLE "app"."school_portal_items" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "app"."vault_activity" (
	"id" uuid PRIMARY KEY NOT NULL,
	"household_id" uuid NOT NULL,
	"item_id" uuid,
	"item_label" text,
	"member_id" uuid,
	"actor_user_id" uuid,
	"private_to" uuid,
	"action" text NOT NULL,
	"result" text NOT NULL,
	"task_id" uuid,
	"at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "vault_activity_action" CHECK ("app"."vault_activity"."action" in ('added', 'replaced', 'removed', 'paused', 'resumed', 'use_by_changed', 'used')),
	CONSTRAINT "vault_activity_result" CHECK ("app"."vault_activity"."result" in ('ok', 'started', 'failed', 'needs_check', 'refused'))
);
--> statement-breakpoint
ALTER TABLE "app"."vault_activity" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "app"."vault_checks" (
	"id" uuid PRIMARY KEY NOT NULL,
	"task_id" uuid NOT NULL,
	"item_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"state" text DEFAULT 'waiting' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"done_at" timestamp with time zone,
	CONSTRAINT "vault_checks_kind" CHECK ("app"."vault_checks"."kind" in ('singpass', 'code', 'captcha')),
	CONSTRAINT "vault_checks_state" CHECK ("app"."vault_checks"."state" in ('waiting', 'done', 'expired'))
);
--> statement-breakpoint
ALTER TABLE "app"."vault_checks" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "app"."vault_form_uses" (
	"nonce" text PRIMARY KEY NOT NULL,
	"used_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "app"."vault_form_uses" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "app"."vault_households" (
	"household_id" uuid PRIMARY KEY NOT NULL,
	"paused_at" timestamp with time zone,
	"paused_by" uuid
);
--> statement-breakpoint
ALTER TABLE "app"."vault_households" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "app"."vault_items" (
	"id" uuid PRIMARY KEY NOT NULL,
	"household_id" uuid NOT NULL,
	"member_id" uuid NOT NULL,
	"platform" text NOT NULL,
	"origin" text NOT NULL,
	"label" text NOT NULL,
	"username_hint" text,
	"secret_envelope" text,
	"added_by" uuid,
	"use_by" text DEFAULT 'parents' NOT NULL,
	"may_do" text[] DEFAULT '{read}'::text[] NOT NULL,
	"check_state" text,
	"last_used_at" timestamp with time zone,
	"last_read_ok_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "vault_items_platform" CHECK ("app"."vault_items"."platform" in ('mims', 'parents_gateway', 'other')),
	CONSTRAINT "vault_items_origin" CHECK ("app"."vault_items"."origin" ~ '^https://[a-z0-9.-]+(:[0-9]+)?$'),
	CONSTRAINT "vault_items_label" CHECK (length("app"."vault_items"."label") between 1 and 80),
	CONSTRAINT "vault_items_use_by" CHECK ("app"."vault_items"."use_by" in ('parents', 'me')),
	CONSTRAINT "vault_items_may_do" CHECK ("app"."vault_items"."may_do" <@ '{read}'::text[]),
	CONSTRAINT "vault_items_check_state" CHECK ("app"."vault_items"."check_state" is null or "app"."vault_items"."check_state" = 'needs_check')
);
--> statement-breakpoint
ALTER TABLE "app"."vault_items" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "app"."browser_tasks" ADD CONSTRAINT "browser_tasks_household_id_households_id_fk" FOREIGN KEY ("household_id") REFERENCES "app"."households"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."browser_tasks" ADD CONSTRAINT "browser_tasks_item_id_vault_items_id_fk" FOREIGN KEY ("item_id") REFERENCES "app"."vault_items"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."browser_tasks" ADD CONSTRAINT "browser_tasks_requested_by_users_id_fk" FOREIGN KEY ("requested_by") REFERENCES "app"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."school_portal_items" ADD CONSTRAINT "school_portal_items_household_id_households_id_fk" FOREIGN KEY ("household_id") REFERENCES "app"."households"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."school_portal_items" ADD CONSTRAINT "school_portal_items_child_member_id_household_members_id_fk" FOREIGN KEY ("child_member_id") REFERENCES "app"."household_members"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."school_portal_items" ADD CONSTRAINT "school_portal_items_item_id_vault_items_id_fk" FOREIGN KEY ("item_id") REFERENCES "app"."vault_items"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."vault_activity" ADD CONSTRAINT "vault_activity_household_id_households_id_fk" FOREIGN KEY ("household_id") REFERENCES "app"."households"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."vault_activity" ADD CONSTRAINT "vault_activity_member_id_household_members_id_fk" FOREIGN KEY ("member_id") REFERENCES "app"."household_members"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."vault_activity" ADD CONSTRAINT "vault_activity_actor_user_id_users_id_fk" FOREIGN KEY ("actor_user_id") REFERENCES "app"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."vault_activity" ADD CONSTRAINT "vault_activity_private_to_users_id_fk" FOREIGN KEY ("private_to") REFERENCES "app"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."vault_checks" ADD CONSTRAINT "vault_checks_task_id_browser_tasks_id_fk" FOREIGN KEY ("task_id") REFERENCES "app"."browser_tasks"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."vault_checks" ADD CONSTRAINT "vault_checks_item_id_vault_items_id_fk" FOREIGN KEY ("item_id") REFERENCES "app"."vault_items"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."vault_checks" ADD CONSTRAINT "vault_checks_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "app"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."vault_households" ADD CONSTRAINT "vault_households_household_id_households_id_fk" FOREIGN KEY ("household_id") REFERENCES "app"."households"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."vault_households" ADD CONSTRAINT "vault_households_paused_by_users_id_fk" FOREIGN KEY ("paused_by") REFERENCES "app"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."vault_items" ADD CONSTRAINT "vault_items_household_id_households_id_fk" FOREIGN KEY ("household_id") REFERENCES "app"."households"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."vault_items" ADD CONSTRAINT "vault_items_member_id_household_members_id_fk" FOREIGN KEY ("member_id") REFERENCES "app"."household_members"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."vault_items" ADD CONSTRAINT "vault_items_added_by_users_id_fk" FOREIGN KEY ("added_by") REFERENCES "app"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "browser_tasks_state_idx" ON "app"."browser_tasks" USING btree ("state","created_at");--> statement-breakpoint
CREATE INDEX "browser_tasks_item_idx" ON "app"."browser_tasks" USING btree ("item_id");--> statement-breakpoint
CREATE UNIQUE INDEX "school_portal_items_uq" ON "app"."school_portal_items" USING btree ("item_id","external_id");--> statement-breakpoint
CREATE INDEX "school_portal_items_child_idx" ON "app"."school_portal_items" USING btree ("child_member_id","due_at");--> statement-breakpoint
CREATE INDEX "vault_activity_household_idx" ON "app"."vault_activity" USING btree ("household_id","at");--> statement-breakpoint
CREATE UNIQUE INDEX "vault_activity_task_uq" ON "app"."vault_activity" USING btree ("task_id");--> statement-breakpoint
CREATE UNIQUE INDEX "vault_checks_task_uq" ON "app"."vault_checks" USING btree ("task_id");--> statement-breakpoint
CREATE UNIQUE INDEX "vault_items_login_uq" ON "app"."vault_items" USING btree ("member_id","platform","origin");--> statement-breakpoint
CREATE INDEX "vault_items_household_idx" ON "app"."vault_items" USING btree ("household_id");