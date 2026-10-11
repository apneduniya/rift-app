CREATE TYPE "app"."message_direction" AS ENUM('inbound', 'outbound');--> statement-breakpoint
CREATE TYPE "app"."outbox_status" AS ENUM('queued', 'sending', 'sent', 'failed', 'blocked');--> statement-breakpoint
CREATE TYPE "app"."reminder_status" AS ENUM('scheduled', 'sent', 'done', 'cancelled');--> statement-breakpoint
CREATE TABLE "app"."conversations" (
	"id" uuid PRIMARY KEY NOT NULL,
	"channel" "app"."channel" NOT NULL,
	"shard" integer DEFAULT 0 NOT NULL,
	"external_chat_id" text NOT NULL,
	"user_id" uuid,
	"group_id" uuid,
	"last_message_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "conversations_one_owner" CHECK (num_nonnulls("app"."conversations"."user_id", "app"."conversations"."group_id") = 1)
);
--> statement-breakpoint
ALTER TABLE "app"."conversations" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "app"."list_items" (
	"id" uuid PRIMARY KEY NOT NULL,
	"list_id" uuid NOT NULL,
	"text" text NOT NULL,
	"done" boolean DEFAULT false NOT NULL,
	"added_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "app"."list_items" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "app"."lists" (
	"id" uuid PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"household_id" uuid,
	"name" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "app"."lists" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "app"."messages" (
	"id" uuid PRIMARY KEY NOT NULL,
	"conversation_id" uuid NOT NULL,
	"direction" "app"."message_direction" NOT NULL,
	"channel_message_id" text NOT NULL,
	"sender_external_id" text,
	"sender_user_id" uuid,
	"text" text DEFAULT '' NOT NULL,
	"media" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"reply_to_channel_message_id" text,
	"forwarded" boolean DEFAULT false NOT NULL,
	"addressed_to_rift" boolean DEFAULT true NOT NULL,
	"turn_id" uuid,
	"sent_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "app"."messages" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "app"."notes" (
	"id" uuid PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"text" text NOT NULL,
	"tags" text[] DEFAULT '{}'::text[] NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "app"."notes" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "app"."outbox_messages" (
	"id" uuid PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"conversation_id" uuid NOT NULL,
	"idempotency_key" text NOT NULL,
	"payload" jsonb NOT NULL,
	"proactive" boolean DEFAULT false NOT NULL,
	"status" "app"."outbox_status" DEFAULT 'queued' NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"channel_message_id" text,
	"error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "app"."outbox_messages" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "app"."reminders" (
	"id" uuid PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"text" text NOT NULL,
	"due_at" timestamp with time zone NOT NULL,
	"time_zone" text NOT NULL,
	"recurrence" text,
	"status" "app"."reminder_status" DEFAULT 'scheduled' NOT NULL,
	"created_by_turn" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "app"."reminders" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "app"."conversations" ADD CONSTRAINT "conversations_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "app"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."conversations" ADD CONSTRAINT "conversations_group_id_chat_groups_id_fk" FOREIGN KEY ("group_id") REFERENCES "app"."chat_groups"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."list_items" ADD CONSTRAINT "list_items_list_id_lists_id_fk" FOREIGN KEY ("list_id") REFERENCES "app"."lists"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."list_items" ADD CONSTRAINT "list_items_added_by_users_id_fk" FOREIGN KEY ("added_by") REFERENCES "app"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."lists" ADD CONSTRAINT "lists_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "app"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."lists" ADD CONSTRAINT "lists_household_id_households_id_fk" FOREIGN KEY ("household_id") REFERENCES "app"."households"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."messages" ADD CONSTRAINT "messages_conversation_id_conversations_id_fk" FOREIGN KEY ("conversation_id") REFERENCES "app"."conversations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."messages" ADD CONSTRAINT "messages_sender_user_id_users_id_fk" FOREIGN KEY ("sender_user_id") REFERENCES "app"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."notes" ADD CONSTRAINT "notes_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "app"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."outbox_messages" ADD CONSTRAINT "outbox_messages_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "app"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."outbox_messages" ADD CONSTRAINT "outbox_messages_conversation_id_conversations_id_fk" FOREIGN KEY ("conversation_id") REFERENCES "app"."conversations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."reminders" ADD CONSTRAINT "reminders_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "app"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "conversations_external_uq" ON "app"."conversations" USING btree ("channel","shard","external_chat_id");--> statement-breakpoint
CREATE INDEX "list_items_list_idx" ON "app"."list_items" USING btree ("list_id");--> statement-breakpoint
CREATE UNIQUE INDEX "messages_channel_id_uq" ON "app"."messages" USING btree ("conversation_id","channel_message_id");--> statement-breakpoint
CREATE INDEX "messages_conversation_time_idx" ON "app"."messages" USING btree ("conversation_id","sent_at");--> statement-breakpoint
CREATE INDEX "notes_search_idx" ON "app"."notes" USING gin (to_tsvector('simple', "text"));--> statement-breakpoint
CREATE UNIQUE INDEX "outbox_idempotency_uq" ON "app"."outbox_messages" USING btree ("idempotency_key");--> statement-breakpoint
CREATE INDEX "outbox_status_idx" ON "app"."outbox_messages" USING btree ("status","created_at");--> statement-breakpoint
CREATE INDEX "reminders_due_idx" ON "app"."reminders" USING btree ("status","due_at");--> statement-breakpoint
CREATE POLICY "conversations_read" ON "app"."conversations" AS PERMISSIVE FOR SELECT TO public USING ("app"."conversations"."user_id" = app_private.current_user_id() or "app"."conversations"."group_id" in (select app_private.my_group_ids()));--> statement-breakpoint
CREATE POLICY "list_items_via_list" ON "app"."list_items" AS PERMISSIVE FOR ALL TO public USING (exists (select 1 from app.lists l where l.id = "app"."list_items"."list_id")) WITH CHECK (exists (select 1 from app.lists l where l.id = "app"."list_items"."list_id"));--> statement-breakpoint
CREATE POLICY "lists_read" ON "app"."lists" AS PERMISSIVE FOR SELECT TO public USING ("app"."lists"."user_id" = app_private.current_user_id() or "app"."lists"."household_id" in (select app_private.my_household_ids()));--> statement-breakpoint
CREATE POLICY "lists_owner_write" ON "app"."lists" AS PERMISSIVE FOR INSERT TO public WITH CHECK ("app"."lists"."user_id" = app_private.current_user_id()
        and ("app"."lists"."household_id" is null or "app"."lists"."household_id" in (select app_private.my_household_ids())));--> statement-breakpoint
CREATE POLICY "lists_owner_update" ON "app"."lists" AS PERMISSIVE FOR UPDATE TO public USING ("app"."lists"."user_id" = app_private.current_user_id()) WITH CHECK ("app"."lists"."user_id" = app_private.current_user_id());--> statement-breakpoint
CREATE POLICY "messages_read" ON "app"."messages" AS PERMISSIVE FOR SELECT TO public USING (exists (select 1 from app.conversations c where c.id = "app"."messages"."conversation_id"));--> statement-breakpoint
CREATE POLICY "notes_owner" ON "app"."notes" AS PERMISSIVE FOR ALL TO public USING ("app"."notes"."user_id" = app_private.current_user_id()) WITH CHECK ("app"."notes"."user_id" = app_private.current_user_id());--> statement-breakpoint
CREATE POLICY "outbox_owner_read" ON "app"."outbox_messages" AS PERMISSIVE FOR SELECT TO public USING ("app"."outbox_messages"."user_id" = app_private.current_user_id());--> statement-breakpoint
CREATE POLICY "outbox_owner_insert" ON "app"."outbox_messages" AS PERMISSIVE FOR INSERT TO public WITH CHECK ("app"."outbox_messages"."user_id" = app_private.current_user_id() and "app"."outbox_messages"."status" = 'queued'
        and exists (select 1 from app.conversations c where c.id = "app"."outbox_messages"."conversation_id"));--> statement-breakpoint
CREATE POLICY "reminders_owner" ON "app"."reminders" AS PERMISSIVE FOR ALL TO public USING ("app"."reminders"."user_id" = app_private.current_user_id()) WITH CHECK ("app"."reminders"."user_id" = app_private.current_user_id());