ALTER TABLE "app"."week_handovers" ADD COLUMN "answer_member_id" uuid;--> statement-breakpoint
ALTER TABLE "app"."week_handovers" ADD COLUMN "approval_id" uuid;--> statement-breakpoint
ALTER TABLE "app"."week_handovers" ADD COLUMN "remove_source_user_id" uuid;--> statement-breakpoint
ALTER TABLE "app"."week_handovers" ADD COLUMN "remove_toolkit" text;--> statement-breakpoint
ALTER TABLE "app"."week_handovers" ADD COLUMN "remove_account" text;--> statement-breakpoint
ALTER TABLE "app"."week_handovers" ADD COLUMN "remove_external_id" text;--> statement-breakpoint
ALTER TABLE "app"."week_items" ADD COLUMN "calendar_colour" text;--> statement-breakpoint
ALTER TABLE "app"."week_items" ADD COLUMN "calendar_colour_note" text;--> statement-breakpoint
ALTER TABLE "app"."week_handovers" ADD CONSTRAINT "week_handovers_answer_member_id_household_members_id_fk" FOREIGN KEY ("answer_member_id") REFERENCES "app"."household_members"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."week_handovers" ADD CONSTRAINT "week_handovers_approval_id_approval_requests_id_fk" FOREIGN KEY ("approval_id") REFERENCES "app"."approval_requests"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."week_handovers" ADD CONSTRAINT "week_handovers_remove_source_user_id_users_id_fk" FOREIGN KEY ("remove_source_user_id") REFERENCES "app"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "week_handovers_answer_idx" ON "app"."week_handovers" USING btree ("answer_member_id","status","created_at");