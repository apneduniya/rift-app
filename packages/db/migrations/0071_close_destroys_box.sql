CREATE TABLE "app"."browser_vm_leftovers" (
	"task_id" uuid PRIMARY KEY NOT NULL,
	"box_ref" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "app"."browser_vm_leftovers" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "app"."boxes" ADD COLUMN "destroy_requested_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "app"."boxes" ADD COLUMN "destroy_attempts" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "app"."boxes" ADD COLUMN "destroy_last_attempt_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "app"."boxes" ADD COLUMN "destroy_error" text;--> statement-breakpoint
CREATE INDEX "boxes_destroy_due_idx" ON "app"."boxes" USING btree ("destroy_requested_at") WHERE "app"."boxes"."destroy_requested_at" is not null and "app"."boxes"."status" <> 'destroyed';