-- Rift database bootstrap (ADR-0007). Runs before the generated table migration.
-- Roles are cluster-wide; ops grant LOGIN and a password to rift_app outside migrations.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'rift_app') THEN
    CREATE ROLE rift_app NOLOGIN NOINHERIT;
  END IF;
END
$$;
--> statement-breakpoint
CREATE EXTENSION IF NOT EXISTS vector;
--> statement-breakpoint
CREATE SCHEMA IF NOT EXISTS app_private;
--> statement-breakpoint
REVOKE ALL ON SCHEMA app_private FROM PUBLIC;
--> statement-breakpoint
-- The user id set by the DAL for the current transaction; NULL when unset so policies match nothing.
CREATE FUNCTION app_private.current_user_id() RETURNS uuid
  LANGUAGE sql STABLE
  AS $$ SELECT nullif(current_setting('app.user_id', true), '')::uuid $$;
--> statement-breakpoint
-- Household ids of the current user. SECURITY DEFINER so household policies don't recurse
-- through household_members' own policy. plpgsql so the body is checked at call time.
CREATE FUNCTION app_private.my_household_ids() RETURNS SETOF uuid
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  BEGIN
    RETURN QUERY
      SELECT m.household_id FROM app.household_members m
      WHERE m.user_id = app_private.current_user_id();
  END
  $$;
