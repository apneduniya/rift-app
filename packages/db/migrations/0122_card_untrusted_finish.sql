-- OT-062: an approval card raised in a tainted turn may quote a page or mail. Its outbox payload
-- carries `untrusted: "approval card"`, and the sent message keeps that label, so later turns
-- replay it fenced. As 0120, except for the label.
CREATE OR REPLACE FUNCTION app_private.gw_finish_outbox(
  p_id uuid, p_status app.outbox_status, p_channel_message_id text, p_error text, p_message_id uuid
) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  DECLARE
    v app.outbox_messages%ROWTYPE;
    v_emoji text;
    v_untrusted text;
  BEGIN
    IF p_status NOT IN ('queued', 'sent', 'failed', 'blocked') THEN
      RAISE EXCEPTION 'gw_finish_outbox: bad status %', p_status;
    END IF;
    UPDATE app.outbox_messages SET status = p_status, channel_message_id = p_channel_message_id, error = p_error,
      attempts = CASE WHEN p_status = 'queued' THEN greatest(attempts - 1, 0) ELSE attempts END
    WHERE id = p_id AND status = 'sending'
    RETURNING * INTO v;
    IF FOUND AND p_status = 'sent' THEN
      v_emoji := v.payload->'reaction'->>'emoji';
      -- Any mark at all is kept as outside content; a known label is stored as is, anything else
      -- as 'school portal' (as before).
      v_untrusted := CASE
        WHEN v.payload->>'untrusted' IN ('school portal', 'approval card') THEN v.payload->>'untrusted'
        WHEN v.payload->'untrusted' IS NOT NULL THEN 'school portal'
      END;
      INSERT INTO app.messages (id, conversation_id, direction, channel_message_id, text, reaction,
        reply_to_channel_message_id, untrusted_source, sent_at)
      VALUES (p_message_id, v.conversation_id, 'outbound', p_channel_message_id,
        CASE WHEN v_emoji IS NULL THEN coalesce(v.payload->>'text', '') ELSE '[reacted ' || v_emoji || ']' END,
        v_emoji, v.payload->'reaction'->>'messageId', v_untrusted, now())
      ON CONFLICT (conversation_id, channel_message_id) DO NOTHING;
    END IF;
  END
  $$;
