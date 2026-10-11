-- Messaging: RLS for owners too, gateway entry points, grants (ADR-0002, ADR-0007).
ALTER TABLE app.conversations FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE app.messages FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE app.outbox_messages FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE app.reminders FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE app.lists FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE app.list_items FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE app.notes FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE TRIGGER conversations_touch BEFORE UPDATE ON app.conversations
  FOR EACH ROW EXECUTE FUNCTION app_private.touch_updated_at();
--> statement-breakpoint
CREATE TRIGGER outbox_touch BEFORE UPDATE ON app.outbox_messages
  FOR EACH ROW EXECUTE FUNCTION app_private.touch_updated_at();
--> statement-breakpoint
CREATE TRIGGER reminders_touch BEFORE UPDATE ON app.reminders
  FOR EACH ROW EXECUTE FUNCTION app_private.touch_updated_at();
--> statement-breakpoint
CREATE TRIGGER lists_touch BEFORE UPDATE ON app.lists
  FOR EACH ROW EXECUTE FUNCTION app_private.touch_updated_at();
--> statement-breakpoint
CREATE TRIGGER list_items_touch BEFORE UPDATE ON app.list_items
  FOR EACH ROW EXECUTE FUNCTION app_private.touch_updated_at();
--> statement-breakpoint
CREATE TRIGGER notes_touch BEFORE UPDATE ON app.notes
  FOR EACH ROW EXECUTE FUNCTION app_private.touch_updated_at();
--> statement-breakpoint

-- Gateway: store an inbound message from a known sender. 1:1 messages are kept only for a verified
-- identity; group messages only for a group Rift has confirmed and not left. Unknown senders store
-- nothing (the gateway sends at most the waitlist reply). Redeliveries are ignored.
CREATE FUNCTION app_private.gw_record_inbound(
  p_channel app.channel, p_shard integer, p_sender text, p_group_external_id text,
  p_channel_message_id text, p_text text, p_media jsonb, p_reply_to text, p_forwarded boolean,
  p_addressed boolean, p_sent_at timestamptz, p_message_id uuid, p_conversation_id uuid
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
      sender_user_id, text, media, reply_to_channel_message_id, forwarded, addressed_to_rift, sent_at)
    VALUES (p_message_id, v_conv, 'inbound', p_channel_message_id, p_sender, v_user, coalesce(p_text, ''),
      coalesce(p_media, '[]'::jsonb), p_reply_to, p_forwarded, p_addressed, p_sent_at)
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

-- Reply-first facts for a send target (ADR-0002 §3): a person has messaged Rift on this channel,
-- or a group is confirmed and Rift is still in it.
CREATE FUNCTION app_private.gw_has_messaged(
  p_channel app.channel, p_external_id text, p_is_group boolean
) RETURNS boolean
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  BEGIN
    IF p_is_group THEN
      RETURN EXISTS (SELECT 1 FROM app.chat_groups g
        WHERE g.external_id = p_external_id AND g.confirmed_at IS NOT NULL AND g.left_at IS NULL);
    END IF;
    RETURN EXISTS (
      SELECT 1 FROM app.messages m JOIN app.conversations c ON c.id = m.conversation_id
      WHERE c.channel = p_channel AND m.direction = 'inbound' AND m.sender_external_id = p_external_id
    ) OR EXISTS (
      SELECT 1 FROM app.channel_identities ci
      WHERE ci.channel = p_channel AND ci.external_id = p_external_id AND ci.verified_at IS NOT NULL
    );
  END
  $$;
--> statement-breakpoint

-- Gateway: claim queued messages for a shard, oldest first; SKIP LOCKED so two gateways never
-- send the same message.
CREATE FUNCTION app_private.gw_claim_outbox(p_shard integer, p_limit integer)
  RETURNS TABLE (id uuid, user_id uuid, channel app.channel, to_external_id text, group_external_id text,
    payload jsonb, idempotency_key text, proactive boolean)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  #variable_conflict use_column
  BEGIN
    RETURN QUERY
    WITH picked AS (
      SELECT o.id FROM app.outbox_messages o JOIN app.conversations c ON c.id = o.conversation_id
      WHERE o.status = 'queued' AND c.shard = p_shard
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

-- Gateway: record the result. A sent message is also stored as an outbound message.
CREATE FUNCTION app_private.gw_finish_outbox(
  p_id uuid, p_status app.outbox_status, p_channel_message_id text, p_error text, p_message_id uuid
) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  DECLARE v app.outbox_messages%ROWTYPE;
  BEGIN
    IF p_status NOT IN ('queued', 'sent', 'failed', 'blocked') THEN
      RAISE EXCEPTION 'gw_finish_outbox: bad status %', p_status;
    END IF;
    UPDATE app.outbox_messages SET status = p_status, channel_message_id = p_channel_message_id, error = p_error
    WHERE id = p_id AND status = 'sending'
    RETURNING * INTO v;
    IF FOUND AND p_status = 'sent' THEN
      INSERT INTO app.messages (id, conversation_id, direction, channel_message_id, text, sent_at)
      VALUES (p_message_id, v.conversation_id, 'outbound', p_channel_message_id,
        coalesce(v.payload->>'text', ''), now())
      ON CONFLICT (conversation_id, channel_message_id) DO NOTHING;
    END IF;
  END
  $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION
  app_private.gw_record_inbound(app.channel, integer, text, text, text, text, jsonb, text, boolean, boolean, timestamptz, uuid, uuid),
  app_private.gw_has_messaged(app.channel, text, boolean),
  app_private.gw_claim_outbox(integer, integer),
  app_private.gw_finish_outbox(uuid, app.outbox_status, text, text, uuid)
  FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION
  app_private.gw_record_inbound(app.channel, integer, text, text, text, text, jsonb, text, boolean, boolean, timestamptz, uuid, uuid),
  app_private.gw_has_messaged(app.channel, text, boolean),
  app_private.gw_claim_outbox(integer, integer),
  app_private.gw_finish_outbox(uuid, app.outbox_status, text, text, uuid)
  TO rift_app;
--> statement-breakpoint
GRANT SELECT ON app.conversations, app.messages TO rift_app;
--> statement-breakpoint
GRANT SELECT, INSERT ON app.outbox_messages TO rift_app;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON app.reminders, app.lists, app.list_items, app.notes TO rift_app;
--> statement-breakpoint
GRANT DELETE ON app.list_items TO rift_app;
