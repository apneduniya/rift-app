-- Memory scope helpers (ADR-0008 "Scope"). Must exist before the memory policies are created.
CREATE EXTENSION IF NOT EXISTS pg_trgm;
--> statement-breakpoint
-- 'private' (1:1 turn, the default) or 'group' (group turn). Anything else is treated as no scope.
CREATE FUNCTION app_private.current_scope() RETURNS text
  LANGUAGE sql STABLE
  AS $$ SELECT coalesce(nullif(current_setting('app.scope', true), ''), 'private') $$;
--> statement-breakpoint
CREATE FUNCTION app_private.current_group_id() RETURNS uuid
  LANGUAGE sql STABLE
  AS $$ SELECT nullif(current_setting('app.group_id', true), '')::uuid $$;
--> statement-breakpoint
-- Groups the current user is a current member of.
CREATE FUNCTION app_private.my_group_ids() RETURNS SETOF uuid
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  BEGIN
    RETURN QUERY
      SELECT m.group_id FROM app.chat_group_members m
      WHERE m.user_id = app_private.current_user_id() AND m.left_at IS NULL;
  END
  $$;
--> statement-breakpoint
-- Group memory is visible in the group only if observed after every current member joined, so a
-- new member never inherits earlier history (lowest trust present, applied to time).
CREATE FUNCTION app_private.group_visible_from(p_group_id uuid) RETURNS timestamptz
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  DECLARE v timestamptz;
  BEGIN
    SELECT max(m.joined_at) INTO v FROM app.chat_group_members m
    WHERE m.group_id = p_group_id AND m.left_at IS NULL;
    RETURN coalesce(v, 'infinity'::timestamptz);
  END
  $$;
