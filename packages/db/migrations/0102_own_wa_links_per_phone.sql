-- Many linked phones per parent (ADR-0030 as amended by Adarsh, 2026-10-22): `own_wa_links` gets
-- its own id (a relink keeps it; `session_id` is still new at every pairing), whose phone it is,
-- the child, the family, a label, the number typed for a pairing code, and the hash of the live
-- account's number. Chats hang off the link. Existing rows become `whose = 'mine'` (the default),
-- and their chats move to that link. Hand-edited from drizzle-kit's output: the primary key's
-- name, and `link_id` added nullable, backfilled, then made NOT NULL.
ALTER TABLE "app"."own_wa_links" DROP CONSTRAINT "own_wa_links_end_reason";--> statement-breakpoint
DROP INDEX "app"."own_wa_chats_user_jid_uq";--> statement-breakpoint
ALTER TABLE "app"."own_wa_links" DROP CONSTRAINT "own_wa_links_pkey";--> statement-breakpoint
ALTER TABLE "app"."own_wa_links" ALTER COLUMN "user_id" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "app"."own_wa_links" ADD COLUMN "id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL;--> statement-breakpoint
ALTER TABLE "app"."own_wa_links" ADD COLUMN "whose" text DEFAULT 'mine' NOT NULL;--> statement-breakpoint
ALTER TABLE "app"."own_wa_links" ADD COLUMN "child_member_id" uuid;--> statement-breakpoint
ALTER TABLE "app"."own_wa_links" ADD COLUMN "household_id" uuid;--> statement-breakpoint
ALTER TABLE "app"."own_wa_links" ADD COLUMN "label" text;--> statement-breakpoint
ALTER TABLE "app"."own_wa_links" ADD COLUMN "pairing_number" text;--> statement-breakpoint
ALTER TABLE "app"."own_wa_links" ADD COLUMN "account_hash" text;--> statement-breakpoint
ALTER TABLE "app"."own_wa_chats" ADD COLUMN "link_id" uuid;--> statement-breakpoint
UPDATE "app"."own_wa_chats" c SET "link_id" = l."id"
  FROM "app"."own_wa_links" l WHERE l."user_id" = c."user_id";--> statement-breakpoint
-- A chat without a link can't exist (only a linked session lists groups); drop any, to be safe.
DELETE FROM "app"."own_wa_chats" WHERE "link_id" IS NULL;--> statement-breakpoint
ALTER TABLE "app"."own_wa_chats" ALTER COLUMN "link_id" SET NOT NULL;--> statement-breakpoint
-- The family each existing link was made in (they were all the linker's own phone).
UPDATE "app"."own_wa_links" l SET "household_id" = m."household_id"
  FROM "app"."household_members" m WHERE m."user_id" = l."user_id";--> statement-breakpoint
ALTER TABLE "app"."own_wa_chats" ADD CONSTRAINT "own_wa_chats_link_id_own_wa_links_id_fk" FOREIGN KEY ("link_id") REFERENCES "app"."own_wa_links"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."own_wa_links" ADD CONSTRAINT "own_wa_links_child_member_id_household_members_id_fk" FOREIGN KEY ("child_member_id") REFERENCES "app"."household_members"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."own_wa_links" ADD CONSTRAINT "own_wa_links_household_id_households_id_fk" FOREIGN KEY ("household_id") REFERENCES "app"."households"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "own_wa_chats_link_jid_uq" ON "app"."own_wa_chats" USING btree ("link_id","jid");--> statement-breakpoint
CREATE INDEX "own_wa_chats_user_idx" ON "app"."own_wa_chats" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "own_wa_links_user_idx" ON "app"."own_wa_links" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "own_wa_links_household_idx" ON "app"."own_wa_links" USING btree ("household_id");--> statement-breakpoint
CREATE UNIQUE INDEX "own_wa_links_account_live_uq" ON "app"."own_wa_links" USING btree ("account_hash") WHERE "app"."own_wa_links"."status" = 'linked';--> statement-breakpoint
ALTER TABLE "app"."own_wa_links" ADD CONSTRAINT "own_wa_links_whose" CHECK ("app"."own_wa_links"."whose" in ('mine', 'child', 'other'));--> statement-breakpoint
ALTER TABLE "app"."own_wa_links" ADD CONSTRAINT "own_wa_links_child" CHECK ("app"."own_wa_links"."child_member_id" is null or "app"."own_wa_links"."whose" = 'child');--> statement-breakpoint
ALTER TABLE "app"."own_wa_links" ADD CONSTRAINT "own_wa_links_label" CHECK ("app"."own_wa_links"."label" is null or char_length("app"."own_wa_links"."label") between 1 and 40);--> statement-breakpoint
ALTER TABLE "app"."own_wa_links" ADD CONSTRAINT "own_wa_links_end_reason" CHECK ("app"."own_wa_links"."end_reason" is null or "app"."own_wa_links"."end_reason" in ('unlinked', 'logged_out', 'forbidden', 'other_account', 'pair_expired', 'left_household', 'removed', 'already_linked', 'otie_number', 'child_left'));
