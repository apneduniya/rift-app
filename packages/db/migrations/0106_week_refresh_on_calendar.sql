-- Family Week reads a calendar as soon as it can (Adarsh, 2026-10-29; ADR-0022 as built).
--
-- 1. A calendar connection that becomes usable (inserted as `ok`, or changed to `ok`: connected,
--    reconnected or adopted) asks for a refresh of its owner's family's week, and so does a person
--    joining a family. Before, a read that had started before the connection was saved missed it
--    and the next read came with the 15-minute cadence: the page said "Nothing on the calendar".
-- 2. `week_request_refresh` also asks again when a read is running (claimed after the last ask):
--    `week_refreshed` clears an ask only if it is no newer than the claim, so the read that missed
--    the change is followed by one that sees it. Otherwise unchanged from 0047.

CREATE OR REPLACE FUNCTION app_private.week_request_refresh() RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  DECLARE v_me app.household_members%ROWTYPE := app_private.week_me();
  BEGIN
    INSERT INTO app.live_pages AS p (household_id, kind, refresh_requested_at)
    VALUES (v_me.household_id, 'week', now())
    ON CONFLICT (household_id, kind) DO UPDATE
      SET refresh_requested_at = CASE
            WHEN p.refresh_requested_at IS NULL
              OR p.refresh_requested_at < now() - interval '1 minute'
              OR p.refresh_requested_at <= p.refresh_claimed_at THEN now()
            ELSE p.refresh_requested_at END;
  END
  $$;
--> statement-breakpoint

-- Asks for a refresh of the families `p_user` is in. Trigger use only.
CREATE FUNCTION app_private.week_request_refresh_for(p_user uuid) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  BEGIN
    INSERT INTO app.live_pages AS p (household_id, kind, refresh_requested_at)
    SELECT m.household_id, 'week', now() FROM app.household_members m WHERE m.user_id = p_user
    ON CONFLICT (household_id, kind) DO UPDATE SET refresh_requested_at = now();
  END
  $$;
--> statement-breakpoint

CREATE FUNCTION app_private.week_refresh_on_calendar() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  BEGIN
    IF NEW.status = 'ok' AND NEW.toolkit IN ('googlecalendar', 'outlook')
       AND (TG_OP = 'INSERT' OR OLD.status IS DISTINCT FROM 'ok'
            OR OLD.toolkit IS DISTINCT FROM NEW.toolkit) THEN
      PERFORM app_private.week_request_refresh_for(NEW.user_id);
    END IF;
    RETURN NULL;
  END
  $$;
--> statement-breakpoint

CREATE TRIGGER connected_accounts_week_refresh
  AFTER INSERT OR UPDATE OF status, toolkit ON app.connected_accounts
  FOR EACH ROW EXECUTE FUNCTION app_private.week_refresh_on_calendar();
--> statement-breakpoint

CREATE FUNCTION app_private.week_refresh_on_join() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  BEGIN
    IF EXISTS (SELECT 1 FROM app.connected_accounts c
               WHERE c.user_id = NEW.user_id AND c.status = 'ok'
                 AND c.toolkit IN ('googlecalendar', 'outlook')) THEN
      PERFORM app_private.week_request_refresh_for(NEW.user_id);
    END IF;
    RETURN NULL;
  END
  $$;
--> statement-breakpoint

CREATE TRIGGER household_members_week_refresh
  AFTER INSERT ON app.household_members
  FOR EACH ROW EXECUTE FUNCTION app_private.week_refresh_on_join();
--> statement-breakpoint

REVOKE ALL ON FUNCTION
  app_private.week_request_refresh_for(uuid),
  app_private.week_refresh_on_calendar(),
  app_private.week_refresh_on_join()
  FROM PUBLIC;
