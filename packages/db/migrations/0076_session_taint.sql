ALTER TABLE "app"."notes" ADD COLUMN "tainted_turn" boolean;--> statement-breakpoint
ALTER TABLE "app"."cli_sessions" ADD COLUMN "tainted_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "app"."cli_sessions" ADD COLUMN "last_used_at" timestamp with time zone;