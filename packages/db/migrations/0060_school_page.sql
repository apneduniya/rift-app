CREATE TYPE "app"."school_item_kind" AS ENUM('assignment', 'test', 'form', 'announcement', 'grade', 'event');--> statement-breakpoint
CREATE TYPE "app"."school_item_status" AS ENUM('due', 'late', 'done');--> statement-breakpoint
CREATE TYPE "app"."school_source_kind" AS ENUM('calendar', 'mail', 'chat');--> statement-breakpoint
ALTER TYPE "app"."live_page_kind" ADD VALUE 'school';--> statement-breakpoint
CREATE TABLE "app"."school_feeds" (
	"id" uuid PRIMARY KEY NOT NULL,
	"household_id" uuid NOT NULL,
	"child_member_id" uuid NOT NULL,
	"url_envelope" text NOT NULL,
	"url_hash" text NOT NULL,
	"host" text NOT NULL,
	"added_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_ok_at" timestamp with time zone,
	"last_error_at" timestamp with time zone,
	"last_error" text,
	CONSTRAINT "school_feeds_host" CHECK (length("app"."school_feeds"."host") between 1 and 253)
);
--> statement-breakpoint
ALTER TABLE "app"."school_feeds" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "app"."school_items" (
	"id" uuid PRIMARY KEY NOT NULL,
	"household_id" uuid NOT NULL,
	"child_member_id" uuid NOT NULL,
	"kind" "app"."school_item_kind" NOT NULL,
	"title" text NOT NULL,
	"subject" text,
	"due_at" timestamp with time zone,
	"all_day" boolean DEFAULT false NOT NULL,
	"status" "app"."school_item_status",
	"grade" text,
	"sign_in" text,
	"source_kind" "app"."school_source_kind" NOT NULL,
	"source_id" uuid,
	"source_label" text NOT NULL,
	"source_link" text,
	"source_user_id" uuid,
	"external_id" text NOT NULL,
	"first_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	"changed_at" timestamp with time zone DEFAULT now() NOT NULL,
	"seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	"removed_at" timestamp with time zone,
	CONSTRAINT "school_items_title" CHECK (length("app"."school_items"."title") between 1 and 200)
);
--> statement-breakpoint
ALTER TABLE "app"."school_items" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "app"."school_mail_seen" (
	"id" uuid PRIMARY KEY NOT NULL,
	"household_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"toolkit" text NOT NULL,
	"account" text NOT NULL,
	"message_id" text NOT NULL,
	"turn_id" uuid,
	"ref" text,
	"label" text NOT NULL,
	"link" text,
	"received_at" timestamp with time zone,
	"status" text DEFAULT 'pending' NOT NULL,
	"attempts" integer DEFAULT 1 NOT NULL,
	"taken_at" timestamp with time zone DEFAULT now(),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "school_mail_seen_status" CHECK ("app"."school_mail_seen"."status" in ('pending', 'done'))
);
--> statement-breakpoint
ALTER TABLE "app"."school_mail_seen" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "app"."school_feeds" ADD CONSTRAINT "school_feeds_household_id_households_id_fk" FOREIGN KEY ("household_id") REFERENCES "app"."households"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."school_feeds" ADD CONSTRAINT "school_feeds_child_member_id_household_members_id_fk" FOREIGN KEY ("child_member_id") REFERENCES "app"."household_members"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."school_feeds" ADD CONSTRAINT "school_feeds_added_by_users_id_fk" FOREIGN KEY ("added_by") REFERENCES "app"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."school_items" ADD CONSTRAINT "school_items_household_id_households_id_fk" FOREIGN KEY ("household_id") REFERENCES "app"."households"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."school_items" ADD CONSTRAINT "school_items_child_member_id_household_members_id_fk" FOREIGN KEY ("child_member_id") REFERENCES "app"."household_members"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."school_items" ADD CONSTRAINT "school_items_source_user_id_users_id_fk" FOREIGN KEY ("source_user_id") REFERENCES "app"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."school_mail_seen" ADD CONSTRAINT "school_mail_seen_household_id_households_id_fk" FOREIGN KEY ("household_id") REFERENCES "app"."households"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."school_mail_seen" ADD CONSTRAINT "school_mail_seen_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "app"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "school_feeds_url_uq" ON "app"."school_feeds" USING btree ("child_member_id","url_hash");--> statement-breakpoint
CREATE INDEX "school_feeds_household_idx" ON "app"."school_feeds" USING btree ("household_id");--> statement-breakpoint
CREATE UNIQUE INDEX "school_items_source_uq" ON "app"."school_items" USING btree ("child_member_id","source_kind","external_id");--> statement-breakpoint
CREATE INDEX "school_items_child_idx" ON "app"."school_items" USING btree ("child_member_id","due_at");--> statement-breakpoint
CREATE INDEX "school_items_household_idx" ON "app"."school_items" USING btree ("household_id");--> statement-breakpoint
CREATE UNIQUE INDEX "school_mail_seen_uq" ON "app"."school_mail_seen" USING btree ("user_id","toolkit","account","message_id");--> statement-breakpoint
CREATE INDEX "school_mail_seen_turn_idx" ON "app"."school_mail_seen" USING btree ("turn_id");