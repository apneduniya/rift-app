-- The person's own chat exists from the moment their number is linked (ADR-0015), not only from
-- their first stored message. Turns that start before anyone writes again, such as the profile
-- scan during sign-up (ADR-0023), need a conversation to run in. No message is stored: the link
-- message itself carries the one-time code and stays out of history.
CREATE FUNCTION app_private.gw_open_chat(
  p_channel app.channel, p_shard integer, p_sender text, p_conversation_id uuid
) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  DECLARE
    v_user uuid;
    v_conv uuid;
  BEGIN
    SELECT ci.user_id INTO v_user FROM app.channel_identities ci
    WHERE ci.channel = p_channel AND ci.external_id = p_sender AND ci.verified_at IS NOT NULL;
    IF v_user IS NULL THEN
      RETURN NULL;
    END IF;
    INSERT INTO app.conversations AS c (id, channel, shard, external_chat_id, user_id, last_message_at)
    VALUES (p_conversation_id, p_channel, p_shard, p_sender, v_user, now())
    ON CONFLICT (channel, shard, external_chat_id) DO NOTHING;
    SELECT c.id INTO v_conv FROM app.conversations c
    WHERE c.channel = p_channel AND c.shard = p_shard AND c.external_chat_id = p_sender;
    RETURN v_conv;
  END
  $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_private.gw_open_chat(app.channel, integer, text, uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_private.gw_open_chat(app.channel, integer, text, uuid) TO rift_app;
