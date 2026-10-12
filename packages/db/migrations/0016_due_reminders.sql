-- Reminder sweep (ADR-0006): the worker finds due reminders across users through this one narrow
-- function, then handles each inside that user's own RLS transaction.
CREATE FUNCTION app_private.due_reminders(p_until timestamptz, p_limit integer)
  RETURNS TABLE (id uuid, user_id uuid)
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  #variable_conflict use_column
  BEGIN
    RETURN QUERY
      SELECT r.id, r.user_id FROM app.reminders r
      WHERE r.status = 'scheduled' AND r.due_at <= p_until
      ORDER BY r.due_at
      LIMIT p_limit;
  END
  $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_private.due_reminders(timestamptz, integer) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_private.due_reminders(timestamptz, integer) TO rift_app;
