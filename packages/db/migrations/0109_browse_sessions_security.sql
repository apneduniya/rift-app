-- Browsing sessions for bookings (ADR-0033). `browse_sessions` is system-only like the Vault's
-- tables: RLS forced, no policies, no grants. The toolhost reaches it through these functions.
-- Each session is one browser VM, recorded in `browser_vm_starts` (purpose `browse`) so it counts
-- with household boxes and school reads against the substrate's daily start limit and the fleet's
-- compute (`box_fleet_usage`).

ALTER TABLE app.browse_sessions FORCE ROW LEVEL SECURITY;
--> statement-breakpoint

-- Toolhost: start a session for this person. Parents only (admin, co-admin; ADR-0021), never in a
-- closed family, and at most `p_daily` VMs per family in 24 hours. Returns `ok`, `not_allowed`,
-- `closed` or `limit`.
CREATE FUNCTION app_private.browse_session_start(p_id uuid, p_user uuid, p_daily integer)
  RETURNS text
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  DECLARE
    v_household uuid;
    v_vm uuid := uuidv7();
  BEGIN
    SELECT m.household_id INTO v_household FROM app.household_members m
      WHERE m.user_id = p_user AND m.role IN ('admin', 'co_admin');
    IF v_household IS NULL THEN RETURN 'not_allowed'; END IF;
    IF NOT app_private.household_open(v_household) THEN RETURN 'closed'; END IF;
    -- One family's starts at a time, so two parents can't both slip under the limit.
    PERFORM pg_advisory_xact_lock(hashtextextended('browse:' || v_household::text, 0));
    IF (SELECT count(*) FROM app.browser_vm_starts v
        WHERE v.household_id = v_household AND v.purpose = 'browse'
          AND v.started_at > now() - interval '24 hours') >= p_daily THEN
      RETURN 'limit';
    END IF;
    INSERT INTO app.browser_vm_starts (id, household_id, reads, purpose)
      VALUES (v_vm, v_household, 0, 'browse');
    INSERT INTO app.browse_sessions (id, user_id, household_id, vm_start_id)
      VALUES (p_id, p_user, v_household, v_vm);
    RETURN 'ok';
  END
  $$;
--> statement-breakpoint

-- Toolhost: the session's VM exists (`driver:externalId`), so a lost one can be destroyed.
CREATE FUNCTION app_private.browse_session_vm(p_id uuid, p_box_ref text) RETURNS void
  LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = pg_catalog
  AS $$ UPDATE app.browse_sessions SET box_ref = p_box_ref, seen_at = now() WHERE id = p_id $$;
--> statement-breakpoint

-- Toolhost: these sessions are still held (a heartbeat while they live).
CREATE FUNCTION app_private.browse_sessions_seen(p_ids uuid[]) RETURNS void
  LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = pg_catalog
  AS $$ UPDATE app.browse_sessions SET seen_at = now() WHERE id = ANY (p_ids) $$;
--> statement-breakpoint

-- Toolhost: the session ended and its VM is destroyed (or never existed).
CREATE FUNCTION app_private.browse_session_end(p_id uuid) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  DECLARE v_vm uuid;
  BEGIN
    DELETE FROM app.browse_sessions WHERE id = p_id RETURNING vm_start_id INTO v_vm;
    IF v_vm IS NOT NULL THEN
      UPDATE app.browser_vm_starts SET stopped_at = now() WHERE id = v_vm AND stopped_at IS NULL;
    END IF;
  END
  $$;
--> statement-breakpoint

-- Toolhost sweep: sessions nobody has seen for `p_after` (their toolhost restarted or died).
-- The caller destroys each VM, then ends the session.
CREATE FUNCTION app_private.browse_sessions_lost(p_after interval)
  RETURNS TABLE (id uuid, box_ref text)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
    SELECT s.id, s.box_ref FROM app.browse_sessions s
      WHERE s.seen_at < now() - p_after ORDER BY s.seen_at LIMIT 50
  $$;
--> statement-breakpoint

REVOKE ALL ON FUNCTION
  app_private.browse_session_start(uuid, uuid, integer),
  app_private.browse_session_vm(uuid, text),
  app_private.browse_sessions_seen(uuid[]),
  app_private.browse_session_end(uuid),
  app_private.browse_sessions_lost(interval)
  FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION
  app_private.browse_session_start(uuid, uuid, integer),
  app_private.browse_session_vm(uuid, text),
  app_private.browse_sessions_seen(uuid[]),
  app_private.browse_session_end(uuid),
  app_private.browse_sessions_lost(interval)
  TO rift_app;
