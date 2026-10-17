-- Portal settings and recent actions (ADR-0006, ADR-0010 as built 2026-10-18).
-- A member may change their own summary time and level, quiet hours and email backup choice, as
-- with colour, style and the summary on/off (policy household_members_self_update).
GRANT UPDATE (summary_at, summary_level, quiet_start, quiet_end, email_backup)
  ON app.household_members TO rift_app;
--> statement-breakpoint
-- Undo marks the action undone (claimed before the inverse write runs, released if it fails).
GRANT UPDATE (undone_at) ON app.action_executions TO rift_app;
--> statement-breakpoint

-- People whose daily summary routine doesn't match their settings yet: none at all, on when the
-- summary is off (or the other way round), another time or time zone, or active without a next
-- run. The worker reconciles each one in that person's own RLS. Signed-up people with their own
-- chat only (never child profiles).
CREATE FUNCTION app_private.daily_summaries_to_sync(p_limit integer)
  RETURNS TABLE (user_id uuid)
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  #variable_conflict use_column
  BEGIN
    RETURN QUERY
      SELECT m.user_id FROM app.household_members m
      JOIN app.users u ON u.id = m.user_id
      LEFT JOIN LATERAL (
        SELECT r.status, r.schedule_at, r.time_zone, r.next_run_at FROM app.routines r
        WHERE r.user_id = m.user_id AND r.template_slug = 'daily-summary'
          AND r.status <> 'deleted'
        ORDER BY r.created_at LIMIT 1
      ) r ON true
      WHERE m.user_id IS NOT NULL AND u.status = 'active'
        AND (r.status IS NULL
          OR (r.status = 'active') <> m.daily_summary
          OR r.schedule_at IS DISTINCT FROM m.summary_at
          OR r.time_zone <> u.time_zone
          OR (r.status = 'active' AND r.next_run_at IS NULL))
      LIMIT p_limit;
  END
  $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_private.daily_summaries_to_sync(integer) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_private.daily_summaries_to_sync(integer) TO rift_app;
