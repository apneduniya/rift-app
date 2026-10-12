CREATE TABLE "app"."wa_auth" (
	"shard" integer NOT NULL,
	"key" text NOT NULL,
	"value_ct" text NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "wa_auth_shard_key_pk" PRIMARY KEY("shard","key")
);
--> statement-breakpoint
ALTER TABLE "app"."wa_auth" ENABLE ROW LEVEL SECURITY;