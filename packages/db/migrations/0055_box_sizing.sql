CREATE TABLE "app"."box_starts" (
	"id" uuid PRIMARY KEY NOT NULL,
	"box_id" uuid NOT NULL,
	"driver" text NOT NULL,
	"size_class" text NOT NULL,
	"reason" text NOT NULL,
	"resize" boolean DEFAULT false NOT NULL,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "box_starts_size_class" CHECK ("app"."box_starts"."size_class" in ('small', 'standard', 'large'))
);
--> statement-breakpoint
ALTER TABLE "app"."box_starts" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "app"."boxes" ADD COLUMN "size_class" text;--> statement-breakpoint
ALTER TABLE "app"."boxes" ADD COLUMN "resized_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "app"."boxes" ADD COLUMN "usage_class" text;--> statement-breakpoint
ALTER TABLE "app"."boxes" ADD COLUMN "usage_peak_bytes" bigint;--> statement-breakpoint
ALTER TABLE "app"."boxes" ADD COLUMN "usage_oom_kills" integer;--> statement-breakpoint
ALTER TABLE "app"."boxes" ADD COLUMN "usage_oom_streak" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "app"."boxes" ADD COLUMN "usage_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "app"."box_starts" ADD CONSTRAINT "box_starts_box_id_boxes_id_fk" FOREIGN KEY ("box_id") REFERENCES "app"."boxes"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "box_starts_box_time_idx" ON "app"."box_starts" USING btree ("box_id","started_at");--> statement-breakpoint
CREATE INDEX "box_starts_time_idx" ON "app"."box_starts" USING btree ("started_at");--> statement-breakpoint
ALTER TABLE "app"."boxes" ADD CONSTRAINT "boxes_size_class" CHECK ("app"."boxes"."size_class" in ('small', 'standard', 'large'));--> statement-breakpoint
ALTER TABLE "app"."boxes" ADD CONSTRAINT "boxes_usage_class" CHECK ("app"."boxes"."usage_class" in ('small', 'standard', 'large'));