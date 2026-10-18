-- Profile scan (ADR-0023): one person's own scan, candidates and their sources. Owner-only RLS,
-- forced for table owners too; the worker's sweep sees only ids, through one SECURITY DEFINER
-- function that claims queued scans.
ALTER TABLE app.profile_scans FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE app.profile_candidates FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE app.profile_candidate_sources FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE TRIGGER profile_scans_touch BEFORE UPDATE ON app.profile_scans FOR EACH ROW EXECUTE FUNCTION app_private.touch_updated_at();
--> statement-breakpoint
CREATE TRIGGER profile_candidates_touch BEFORE UPDATE ON app.profile_candidates FOR EACH ROW EXECUTE FUNCTION app_private.touch_updated_at();
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON app.profile_scans, app.profile_candidates, app.profile_candidate_sources TO rift_app;
--> statement-breakpoint

-- The worker's sweep: queued scans (from the last 7 days) whose claim is missing or has lapsed,
-- oldest first. Claiming stamps `claimed_at`, so two sweeps never start the same scan at once; a
-- scan left queued (no AI plan yet) is offered again once the claim lapses. Ids only.
CREATE FUNCTION app_private.profile_scans_claim(p_limit integer, p_lapse interval)
  RETURNS TABLE (id uuid, user_id uuid, claimed_at timestamptz)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  #variable_conflict use_column
  BEGIN
    RETURN QUERY
      WITH picked AS (
        SELECT s.id FROM app.profile_scans s
        WHERE s.status = 'queued' AND s.created_at > now() - interval '7 days'
          AND (s.claimed_at IS NULL OR s.claimed_at < now() - p_lapse)
        ORDER BY s.created_at
        LIMIT p_limit
        FOR UPDATE SKIP LOCKED
      )
      UPDATE app.profile_scans s SET claimed_at = now()
      FROM picked WHERE s.id = picked.id
      RETURNING s.id, s.user_id, s.claimed_at;
  END
  $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_private.profile_scans_claim(integer, interval) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_private.profile_scans_claim(integer, interval) TO rift_app;
