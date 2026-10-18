CREATE TABLE "app"."browser_vm_starts" (
	"id" uuid PRIMARY KEY NOT NULL,
	"household_id" uuid NOT NULL,
	"reads" integer NOT NULL,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"stopped_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "app"."browser_vm_starts" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "app"."browser_tasks" ADD COLUMN "purpose" text DEFAULT 'read' NOT NULL;--> statement-breakpoint
ALTER TABLE "app"."browser_vm_starts" ADD CONSTRAINT "browser_vm_starts_household_id_households_id_fk" FOREIGN KEY ("household_id") REFERENCES "app"."households"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "browser_vm_starts_started_idx" ON "app"."browser_vm_starts" USING btree ("started_at");--> statement-breakpoint
ALTER TABLE "app"."browser_tasks" ADD CONSTRAINT "browser_tasks_purpose" CHECK ("app"."browser_tasks"."purpose" in ('read', 'verify'));