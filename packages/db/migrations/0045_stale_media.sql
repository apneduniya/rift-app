-- Attachments the gateway lost mid-hand-off (ADR-0014 as built): a restart or a crash leaves a
-- message `pending`, and turns stop before it, so nothing else in that chat would be answered.
-- This marks such attachments failed (reason "timeout") on one shard's conversations and returns
-- the messages, so the gateway can start a turn for each. Deleted messages are skipped.
CREATE FUNCTION app_private.gw_fail_stale_media(p_shard integer, p_before timestamptz)
RETURNS TABLE (message_id uuid, conversation_id uuid, user_id uuid)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  #variable_conflict use_column
  BEGIN
    RETURN QUERY
    UPDATE app.messages m
    SET media = (
      SELECT jsonb_agg(
        CASE WHEN e->>'state' = 'pending'
          THEN e || '{"state": "failed", "reason": "timeout"}'::jsonb ELSE e END
        ORDER BY i)
      FROM jsonb_array_elements(m.media) WITH ORDINALITY AS a(e, i)
    )
    FROM app.conversations c
    WHERE c.id = m.conversation_id AND c.shard = p_shard
      AND m.direction = 'inbound' AND m.deleted_at IS NULL AND m.sent_at < p_before
      AND m.media @> '[{"state": "pending"}]'::jsonb
    RETURNING m.id, m.conversation_id, m.sender_user_id;
  END
  $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_private.gw_fail_stale_media(integer, timestamptz) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_private.gw_fail_stale_media(integer, timestamptz) TO rift_app;
