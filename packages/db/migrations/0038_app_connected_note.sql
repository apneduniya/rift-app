-- After someone connects an app from a chat link (ADR-0019), a note goes into their own private
-- conversation so the next turn can finish what they asked for. Only the conversation's owner
-- (the current user) can add it, and one note per connected account.
CREATE FUNCTION app_private.note_app_connected(p_conversation uuid, p_app_name text, p_account text)
  RETURNS boolean
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  DECLARE v_user uuid := app_private.current_user_id();
  BEGIN
    IF v_user IS NULL OR length(p_app_name) > 60 OR length(p_account) > 200 THEN
      RETURN false;
    END IF;
    IF NOT EXISTS (
      SELECT 1 FROM app.conversations c
      WHERE c.id = p_conversation AND c.user_id = v_user AND c.group_id IS NULL
    ) THEN
      RETURN false;
    END IF;
    INSERT INTO app.messages (id, conversation_id, direction, channel_message_id, sender_user_id,
                              text, addressed_to_rift, sent_at)
    VALUES (uuidv7(), p_conversation, 'inbound', 'rift:connected:' || p_account, v_user,
            '[connected: ' || p_app_name || ']', true, now())
    ON CONFLICT (conversation_id, channel_message_id) DO NOTHING;
    RETURN FOUND;
  END
  $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_private.note_app_connected(uuid, text, text) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_private.note_app_connected(uuid, text, text) TO rift_app;
