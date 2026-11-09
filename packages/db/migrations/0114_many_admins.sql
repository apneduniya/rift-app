ALTER TYPE "app"."member_role" ADD VALUE 'adult' BEFORE 'child';--> statement-breakpoint
ALTER TABLE "app"."household_invites" DROP CONSTRAINT "household_invites_role";--> statement-breakpoint
ALTER TABLE "app"."own_wa_links" DROP CONSTRAINT "own_wa_links_end_reason";--> statement-breakpoint
DROP INDEX "app"."household_members_one_co_admin_uq";--> statement-breakpoint
ALTER TABLE "app"."household_invites" ADD CONSTRAINT "household_invites_role" CHECK ("app"."household_invites"."role"::text in ('co_admin', 'adult', 'child'));--> statement-breakpoint
ALTER TABLE "app"."own_wa_links" ADD CONSTRAINT "own_wa_links_end_reason" CHECK ("app"."own_wa_links"."end_reason" is null or "app"."own_wa_links"."end_reason" in ('unlinked', 'logged_out', 'forbidden', 'other_account', 'pair_expired', 'left_household', 'removed', 'already_linked', 'otie_number', 'child_left', 'role_changed'));