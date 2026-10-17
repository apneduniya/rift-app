CREATE TYPE "app"."box_status" AS ENUM('new', 'running', 'stopped', 'error', 'destroyed');--> statement-breakpoint
CREATE TABLE "app"."boxes" (
	"id" uuid PRIMARY KEY NOT NULL,
	"household_id" uuid NOT NULL,
	"driver" text NOT NULL,
	"external_id" text,
	"status" "app"."box_status" DEFAULT 'new' NOT NULL,
	"endpoint" text,
	"workspace_root" text,
	"secret_envelope" text NOT NULL,
	"last_used_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "app"."boxes" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "app"."boxes" ADD CONSTRAINT "boxes_household_id_households_id_fk" FOREIGN KEY ("household_id") REFERENCES "app"."households"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "boxes_one_live_per_household_uq" ON "app"."boxes" USING btree ("household_id") WHERE "app"."boxes"."status" <> 'destroyed';--> statement-breakpoint
CREATE INDEX "boxes_status_last_used_idx" ON "app"."boxes" USING btree ("status","last_used_at");