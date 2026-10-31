CREATE TABLE "app"."browse_sessions" (
	"id" uuid PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"household_id" uuid NOT NULL,
	"vm_start_id" uuid NOT NULL,
	"box_ref" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"seen_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "app"."browse_sessions" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "app"."browser_vm_starts" ADD COLUMN "purpose" text DEFAULT 'read' NOT NULL;--> statement-breakpoint
CREATE INDEX "browse_sessions_seen_idx" ON "app"."browse_sessions" USING btree ("seen_at");--> statement-breakpoint
ALTER TABLE "app"."browser_vm_starts" ADD CONSTRAINT "browser_vm_starts_purpose" CHECK ("app"."browser_vm_starts"."purpose" in ('read', 'browse'));