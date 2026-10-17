-- Media handed to the household box (ADR-0014 as built). The gateway records what it did with an
-- inbound message's attachment (box path, state) and, for a voice note, the transcript as the
-- message text. Media bytes never reach Postgres. Only through this SECURITY DEFINER function;
-- rift_app still has no UPDATE on app.messages beyond turn_id.
--
-- p_answered: Otie already replied with a fixed message (a note over 10 minutes, one it couldn't
-- make out), so the message no longer waits for a turn (addressed_to_rift = false). It stays in
-- the conversation history.
-- Deleted messages are never touched, so a late transcript can't bring one back.
CREATE FUNCTION app_private.gw_set_message_media(
  p_message_id uuid, p_media jsonb, p_text text, p_answered boolean
) RETURNS boolean
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  BEGIN
    IF jsonb_typeof(p_media) IS DISTINCT FROM 'array' THEN
      RAISE EXCEPTION 'gw_set_message_media: media must be a JSON array';
    END IF;
    UPDATE app.messages m
    SET media = p_media,
        text = coalesce(p_text, m.text),
        addressed_to_rift = CASE WHEN p_answered THEN false ELSE m.addressed_to_rift END
    WHERE m.id = p_message_id AND m.direction = 'inbound' AND m.deleted_at IS NULL;
    RETURN FOUND;
  END
  $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_private.gw_set_message_media(uuid, jsonb, text, boolean) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_private.gw_set_message_media(uuid, jsonb, text, boolean) TO rift_app;
