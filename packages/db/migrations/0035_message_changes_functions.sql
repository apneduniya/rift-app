-- Reactions, edits and deletes for everyone (ADR-0002 as built). The gateway records them only
-- through these SECURITY DEFINER functions; RLS on app.messages is unchanged.

-- gw_record_inbound gains p_reaction: an emoji reaction to p_reply_to, stored as its own row.
DROP FUNCTION app_private.gw_record_inbound(app.channel, integer, text, text, text, text, jsonb, text, boolean, boolean, timestamptz, uuid, uuid);
--> statement-breakpoint
CREATE FUNCTION app_private.gw_record_inbound(
  p_channel app.channel, p_shard integer, p_sender text, p_group_external_id text,
  p_channel_message_id text, p_text text, p_media jsonb, p_reply_to text, p_forwarded boolean,
  p_addressed boolean, p_sent_at timestamptz, p_message_id uuid, p_conversation_id uuid,
  p_reaction text DEFAULT NULL
) RETURNS TABLE (user_id uuid, conversation_id uuid, message_id uuid, is_new boolean)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  #variable_conflict use_column
  DECLARE
    v_user uuid;
    v_group uuid;
    v_conv uuid;
    v_inserted uuid;
  BEGIN
    SELECT ci.user_id INTO v_user FROM app.channel_identities ci
    WHERE ci.channel = p_channel AND ci.external_id = p_sender AND ci.verified_at IS NOT NULL;

    IF p_group_external_id IS NULL THEN
      IF v_user IS NULL THEN
        RETURN;
      END IF;
      INSERT INTO app.conversations AS c (id, channel, shard, external_chat_id, user_id, last_message_at)
      VALUES (p_conversation_id, p_channel, p_shard, p_sender, v_user, p_sent_at)
      ON CONFLICT (channel, shard, external_chat_id)
        DO UPDATE SET last_message_at = greatest(c.last_message_at, excluded.last_message_at)
      RETURNING c.id INTO v_conv;
    ELSE
      SELECT g.id INTO v_group FROM app.chat_groups g
      WHERE g.external_id = p_group_external_id AND g.confirmed_at IS NOT NULL AND g.left_at IS NULL;
      IF v_group IS NULL THEN
        RETURN;
      END IF;
      INSERT INTO app.conversations AS c (id, channel, shard, external_chat_id, group_id, last_message_at)
      VALUES (p_conversation_id, p_channel, p_shard, p_group_external_id, v_group, p_sent_at)
      ON CONFLICT (channel, shard, external_chat_id)
        DO UPDATE SET last_message_at = greatest(c.last_message_at, excluded.last_message_at)
      RETURNING c.id INTO v_conv;
    END IF;

    INSERT INTO app.messages (id, conversation_id, direction, channel_message_id, sender_external_id,
      sender_user_id, text, media, reply_to_channel_message_id, forwarded, addressed_to_rift, reaction, sent_at)
    VALUES (p_message_id, v_conv, 'inbound', p_channel_message_id, p_sender, v_user, coalesce(p_text, ''),
      coalesce(p_media, '[]'::jsonb), p_reply_to, p_forwarded, p_addressed, p_reaction, p_sent_at)
    ON CONFLICT (conversation_id, channel_message_id) DO NOTHING
    RETURNING id INTO v_inserted;

    user_id := v_user;
    conversation_id := v_conv;
    message_id := coalesce(v_inserted, (SELECT m.id FROM app.messages m
      WHERE m.conversation_id = v_conv AND m.channel_message_id = p_channel_message_id));
    is_new := v_inserted IS NOT NULL;
    RETURN NEXT;
  END
  $$;
--> statement-breakpoint

-- The sender edited a message. Gated like gw_record_inbound (verified sender, or a confirmed group
-- Rift is still in) and only the author's own messages. Not answered yet (no turn has taken it):
-- the stored text is replaced in place, in one UPDATE so a turn opening at the same time either
-- sees the new text or leaves it to the second branch. Already answered: the original stays as
-- Rift saw it and the new text is recorded as its own message (`revision_of` = the original),
-- idempotent on the edit's own channel id, so the next turn can react to the correction.
-- An edit never makes an unaddressed group message addressed unless the edit itself mentions Rift.
CREATE FUNCTION app_private.gw_edit_inbound(
  p_channel app.channel, p_shard integer, p_sender text, p_group_external_id text,
  p_target_id text, p_edit_id text, p_text text, p_addressed boolean, p_sent_at timestamptz,
  p_message_id uuid
) RETURNS TABLE (user_id uuid, conversation_id uuid, message_id uuid, outcome text, addressed boolean)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  #variable_conflict use_column
  DECLARE
    v_user uuid;
    v_conv uuid;
    v_orig app.messages%ROWTYPE;
    v_inserted uuid;
  BEGIN
    SELECT ci.user_id INTO v_user FROM app.channel_identities ci
    WHERE ci.channel = p_channel AND ci.external_id = p_sender AND ci.verified_at IS NOT NULL;

    IF p_group_external_id IS NULL THEN
      IF v_user IS NULL THEN
        RETURN;
      END IF;
      SELECT c.id INTO v_conv FROM app.conversations c
      WHERE c.channel = p_channel AND c.shard = p_shard AND c.external_chat_id = p_sender
        AND c.group_id IS NULL;
    ELSE
      SELECT c.id INTO v_conv FROM app.conversations c
      JOIN app.chat_groups g ON g.id = c.group_id
      WHERE c.channel = p_channel AND c.shard = p_shard AND c.external_chat_id = p_group_external_id
        AND g.confirmed_at IS NOT NULL AND g.left_at IS NULL;
    END IF;
    IF v_conv IS NULL THEN
      RETURN;
    END IF;

    UPDATE app.messages m
    SET text = coalesce(p_text, ''), addressed_to_rift = m.addressed_to_rift OR p_addressed
    WHERE m.conversation_id = v_conv AND m.channel_message_id = p_target_id
      AND m.direction = 'inbound' AND m.sender_external_id = p_sender
      AND m.deleted_at IS NULL AND m.reaction IS NULL AND m.turn_id IS NULL
    RETURNING * INTO v_orig;
    IF FOUND THEN
      user_id := v_user;
      conversation_id := v_conv;
      message_id := v_orig.id;
      outcome := 'updated';
      addressed := v_orig.addressed_to_rift;
      RETURN NEXT;
      RETURN;
    END IF;

    SELECT * INTO v_orig FROM app.messages m
    WHERE m.conversation_id = v_conv AND m.channel_message_id = p_target_id
      AND m.direction = 'inbound' AND m.sender_external_id = p_sender
      AND m.deleted_at IS NULL AND m.reaction IS NULL;
    IF NOT FOUND THEN
      RETURN;
    END IF;

    INSERT INTO app.messages (id, conversation_id, direction, channel_message_id, sender_external_id,
      sender_user_id, text, media, reply_to_channel_message_id, revision_of, forwarded,
      addressed_to_rift, sent_at)
    VALUES (p_message_id, v_conv, 'inbound', p_edit_id, p_sender, v_orig.sender_user_id,
      coalesce(p_text, ''), '[]'::jsonb, p_target_id, p_target_id, v_orig.forwarded,
      v_orig.addressed_to_rift OR p_addressed, p_sent_at)
    ON CONFLICT (conversation_id, channel_message_id) DO NOTHING
    RETURNING id INTO v_inserted;

    user_id := v_user;
    conversation_id := v_conv;
    message_id := coalesce(v_inserted, (SELECT m.id FROM app.messages m
      WHERE m.conversation_id = v_conv AND m.channel_message_id = p_edit_id));
    outcome := CASE WHEN v_inserted IS NULL THEN 'duplicate' ELSE 'recorded' END;
    addressed := v_orig.addressed_to_rift OR p_addressed;
    RETURN NEXT;
  END
  $$;
--> statement-breakpoint

-- "Delete for everyone": wipe Rift's copy of the message (and any "[edited]" copy of it), keeping
-- only a `deleted_at` marker. Deliberately not gated on verification or group state, so a delete
-- still redacts after Rift has left a group or the sender's identity changed. In a group the
-- deleter may be an admin rather than the author; any delete WhatsApp delivers in that chat is
-- honoured (over-redacting is the safe failure). Returns how many rows were redacted.
CREATE FUNCTION app_private.gw_redact_inbound(
  p_channel app.channel, p_shard integer, p_sender text, p_group_external_id text,
  p_target_id text
) RETURNS integer
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  DECLARE
    v_conv uuid;
    v_count integer;
  BEGIN
    SELECT c.id INTO v_conv FROM app.conversations c
    WHERE c.channel = p_channel AND c.shard = p_shard
      AND c.external_chat_id = coalesce(p_group_external_id, p_sender)
      AND (p_group_external_id IS NULL) = (c.group_id IS NULL);
    IF v_conv IS NULL THEN
      RETURN 0;
    END IF;
    UPDATE app.messages m
    SET text = '', media = '[]'::jsonb, deleted_at = now()
    WHERE m.conversation_id = v_conv AND m.direction = 'inbound' AND m.deleted_at IS NULL
      AND (m.channel_message_id = p_target_id OR m.revision_of = p_target_id)
      AND (p_group_external_id IS NOT NULL OR m.sender_external_id = p_sender);
    GET DIAGNOSTICS v_count = ROW_COUNT;
    RETURN v_count;
  END
  $$;
--> statement-breakpoint

-- gw_finish_outbox: a sent reaction is stored as "[reacted 👍]" on the message it reacts to.
CREATE OR REPLACE FUNCTION app_private.gw_finish_outbox(
  p_id uuid, p_status app.outbox_status, p_channel_message_id text, p_error text, p_message_id uuid
) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  DECLARE
    v app.outbox_messages%ROWTYPE;
    v_emoji text;
  BEGIN
    IF p_status NOT IN ('queued', 'sent', 'failed', 'blocked') THEN
      RAISE EXCEPTION 'gw_finish_outbox: bad status %', p_status;
    END IF;
    UPDATE app.outbox_messages SET status = p_status, channel_message_id = p_channel_message_id, error = p_error
    WHERE id = p_id AND status = 'sending'
    RETURNING * INTO v;
    IF FOUND AND p_status = 'sent' THEN
      v_emoji := v.payload->'reaction'->>'emoji';
      INSERT INTO app.messages (id, conversation_id, direction, channel_message_id, text, reaction,
        reply_to_channel_message_id, sent_at)
      VALUES (p_message_id, v.conversation_id, 'outbound', p_channel_message_id,
        CASE WHEN v_emoji IS NULL THEN coalesce(v.payload->>'text', '') ELSE '[reacted ' || v_emoji || ']' END,
        v_emoji, v.payload->'reaction'->>'messageId', now())
      ON CONFLICT (conversation_id, channel_message_id) DO NOTHING;
    END IF;
  END
  $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION
  app_private.gw_record_inbound(app.channel, integer, text, text, text, text, jsonb, text, boolean, boolean, timestamptz, uuid, uuid, text),
  app_private.gw_edit_inbound(app.channel, integer, text, text, text, text, text, boolean, timestamptz, uuid),
  app_private.gw_redact_inbound(app.channel, integer, text, text, text)
  FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION
  app_private.gw_record_inbound(app.channel, integer, text, text, text, text, jsonb, text, boolean, boolean, timestamptz, uuid, uuid, text),
  app_private.gw_edit_inbound(app.channel, integer, text, text, text, text, text, boolean, timestamptz, uuid),
  app_private.gw_redact_inbound(app.channel, integer, text, text, text)
  TO rift_app;
