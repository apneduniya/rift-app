CREATE TYPE "app"."week_handover_status" AS ENUM('asked', 'accepted', 'declined', 'expired');--> statement-breakpoint
CREATE TYPE "app"."week_handover_sync" AS ENUM('none', 'pending', 'moving', 'done', 'failed');--> statement-breakpoint
CREATE TYPE "app"."live_page_kind" AS ENUM('week');--> statement-breakpoint
CREATE TABLE "app"."live_pages" (
	"household_id" uuid NOT NULL,
	"kind" "app"."live_page_kind" NOT NULL,
	"revision" bigint DEFAULT 0 NOT NULL,
	"refreshed_at" timestamp with time zone,
	"refresh_requested_at" timestamp with time zone,
	"refresh_claimed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "live_pages_household_id_kind_pk" PRIMARY KEY("household_id","kind")
);
--> statement-breakpoint
ALTER TABLE "app"."live_pages" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "app"."week_handovers" (
	"id" uuid PRIMARY KEY NOT NULL,
	"household_id" uuid NOT NULL,
	"item_id" uuid NOT NULL,
	"from_member_id" uuid,
	"to_member_id" uuid NOT NULL,
	"asked_by" uuid,
	"status" "app"."week_handover_status" DEFAULT 'asked' NOT NULL,
	"sync" "app"."week_handover_sync" DEFAULT 'none' NOT NULL,
	"sync_claimed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"answered_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "app"."week_handovers" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "app"."week_items" (
	"id" uuid PRIMARY KEY NOT NULL,
	"household_id" uuid NOT NULL,
	"source_user_id" uuid NOT NULL,
	"toolkit" text NOT NULL,
	"account" text NOT NULL,
	"external_id" text NOT NULL,
	"title" text,
	"location" text,
	"starts_at" timestamp with time zone NOT NULL,
	"ends_at" timestamp with time zone NOT NULL,
	"all_day" boolean DEFAULT false NOT NULL,
	"owner_member_id" uuid,
	"previous_owner_member_id" uuid,
	"owner_changed_at" timestamp with time zone,
	"otie_source" text,
	"first_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	"changed_at" timestamp with time zone DEFAULT now() NOT NULL,
	"seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	"removed_at" timestamp with time zone,
	CONSTRAINT "week_items_time" CHECK ("app"."week_items"."ends_at" >= "app"."week_items"."starts_at")
);
--> statement-breakpoint
ALTER TABLE "app"."week_items" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "app"."week_otie_events" (
	"user_id" uuid NOT NULL,
	"toolkit" text NOT NULL,
	"account" text NOT NULL,
	"external_id" text NOT NULL,
	"source" text NOT NULL,
	"owner_member_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "week_otie_events_user_id_toolkit_account_external_id_pk" PRIMARY KEY("user_id","toolkit","account","external_id"),
	CONSTRAINT "week_otie_events_source" CHECK (length("app"."week_otie_events"."source") between 1 and 80)
);
--> statement-breakpoint
ALTER TABLE "app"."week_otie_events" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "app"."week_sources" (
	"id" uuid PRIMARY KEY NOT NULL,
	"household_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"toolkit" text NOT NULL,
	"account" text NOT NULL,
	"last_ok_at" timestamp with time zone,
	"last_error_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "app"."week_sources" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "app"."week_suppressed" (
	"household_id" uuid NOT NULL,
	"source_user_id" uuid NOT NULL,
	"toolkit" text NOT NULL,
	"account" text NOT NULL,
	"external_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "week_suppressed_household_id_source_user_id_toolkit_account_external_id_pk" PRIMARY KEY("household_id","source_user_id","toolkit","account","external_id")
);
--> statement-breakpoint
ALTER TABLE "app"."week_suppressed" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "app"."week_views" (
	"user_id" uuid PRIMARY KEY NOT NULL,
	"household_id" uuid NOT NULL,
	"seen_at" timestamp with time zone NOT NULL,
	"previous_seen_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "app"."week_views" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "app"."live_pages" ADD CONSTRAINT "live_pages_household_id_households_id_fk" FOREIGN KEY ("household_id") REFERENCES "app"."households"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."week_handovers" ADD CONSTRAINT "week_handovers_household_id_households_id_fk" FOREIGN KEY ("household_id") REFERENCES "app"."households"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."week_handovers" ADD CONSTRAINT "week_handovers_item_id_week_items_id_fk" FOREIGN KEY ("item_id") REFERENCES "app"."week_items"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."week_handovers" ADD CONSTRAINT "week_handovers_from_member_id_household_members_id_fk" FOREIGN KEY ("from_member_id") REFERENCES "app"."household_members"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."week_handovers" ADD CONSTRAINT "week_handovers_to_member_id_household_members_id_fk" FOREIGN KEY ("to_member_id") REFERENCES "app"."household_members"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."week_handovers" ADD CONSTRAINT "week_handovers_asked_by_users_id_fk" FOREIGN KEY ("asked_by") REFERENCES "app"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."week_items" ADD CONSTRAINT "week_items_household_id_households_id_fk" FOREIGN KEY ("household_id") REFERENCES "app"."households"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."week_items" ADD CONSTRAINT "week_items_source_user_id_users_id_fk" FOREIGN KEY ("source_user_id") REFERENCES "app"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."week_items" ADD CONSTRAINT "week_items_owner_member_id_household_members_id_fk" FOREIGN KEY ("owner_member_id") REFERENCES "app"."household_members"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."week_items" ADD CONSTRAINT "week_items_previous_owner_member_id_household_members_id_fk" FOREIGN KEY ("previous_owner_member_id") REFERENCES "app"."household_members"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."week_otie_events" ADD CONSTRAINT "week_otie_events_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "app"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."week_otie_events" ADD CONSTRAINT "week_otie_events_owner_member_id_household_members_id_fk" FOREIGN KEY ("owner_member_id") REFERENCES "app"."household_members"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."week_sources" ADD CONSTRAINT "week_sources_household_id_households_id_fk" FOREIGN KEY ("household_id") REFERENCES "app"."households"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."week_sources" ADD CONSTRAINT "week_sources_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "app"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."week_suppressed" ADD CONSTRAINT "week_suppressed_household_id_households_id_fk" FOREIGN KEY ("household_id") REFERENCES "app"."households"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."week_suppressed" ADD CONSTRAINT "week_suppressed_source_user_id_users_id_fk" FOREIGN KEY ("source_user_id") REFERENCES "app"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."week_views" ADD CONSTRAINT "week_views_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "app"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."week_views" ADD CONSTRAINT "week_views_household_id_households_id_fk" FOREIGN KEY ("household_id") REFERENCES "app"."households"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "week_handovers_to_idx" ON "app"."week_handovers" USING btree ("to_member_id","status","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "week_handovers_one_open_uq" ON "app"."week_handovers" USING btree ("item_id") WHERE "app"."week_handovers"."status" = 'asked';--> statement-breakpoint
CREATE UNIQUE INDEX "week_items_source_uq" ON "app"."week_items" USING btree ("household_id","source_user_id","toolkit","account","external_id");--> statement-breakpoint
CREATE INDEX "week_items_household_time_idx" ON "app"."week_items" USING btree ("household_id","starts_at");--> statement-breakpoint
CREATE UNIQUE INDEX "week_sources_uq" ON "app"."week_sources" USING btree ("household_id","user_id","toolkit","account");