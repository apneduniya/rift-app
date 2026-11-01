CREATE TABLE "app"."family_duties" (
	"household_id" uuid NOT NULL,
	"area" text NOT NULL,
	"user_id" uuid NOT NULL,
	"set_by" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "family_duties_household_id_area_pk" PRIMARY KEY("household_id","area"),
	CONSTRAINT "family_duties_area" CHECK ("app"."family_duties"."area" in ('bills', 'school', 'health', 'travel', 'home', 'work', 'other') and "app"."family_duties"."area" not in ('work', 'other'))
);
--> statement-breakpoint
ALTER TABLE "app"."family_duties" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "app"."family_tasks" (
	"id" uuid PRIMARY KEY NOT NULL,
	"household_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"assignee_user_id" uuid,
	"private" boolean DEFAULT false NOT NULL,
	"title" text NOT NULL,
	"area" text,
	"due_on" date,
	"amount" numeric(14, 2),
	"currency" text,
	"source" text NOT NULL,
	"mail_seen_id" uuid,
	"turn_id" uuid,
	"notified_at" timestamp with time zone,
	"done_at" timestamp with time zone,
	"done_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "family_tasks_source" CHECK ("app"."family_tasks"."source" in ('chat', 'mail')),
	CONSTRAINT "family_tasks_area" CHECK ("app"."family_tasks"."area" is null or "app"."family_tasks"."area" in ('bills', 'school', 'health', 'travel', 'home', 'work', 'other')),
	CONSTRAINT "family_tasks_title" CHECK (length("app"."family_tasks"."title") between 1 and 120),
	CONSTRAINT "family_tasks_money" CHECK (("app"."family_tasks"."amount" is null) = ("app"."family_tasks"."currency" is null) and ("app"."family_tasks"."currency" is null or "app"."family_tasks"."currency" ~ '^[A-Z]{3}$'))
);
--> statement-breakpoint
ALTER TABLE "app"."family_tasks" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "app"."mail_alert_seen" (
	"id" uuid PRIMARY KEY NOT NULL,
	"household_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"toolkit" text NOT NULL,
	"account" text NOT NULL,
	"connected_account_id" uuid,
	"message_id" text NOT NULL,
	"shared" boolean DEFAULT false NOT NULL,
	"turn_id" uuid,
	"ref" text,
	"link" text,
	"received_at" timestamp with time zone,
	"status" text DEFAULT 'pending' NOT NULL,
	"attempts" integer DEFAULT 1 NOT NULL,
	"taken_at" timestamp with time zone DEFAULT now(),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "mail_alert_seen_status" CHECK ("app"."mail_alert_seen"."status" in ('pending', 'done'))
);
--> statement-breakpoint
ALTER TABLE "app"."mail_alert_seen" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "app"."mail_watch" (
	"user_id" uuid PRIMARY KEY NOT NULL,
	"household_id" uuid NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"checked_at" timestamp with time zone,
	"claimed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "app"."mail_watch" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "app"."family_duties" ADD CONSTRAINT "family_duties_household_id_households_id_fk" FOREIGN KEY ("household_id") REFERENCES "app"."households"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."family_duties" ADD CONSTRAINT "family_duties_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "app"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."family_duties" ADD CONSTRAINT "family_duties_set_by_users_id_fk" FOREIGN KEY ("set_by") REFERENCES "app"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."family_tasks" ADD CONSTRAINT "family_tasks_household_id_households_id_fk" FOREIGN KEY ("household_id") REFERENCES "app"."households"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."family_tasks" ADD CONSTRAINT "family_tasks_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "app"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."family_tasks" ADD CONSTRAINT "family_tasks_assignee_user_id_users_id_fk" FOREIGN KEY ("assignee_user_id") REFERENCES "app"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."family_tasks" ADD CONSTRAINT "family_tasks_mail_seen_id_mail_alert_seen_id_fk" FOREIGN KEY ("mail_seen_id") REFERENCES "app"."mail_alert_seen"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."family_tasks" ADD CONSTRAINT "family_tasks_done_by_users_id_fk" FOREIGN KEY ("done_by") REFERENCES "app"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."mail_alert_seen" ADD CONSTRAINT "mail_alert_seen_household_id_households_id_fk" FOREIGN KEY ("household_id") REFERENCES "app"."households"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."mail_alert_seen" ADD CONSTRAINT "mail_alert_seen_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "app"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."mail_alert_seen" ADD CONSTRAINT "mail_alert_seen_connected_account_id_connected_accounts_id_fk" FOREIGN KEY ("connected_account_id") REFERENCES "app"."connected_accounts"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."mail_watch" ADD CONSTRAINT "mail_watch_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "app"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."mail_watch" ADD CONSTRAINT "mail_watch_household_id_households_id_fk" FOREIGN KEY ("household_id") REFERENCES "app"."households"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "family_tasks_household_idx" ON "app"."family_tasks" USING btree ("household_id","done_at");--> statement-breakpoint
CREATE INDEX "family_tasks_turn_idx" ON "app"."family_tasks" USING btree ("turn_id");--> statement-breakpoint
CREATE UNIQUE INDEX "family_tasks_mail_uq" ON "app"."family_tasks" USING btree ("mail_seen_id");--> statement-breakpoint
CREATE UNIQUE INDEX "mail_alert_seen_uq" ON "app"."mail_alert_seen" USING btree ("user_id","toolkit","account","message_id");--> statement-breakpoint
CREATE INDEX "mail_alert_seen_turn_idx" ON "app"."mail_alert_seen" USING btree ("turn_id");--> statement-breakpoint
CREATE INDEX "mail_alert_seen_connection_idx" ON "app"."mail_alert_seen" USING btree ("connected_account_id");--> statement-breakpoint
CREATE INDEX "mail_watch_checked_idx" ON "app"."mail_watch" USING btree ("checked_at");