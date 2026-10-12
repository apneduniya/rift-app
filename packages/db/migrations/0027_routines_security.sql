-- Routines, runs and pages (updates-and-pages §3.5): RLS for owners too, the sweep, page lookups.
ALTER TABLE app.routines FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE app.routine_runs FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE app.pages FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE TRIGGER routines_touch BEFORE UPDATE ON app.routines FOR EACH ROW EXECUTE FUNCTION app_private.touch_updated_at();
--> statement-breakpoint
CREATE TRIGGER routine_runs_touch BEFORE UPDATE ON app.routine_runs FOR EACH ROW EXECUTE FUNCTION app_private.touch_updated_at();
--> statement-breakpoint
CREATE TRIGGER pages_touch BEFORE UPDATE ON app.pages FOR EACH ROW EXECUTE FUNCTION app_private.touch_updated_at();
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON app.routines, app.routine_runs, app.pages TO rift_app;
--> statement-breakpoint

-- Routine sweep: active routines due by p_until, across users (ids only).
CREATE FUNCTION app_private.due_routines(p_until timestamptz, p_limit integer)
  RETURNS TABLE (id uuid, user_id uuid, next_run_at timestamptz)
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  #variable_conflict use_column
  BEGIN
    RETURN QUERY
      SELECT r.id, r.user_id, r.next_run_at FROM app.routines r
      WHERE r.status = 'active' AND r.next_run_at IS NOT NULL AND r.next_run_at <= p_until
      ORDER BY r.next_run_at
      LIMIT p_limit;
  END
  $$;
--> statement-breakpoint

-- Public page view (/p/<token>): no session, so a narrow lookup by token hash. Returns nothing
-- unless the page is live (not expired or revoked), and counts the view.
CREATE FUNCTION app_private.view_page(p_token_hash text)
  RETURNS TABLE (doc jsonb, title text, created_at timestamptz, expires_at timestamptz)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  #variable_conflict use_column
  BEGIN
    RETURN QUERY
      UPDATE app.pages p SET view_count = p.view_count + 1, last_viewed_at = now()
      WHERE p.token_hash = p_token_hash AND p.revoked_at IS NULL AND p.expires_at > now()
      RETURNING p.doc, p.title, p.created_at, p.expires_at;
  END
  $$;
--> statement-breakpoint

-- The outbox respects `deliver_after`: a brief computed early is sent on the minute.
CREATE OR REPLACE FUNCTION app_private.gw_claim_outbox(p_shard integer, p_limit integer)
  RETURNS TABLE (id uuid, user_id uuid, channel app.channel, to_external_id text, group_external_id text,
    payload jsonb, idempotency_key text, proactive boolean)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  #variable_conflict use_column
  BEGIN
    RETURN QUERY
    WITH picked AS (
      SELECT o.id FROM app.outbox_messages o JOIN app.conversations c ON c.id = o.conversation_id
      WHERE o.status = 'queued' AND c.shard = p_shard AND (o.deliver_after IS NULL OR o.deliver_after <= now())
      ORDER BY o.created_at
      LIMIT p_limit
      FOR UPDATE OF o SKIP LOCKED
    )
    UPDATE app.outbox_messages o SET status = 'sending', attempts = o.attempts + 1
    FROM picked, app.conversations c
    WHERE o.id = picked.id AND c.id = o.conversation_id
    RETURNING o.id, o.user_id, c.channel,
      CASE WHEN c.group_id IS NULL THEN c.external_chat_id END,
      CASE WHEN c.group_id IS NOT NULL THEN c.external_chat_id END,
      o.payload, o.idempotency_key, o.proactive;
  END
  $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_private.due_routines(timestamptz, integer), app_private.view_page(text) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_private.due_routines(timestamptz, integer), app_private.view_page(text) TO rift_app;
