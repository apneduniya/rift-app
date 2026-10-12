ALTER TYPE "app"."account_provider" ADD VALUE 'composio';--> statement-breakpoint
ALTER TABLE "app"."connected_accounts" ALTER COLUMN "email" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "app"."connected_accounts" ADD COLUMN "toolkit" text;--> statement-breakpoint
ALTER TABLE "app"."connected_accounts" ADD COLUMN "external_account_id" text;--> statement-breakpoint
ALTER TABLE "app"."connected_accounts" ADD CONSTRAINT "connected_accounts_composio_shape" CHECK ("app"."connected_accounts"."provider"::text <> 'composio' or ("app"."connected_accounts"."toolkit" is not null and "app"."connected_accounts"."external_account_id" is not null and "app"."connected_accounts"."refresh_token_envelope" is null));