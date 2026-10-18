-- Adaptive warm window (ADR-0016 §8, 2026-10-18). Same rules as 0056: `boxes` and `box_starts`
-- stay system-only, reached only through these SECURITY DEFINER functions as the system. Counts,
-- hours and size classes only: no content, no PII.
--
-- A start recorded while the same box has a run open from the last minute is the second half of
-- a race (the gateway's wake on the first message and the worker's turn both resumed the box): it
-- updates the class but adds no second row.
CREATE OR REPLACE FUNCTION app_private.box_record_start(
  p_id uuid, p_driver text, p_class text, p_reason text, p_resize boolean
) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  BEGIN
    UPDATE app.boxes SET size_class = p_class WHERE id = p_id;
    IF FOUND AND NOT EXISTS (
      SELECT 1 FROM app.box_starts s
        WHERE s.box_id = p_id AND s.stopped_at IS NULL AND s.started_at > now() - interval '1 minute'
    ) THEN
      INSERT INTO app.box_starts (id, box_id, driver, size_class, reason, resize)
        VALUES (uuidv7(), p_id, p_driver, p_class, p_reason, p_resize);
    END IF;
  END
  $$;
--> statement-breakpoint
-- Closes the box's latest open run: the manager stopped it.
CREATE FUNCTION app_private.box_record_stop(p_id uuid) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  BEGIN
    UPDATE app.box_starts SET stopped_at = now()
      WHERE id = (
        SELECT s.id FROM app.box_starts s
          WHERE s.box_id = p_id AND s.stopped_at IS NULL
          ORDER BY s.started_at DESC LIMIT 1
      );
  END
  $$;
--> statement-breakpoint
-- The household's turns for its warm window: per local hour of day (in the admin's time zone,
-- UTC if that zone is unknown) since `p_since`, and how many started since `p_recent`.
CREATE FUNCTION app_private.box_activity(p_id uuid, p_since timestamptz, p_recent timestamptz)
  RETURNS TABLE (time_zone text, turns_by_hour integer[], recent_turns integer)
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  DECLARE
    v_household uuid;
    v_tz text;
  BEGIN
    SELECT b.household_id INTO v_household FROM app.boxes b WHERE b.id = p_id;
    IF v_household IS NULL THEN
      RETURN;
    END IF;
    SELECT u.time_zone INTO v_tz FROM app.household_members m
      JOIN app.users u ON u.id = m.user_id
      WHERE m.household_id = v_household AND m.role = 'admin'
      LIMIT 1;
    IF v_tz IS NULL OR NOT EXISTS (SELECT 1 FROM pg_timezone_names z WHERE z.name = v_tz) THEN
      v_tz := 'UTC';
    END IF;
    RETURN QUERY
    WITH members AS (
      SELECT m.user_id FROM app.household_members m
        WHERE m.household_id = v_household AND m.user_id IS NOT NULL
    ), recent AS (
      SELECT t.created_at FROM app.turns t
        WHERE t.user_id IN (SELECT user_id FROM members) AND t.created_at >= p_since
    ), hours AS (
      SELECT extract(hour FROM r.created_at AT TIME ZONE v_tz)::integer AS h, count(*)::integer AS n
        FROM recent r GROUP BY 1
    )
    SELECT
      v_tz,
      (SELECT array_agg(coalesce(hours.n, 0) ORDER BY g.h)
        FROM generate_series(0, 23) AS g(h) LEFT JOIN hours ON hours.h = g.h),
      (SELECT count(*)::integer FROM recent WHERE recent.created_at >= p_recent);
  END
  $$;
--> statement-breakpoint
-- Awake hours by class across the fleet since `p_since` (the month), for the cost cap, and starts
-- since `p_starts_since` (the start limit). A run still open counts to now while its box runs and
-- is its latest; any other open run (a crash, the substrate's own stop) counts at most `p_max_open`.
CREATE FUNCTION app_private.box_fleet_usage(
  p_since timestamptz, p_starts_since timestamptz, p_max_open interval
) RETURNS TABLE (small_hours double precision, standard_hours double precision,
  large_hours double precision, starts integer)
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  BEGIN
    RETURN QUERY
    WITH runs AS (
      SELECT s.size_class,
        greatest(s.started_at, p_since) AS from_at,
        CASE
          WHEN s.stopped_at IS NOT NULL THEN s.stopped_at
          WHEN b.status = 'running' AND s.id = (
            SELECT s2.id FROM app.box_starts s2 WHERE s2.box_id = s.box_id
              ORDER BY s2.started_at DESC LIMIT 1
          ) THEN now()
          ELSE least(s.started_at + p_max_open, now())
        END AS to_at
      FROM app.box_starts s JOIN app.boxes b ON b.id = s.box_id
      WHERE coalesce(s.stopped_at, now()) > p_since
    ), hours AS (
      SELECT r.size_class, extract(epoch FROM (r.to_at - r.from_at)) / 3600.0 AS h
        FROM runs r WHERE r.to_at > r.from_at
    )
    SELECT
      coalesce(sum(h) FILTER (WHERE size_class = 'small'), 0)::double precision,
      coalesce(sum(h) FILTER (WHERE size_class = 'standard'), 0)::double precision,
      coalesce(sum(h) FILTER (WHERE size_class = 'large'), 0)::double precision,
      (SELECT count(*)::integer FROM app.box_starts s WHERE s.started_at > p_starts_since)
    FROM hours;
  END
  $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION
  app_private.box_record_stop(uuid),
  app_private.box_activity(uuid, timestamptz, timestamptz),
  app_private.box_fleet_usage(timestamptz, timestamptz, interval)
  FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION
  app_private.box_record_stop(uuid),
  app_private.box_activity(uuid, timestamptz, timestamptz),
  app_private.box_fleet_usage(timestamptz, timestamptz, interval)
  TO rift_app;
