CREATE SCHEMA "app";
--> statement-breakpoint
CREATE TYPE "app"."channel" AS ENUM('whatsapp', 'web', 'telegram');--> statement-breakpoint
CREATE TYPE "app"."household_role" AS ENUM('adult');--> statement-breakpoint
CREATE TYPE "app"."link_code_purpose" AS ENUM('whatsapp_link');--> statement-breakpoint
CREATE TYPE "app"."onboarding_step" AS ENUM('plan', 'google_data', 'whatsapp');--> statement-breakpoint
CREATE TYPE "app"."user_status" AS ENUM('onboarding', 'active', 'paused', 'deleted');--> statement-breakpoint
CREATE TABLE "app"."audit_events" (
	"id" uuid PRIMARY KEY NOT NULL,
	"user_id" uuid,
	"actor" text NOT NULL,
	"type" text NOT NULL,
	"data" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "app"."audit_events" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "app"."channel_identities" (
	"id" uuid PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"channel" "app"."channel" NOT NULL,
	"external_id" text NOT NULL,
	"shard" integer DEFAULT 0 NOT NULL,
	"verified_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "app"."channel_identities" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "app"."household_members" (
	"household_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"role" "app"."household_role" DEFAULT 'adult' NOT NULL,
	"joined_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "household_members_household_id_user_id_pk" PRIMARY KEY("household_id","user_id")
);
--> statement-breakpoint
ALTER TABLE "app"."household_members" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "app"."households" (
	"id" uuid PRIMARY KEY NOT NULL,
	"name" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "app"."households" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "app"."invites" (
	"id" uuid PRIMARY KEY NOT NULL,
	"code_hash" text NOT NULL,
	"email" text,
	"expires_at" timestamp with time zone NOT NULL,
	"used_at" timestamp with time zone,
	"used_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "app"."invites" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "app"."link_codes" (
	"id" uuid PRIMARY KEY NOT NULL,
	"code_hash" text NOT NULL,
	"user_id" uuid NOT NULL,
	"purpose" "app"."link_code_purpose" NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"consumed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "link_codes_expiry_after_creation" CHECK ("app"."link_codes"."expires_at" > "app"."link_codes"."created_at")
);
--> statement-breakpoint
ALTER TABLE "app"."link_codes" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "app"."users" (
	"id" uuid PRIMARY KEY NOT NULL,
	"display_name" text,
	"time_zone" text DEFAULT 'Asia/Singapore' NOT NULL,
	"locale" text DEFAULT 'en' NOT NULL,
	"status" "app"."user_status" DEFAULT 'onboarding' NOT NULL,
	"onboarding_step" "app"."onboarding_step" DEFAULT 'plan',
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "app"."users" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "app"."audit_events" ADD CONSTRAINT "audit_events_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "app"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."channel_identities" ADD CONSTRAINT "channel_identities_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "app"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."household_members" ADD CONSTRAINT "household_members_household_id_households_id_fk" FOREIGN KEY ("household_id") REFERENCES "app"."households"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."household_members" ADD CONSTRAINT "household_members_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "app"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."invites" ADD CONSTRAINT "invites_used_by_users_id_fk" FOREIGN KEY ("used_by") REFERENCES "app"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."link_codes" ADD CONSTRAINT "link_codes_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "app"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "audit_events_user_created_idx" ON "app"."audit_events" USING btree ("user_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "channel_identities_external_uq" ON "app"."channel_identities" USING btree ("channel","external_id");--> statement-breakpoint
CREATE INDEX "channel_identities_user_idx" ON "app"."channel_identities" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "household_members_user_idx" ON "app"."household_members" USING btree ("user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "invites_code_hash_uq" ON "app"."invites" USING btree ("code_hash");--> statement-breakpoint
CREATE UNIQUE INDEX "link_codes_code_hash_uq" ON "app"."link_codes" USING btree ("code_hash");--> statement-breakpoint
CREATE POLICY "audit_events_owner_read" ON "app"."audit_events" AS PERMISSIVE FOR SELECT TO public USING ("app"."audit_events"."user_id" = app_private.current_user_id());--> statement-breakpoint
CREATE POLICY "audit_events_owner_insert" ON "app"."audit_events" AS PERMISSIVE FOR INSERT TO public WITH CHECK ("app"."audit_events"."user_id" = app_private.current_user_id());--> statement-breakpoint
CREATE POLICY "channel_identities_owner" ON "app"."channel_identities" AS PERMISSIVE FOR SELECT TO public USING ("app"."channel_identities"."user_id" = app_private.current_user_id());--> statement-breakpoint
CREATE POLICY "household_members_member_read" ON "app"."household_members" AS PERMISSIVE FOR SELECT TO public USING ("app"."household_members"."household_id" in (select app_private.my_household_ids()));--> statement-breakpoint
CREATE POLICY "households_member_read" ON "app"."households" AS PERMISSIVE FOR SELECT TO public USING ("app"."households"."id" in (select app_private.my_household_ids()));--> statement-breakpoint
CREATE POLICY "users_self_read" ON "app"."users" AS PERMISSIVE FOR SELECT TO public USING (id = app_private.current_user_id());--> statement-breakpoint
CREATE POLICY "users_self_insert" ON "app"."users" AS PERMISSIVE FOR INSERT TO public WITH CHECK (id = app_private.current_user_id());--> statement-breakpoint
CREATE POLICY "users_self_update" ON "app"."users" AS PERMISSIVE FOR UPDATE TO public USING (id = app_private.current_user_id()) WITH CHECK (id = app_private.current_user_id());