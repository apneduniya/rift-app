-- Otie families (ADR-0021): member roles, colours and styles, child profiles, invites, and the
-- new sign-up steps (ADR-0015 as built 2026-10-17). Reviewed by hand after drizzle-kit.
CREATE TYPE "app"."chat_style" AS ENUM('direct', 'warm', 'playful', 'study_buddy');--> statement-breakpoint
CREATE TYPE "app"."member_colour" AS ENUM('cinnamon', 'sage', 'coral', 'plum', 'sky', 'teal', 'gold', 'rose');--> statement-breakpoint
CREATE TYPE "app"."member_role" AS ENUM('admin', 'co_admin', 'child', 'child_profile');--> statement-breakpoint
CREATE TYPE "app"."signup_step" AS ENUM('whatsapp', 'accounts', 'ai', 'profile', 'personality', 'sharing', 'family', 'school');--> statement-breakpoint
ALTER TYPE "app"."auth_provider" ADD VALUE 'microsoft';--> statement-breakpoint
-- Families the current user helps run (admin or co-admin): who may see and manage invites.
CREATE FUNCTION app_private.my_managed_household_ids() RETURNS SETOF uuid
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  BEGIN
    RETURN QUERY
      SELECT m.household_id FROM app.household_members m
      WHERE m.user_id = app_private.current_user_id() AND m.role IN ('admin', 'co_admin');
  END
  $$;--> statement-breakpoint
CREATE TABLE "app"."household_invites" (
	"id" uuid PRIMARY KEY NOT NULL,
	"household_id" uuid NOT NULL,
	"token_hash" text NOT NULL,
	"role" "app"."member_role" NOT NULL,
	"member_id" uuid,
	"invitee_name" text NOT NULL,
	"invited_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"revoked_at" timestamp with time zone,
	"replaced_by" uuid,
	"used_at" timestamp with time zone,
	"used_by" uuid,
	"renewal_requested_at" timestamp with time zone,
	"renewal_answered_at" timestamp with time zone,
	CONSTRAINT "household_invites_role" CHECK ("app"."household_invites"."role" in ('co_admin', 'child')),
	CONSTRAINT "household_invites_profile_is_child" CHECK ("app"."household_invites"."member_id" is null or "app"."household_invites"."role" = 'child'),
	CONSTRAINT "household_invites_name" CHECK (length(btrim("app"."household_invites"."invitee_name")) between 1 and 40),
	CONSTRAINT "household_invites_expiry" CHECK ("app"."household_invites"."expires_at" > "app"."household_invites"."created_at")
);
--> statement-breakpoint
ALTER TABLE "app"."household_invites" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
DROP INDEX "app"."household_members_user_idx";--> statement-breakpoint
ALTER TABLE "app"."household_members" DROP CONSTRAINT "household_members_household_id_user_id_pk";--> statement-breakpoint
ALTER TABLE "app"."household_members" ALTER COLUMN "user_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "app"."household_members" ALTER COLUMN "role" DROP DEFAULT;--> statement-breakpoint
-- Before Otie every member was an "adult" in a family of their own (ensure_my_household): the
-- earliest member of each family becomes its admin, the next one its co-admin.
ALTER TABLE "app"."household_members" ALTER COLUMN "role" SET DATA TYPE text USING "role"::text;--> statement-breakpoint
UPDATE "app"."household_members" m SET "role" = CASE r.rn WHEN 1 THEN 'admin' ELSE 'co_admin' END
FROM (SELECT ctid, row_number() OVER (PARTITION BY household_id ORDER BY joined_at, user_id) AS rn
      FROM "app"."household_members") r
WHERE m.ctid = r.ctid;--> statement-breakpoint
ALTER TABLE "app"."household_members" ALTER COLUMN "role" SET DATA TYPE "app"."member_role" USING "role"::"app"."member_role";--> statement-breakpoint
ALTER TABLE "app"."users" ALTER COLUMN "onboarding_step" DROP DEFAULT;--> statement-breakpoint
-- The old order linked WhatsApp last, so anyone still setting up has not linked it yet: they
-- resume at the new first step after sign-in.
ALTER TABLE "app"."users" ALTER COLUMN "onboarding_step" SET DATA TYPE "app"."signup_step" USING (CASE WHEN "onboarding_step" IS NULL THEN NULL ELSE 'whatsapp' END)::"app"."signup_step";--> statement-breakpoint
ALTER TABLE "app"."users" ALTER COLUMN "onboarding_step" SET DEFAULT 'whatsapp';--> statement-breakpoint
ALTER TABLE "app"."household_members" ADD COLUMN "id" uuid DEFAULT uuidv7() PRIMARY KEY NOT NULL;--> statement-breakpoint
ALTER TABLE "app"."household_members" ALTER COLUMN "id" DROP DEFAULT;--> statement-breakpoint
ALTER TABLE "app"."household_members" ADD COLUMN "display_name" text;--> statement-breakpoint
ALTER TABLE "app"."household_members" ADD COLUMN "colour" "app"."member_colour";--> statement-breakpoint
ALTER TABLE "app"."household_members" ADD COLUMN "style" "app"."chat_style";--> statement-breakpoint
ALTER TABLE "app"."household_members" ADD COLUMN "age" smallint;--> statement-breakpoint
ALTER TABLE "app"."household_members" ADD COLUMN "school_level" text;--> statement-breakpoint
ALTER TABLE "app"."household_members" ADD COLUMN "daily_summary" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "app"."link_codes" ADD COLUMN "failure" text;--> statement-breakpoint
ALTER TABLE "app"."household_invites" ADD CONSTRAINT "household_invites_household_id_households_id_fk" FOREIGN KEY ("household_id") REFERENCES "app"."households"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."household_invites" ADD CONSTRAINT "household_invites_member_id_household_members_id_fk" FOREIGN KEY ("member_id") REFERENCES "app"."household_members"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."household_invites" ADD CONSTRAINT "household_invites_invited_by_users_id_fk" FOREIGN KEY ("invited_by") REFERENCES "app"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."household_invites" ADD CONSTRAINT "household_invites_used_by_users_id_fk" FOREIGN KEY ("used_by") REFERENCES "app"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "household_invites_token_hash_uq" ON "app"."household_invites" USING btree ("token_hash");--> statement-breakpoint
CREATE INDEX "household_invites_household_idx" ON "app"."household_invites" USING btree ("household_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "household_members_user_uq" ON "app"."household_members" USING btree ("user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "household_members_one_admin_uq" ON "app"."household_members" USING btree ("household_id") WHERE "app"."household_members"."role" = 'admin';--> statement-breakpoint
CREATE UNIQUE INDEX "household_members_one_co_admin_uq" ON "app"."household_members" USING btree ("household_id") WHERE "app"."household_members"."role" = 'co_admin';--> statement-breakpoint
CREATE UNIQUE INDEX "household_members_colour_uq" ON "app"."household_members" USING btree ("household_id","colour");--> statement-breakpoint
CREATE INDEX "household_members_household_idx" ON "app"."household_members" USING btree ("household_id");--> statement-breakpoint
ALTER TABLE "app"."household_members" ADD CONSTRAINT "household_members_profile_shape" CHECK (("app"."household_members"."role" = 'child_profile') = ("app"."household_members"."user_id" is null));--> statement-breakpoint
ALTER TABLE "app"."household_members" ADD CONSTRAINT "household_members_profile_named" CHECK ("app"."household_members"."role" <> 'child_profile' or length(btrim("app"."household_members"."display_name")) between 1 and 40);--> statement-breakpoint
ALTER TABLE "app"."household_members" ADD CONSTRAINT "household_members_age" CHECK ("app"."household_members"."age" is null or "app"."household_members"."age" between 0 and 30);--> statement-breakpoint
ALTER TABLE "app"."household_members" ADD CONSTRAINT "household_members_school_level" CHECK ("app"."household_members"."school_level" is null or length("app"."household_members"."school_level") between 1 and 40);--> statement-breakpoint
ALTER TABLE "app"."household_members" ADD CONSTRAINT "household_members_study_buddy" CHECK ("app"."household_members"."style" <> 'study_buddy' or "app"."household_members"."role" in ('child', 'child_profile'));--> statement-breakpoint
ALTER TABLE "app"."link_codes" ADD CONSTRAINT "link_codes_failure_known" CHECK ("app"."link_codes"."failure" is null or "app"."link_codes"."failure" in ('expired', 'taken'));--> statement-breakpoint
CREATE POLICY "household_members_self_update" ON "app"."household_members" AS PERMISSIVE FOR UPDATE TO public USING ("app"."household_members"."user_id" = app_private.current_user_id()) WITH CHECK ("app"."household_members"."user_id" = app_private.current_user_id());--> statement-breakpoint
CREATE POLICY "household_invites_manager_read" ON "app"."household_invites" AS PERMISSIVE FOR SELECT TO public USING ("app"."household_invites"."household_id" in (select app_private.my_managed_household_ids()));