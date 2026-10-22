CREATE TABLE "app"."own_wa_auth" (
	"session_id" uuid NOT NULL,
	"key" text NOT NULL,
	"value_ct" text NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "own_wa_auth_session_id_key_pk" PRIMARY KEY("session_id","key")
);
--> statement-breakpoint
ALTER TABLE "app"."own_wa_auth" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "app"."own_wa_chats" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"user_id" uuid NOT NULL,
	"jid" text NOT NULL,
	"name" text NOT NULL,
	"size" integer,
	"picked" boolean DEFAULT false NOT NULL,
	"picked_at" timestamp with time zone,
	"disconnected_at" timestamp with time zone,
	"cursor_at" timestamp with time zone,
	"cursor_id" text,
	"gap_from" timestamp with time zone,
	"gap_to" timestamp with time zone,
	"listed_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "own_wa_chats_group" CHECK ("app"."own_wa_chats"."jid" like '%@g.us')
);
--> statement-breakpoint
ALTER TABLE "app"."own_wa_chats" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "app"."own_wa_links" (
	"user_id" uuid PRIMARY KEY NOT NULL,
	"session_id" uuid NOT NULL,
	"lock_no" integer GENERATED ALWAYS AS IDENTITY (sequence name "app"."own_wa_links_lock_no_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"status" text NOT NULL,
	"method" text NOT NULL,
	"pairing_qr" text,
	"pairing_code" text,
	"pairing_expires_at" timestamp with time zone,
	"requested_at" timestamp with time zone DEFAULT now() NOT NULL,
	"linked_at" timestamp with time zone,
	"ended_at" timestamp with time zone,
	"end_reason" text,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "own_wa_links_session_id_unique" UNIQUE("session_id"),
	CONSTRAINT "own_wa_links_status" CHECK ("app"."own_wa_links"."status" in ('pairing', 'linked', 'ended')),
	CONSTRAINT "own_wa_links_method" CHECK ("app"."own_wa_links"."method" in ('qr', 'code')),
	CONSTRAINT "own_wa_links_end_reason" CHECK ("app"."own_wa_links"."end_reason" is null or "app"."own_wa_links"."end_reason" in ('unlinked', 'logged_out', 'forbidden', 'other_account', 'pair_expired'))
);
--> statement-breakpoint
ALTER TABLE "app"."own_wa_links" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "app"."own_wa_messages" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"chat_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"wa_id" text NOT NULL,
	"sender" text NOT NULL,
	"from_me" boolean DEFAULT false NOT NULL,
	"text" text NOT NULL,
	"sent_at" timestamp with time zone NOT NULL,
	"stored_at" timestamp with time zone DEFAULT now() NOT NULL,
	"edited_at" timestamp with time zone,
	CONSTRAINT "own_wa_messages_text_len" CHECK (char_length("app"."own_wa_messages"."text") <= 4000)
);
--> statement-breakpoint
ALTER TABLE "app"."own_wa_messages" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "app"."own_wa_chats" ADD CONSTRAINT "own_wa_chats_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "app"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."own_wa_links" ADD CONSTRAINT "own_wa_links_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "app"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."own_wa_messages" ADD CONSTRAINT "own_wa_messages_chat_id_own_wa_chats_id_fk" FOREIGN KEY ("chat_id") REFERENCES "app"."own_wa_chats"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."own_wa_messages" ADD CONSTRAINT "own_wa_messages_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "app"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "own_wa_chats_user_jid_uq" ON "app"."own_wa_chats" USING btree ("user_id","jid");--> statement-breakpoint
CREATE UNIQUE INDEX "own_wa_messages_chat_wa_uq" ON "app"."own_wa_messages" USING btree ("chat_id","wa_id");--> statement-breakpoint
CREATE INDEX "own_wa_messages_user_sent_idx" ON "app"."own_wa_messages" USING btree ("user_id","sent_at");--> statement-breakpoint
CREATE INDEX "own_wa_messages_sent_idx" ON "app"."own_wa_messages" USING btree ("sent_at");