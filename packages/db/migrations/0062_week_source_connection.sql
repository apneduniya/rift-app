ALTER TABLE "app"."week_items" ADD COLUMN "connected_account_id" uuid;--> statement-breakpoint
ALTER TABLE "app"."week_sources" ADD COLUMN "connected_account_id" uuid;--> statement-breakpoint
ALTER TABLE "app"."week_items" ADD CONSTRAINT "week_items_connected_account_id_connected_accounts_id_fk" FOREIGN KEY ("connected_account_id") REFERENCES "app"."connected_accounts"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."week_sources" ADD CONSTRAINT "week_sources_connected_account_id_connected_accounts_id_fk" FOREIGN KEY ("connected_account_id") REFERENCES "app"."connected_accounts"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "week_items_connection_idx" ON "app"."week_items" USING btree ("connected_account_id");--> statement-breakpoint
CREATE INDEX "week_sources_connection_idx" ON "app"."week_sources" USING btree ("connected_account_id");