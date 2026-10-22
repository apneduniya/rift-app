CREATE TYPE "app"."trip_item_kind" AS ENUM('flight', 'stay', 'transport', 'activity', 'meal', 'other');--> statement-breakpoint
CREATE TYPE "app"."trip_item_status" AS ENUM('booked', 'planned', 'free', 'cancelled');--> statement-breakpoint
CREATE TYPE "app"."trip_source" AS ENUM('mail', 'chat');--> statement-breakpoint
ALTER TYPE "app"."live_page_kind" ADD VALUE 'trip';--> statement-breakpoint
CREATE TABLE "app"."trip_items" (
	"id" uuid PRIMARY KEY NOT NULL,
	"trip_id" uuid NOT NULL,
	"household_id" uuid NOT NULL,
	"kind" "app"."trip_item_kind" NOT NULL,
	"title" text NOT NULL,
	"detail" text,
	"day" date,
	"at_time" text,
	"end_day" date,
	"end_time" text,
	"status" "app"."trip_item_status" DEFAULT 'planned' NOT NULL,
	"reference" text,
	"price_minor" bigint,
	"currency" text,
	"cancel_by" date,
	"pick_member_id" uuid,
	"source" "app"."trip_source" NOT NULL,
	"source_label" text NOT NULL,
	"source_user_id" uuid,
	"external_id" text NOT NULL,
	"first_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	"changed_at" timestamp with time zone DEFAULT now() NOT NULL,
	"removed_at" timestamp with time zone,
	CONSTRAINT "trip_items_title" CHECK (length("app"."trip_items"."title") between 1 and 120),
	CONSTRAINT "trip_items_detail" CHECK ("app"."trip_items"."detail" is null or length("app"."trip_items"."detail") <= 200),
	CONSTRAINT "trip_items_reference" CHECK ("app"."trip_items"."reference" is null or length("app"."trip_items"."reference") <= 40),
	CONSTRAINT "trip_items_times" CHECK (("app"."trip_items"."at_time" is null or "app"."trip_items"."at_time" ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$') and ("app"."trip_items"."end_time" is null or "app"."trip_items"."end_time" ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$')),
	CONSTRAINT "trip_items_price" CHECK ("app"."trip_items"."price_minor" is null or "app"."trip_items"."price_minor" >= 0),
	CONSTRAINT "trip_items_currency" CHECK ("app"."trip_items"."currency" is null or "app"."trip_items"."currency" ~ '^[A-Z]{3}$')
);
--> statement-breakpoint
ALTER TABLE "app"."trip_items" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "app"."trip_travellers" (
	"trip_id" uuid NOT NULL,
	"member_id" uuid NOT NULL,
	CONSTRAINT "trip_travellers_trip_id_member_id_pk" PRIMARY KEY("trip_id","member_id")
);
--> statement-breakpoint
ALTER TABLE "app"."trip_travellers" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "app"."trips" (
	"id" uuid PRIMARY KEY NOT NULL,
	"household_id" uuid NOT NULL,
	"title" text NOT NULL,
	"starts_on" date,
	"ends_on" date,
	"summary" text,
	"budget_minor" bigint,
	"currency" text,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"changed_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "trips_title" CHECK (length("app"."trips"."title") between 1 and 80),
	CONSTRAINT "trips_summary" CHECK ("app"."trips"."summary" is null or length("app"."trips"."summary") <= 300),
	CONSTRAINT "trips_dates" CHECK ("app"."trips"."ends_on" is null or "app"."trips"."starts_on" is null or "app"."trips"."ends_on" >= "app"."trips"."starts_on"),
	CONSTRAINT "trips_budget" CHECK ("app"."trips"."budget_minor" is null or "app"."trips"."budget_minor" >= 0),
	CONSTRAINT "trips_currency" CHECK ("app"."trips"."currency" is null or "app"."trips"."currency" ~ '^[A-Z]{3}$')
);
--> statement-breakpoint
ALTER TABLE "app"."trips" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "app"."trip_items" ADD CONSTRAINT "trip_items_trip_id_trips_id_fk" FOREIGN KEY ("trip_id") REFERENCES "app"."trips"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."trip_items" ADD CONSTRAINT "trip_items_household_id_households_id_fk" FOREIGN KEY ("household_id") REFERENCES "app"."households"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."trip_items" ADD CONSTRAINT "trip_items_pick_member_id_household_members_id_fk" FOREIGN KEY ("pick_member_id") REFERENCES "app"."household_members"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."trip_items" ADD CONSTRAINT "trip_items_source_user_id_users_id_fk" FOREIGN KEY ("source_user_id") REFERENCES "app"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."trip_travellers" ADD CONSTRAINT "trip_travellers_trip_id_trips_id_fk" FOREIGN KEY ("trip_id") REFERENCES "app"."trips"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."trip_travellers" ADD CONSTRAINT "trip_travellers_member_id_household_members_id_fk" FOREIGN KEY ("member_id") REFERENCES "app"."household_members"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."trips" ADD CONSTRAINT "trips_household_id_households_id_fk" FOREIGN KEY ("household_id") REFERENCES "app"."households"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."trips" ADD CONSTRAINT "trips_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "app"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "trip_items_key_uq" ON "app"."trip_items" USING btree ("trip_id","external_id");--> statement-breakpoint
CREATE UNIQUE INDEX "trip_items_pick_uq" ON "app"."trip_items" USING btree ("trip_id","pick_member_id") WHERE "app"."trip_items"."pick_member_id" is not null and "app"."trip_items"."removed_at" is null;--> statement-breakpoint
CREATE INDEX "trip_items_trip_idx" ON "app"."trip_items" USING btree ("trip_id","day");--> statement-breakpoint
CREATE INDEX "trip_items_household_idx" ON "app"."trip_items" USING btree ("household_id");--> statement-breakpoint
CREATE INDEX "trip_travellers_member_idx" ON "app"."trip_travellers" USING btree ("member_id");--> statement-breakpoint
CREATE INDEX "trips_household_idx" ON "app"."trips" USING btree ("household_id","starts_on");