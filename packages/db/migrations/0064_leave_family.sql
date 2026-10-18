CREATE TABLE "app"."box_account_removals" (
	"id" uuid PRIMARY KEY NOT NULL,
	"box_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"requested_at" timestamp with time zone DEFAULT now() NOT NULL,
	"done_at" timestamp with time zone,
	"outcome" text,
	"attempts" integer DEFAULT 0 NOT NULL,
	"last_attempt_at" timestamp with time zone,
	CONSTRAINT "box_account_removals_outcome" CHECK ("app"."box_account_removals"."outcome" in ('removed', 'rejoined'))
);
--> statement-breakpoint
ALTER TABLE "app"."box_account_removals" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "app"."households" ADD COLUMN "closed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "app"."box_account_removals" ADD CONSTRAINT "box_account_removals_box_id_boxes_id_fk" FOREIGN KEY ("box_id") REFERENCES "app"."boxes"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "box_account_removals_open_uq" ON "app"."box_account_removals" USING btree ("box_id","user_id") WHERE "app"."box_account_removals"."done_at" is null;