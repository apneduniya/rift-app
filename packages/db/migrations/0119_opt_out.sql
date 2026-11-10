-- STOP and START (OT-002, ADR-0002 §3 as built): a person who sends STOP gets nothing queued from
-- Otie (reminders, alerts, summaries, routine results, task notices, replies) until they send START.
-- A column on an existing RLS table (owner-read policy unchanged); only the gateway changes it.
ALTER TABLE "app"."channel_identities" ADD COLUMN "opted_out_at" timestamp with time zone;
--> statement-breakpoint

-- 'unknown' (no identity: a stranger), 'in' or 'out' for a sender.
CREATE FUNCTION app_private.gw_opt_state(p_channel app.channel, p_external_id text)
  RETURNS text
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
    SELECT coalesce(
      (SELECT CASE WHEN ci.opted_out_at IS NULL THEN 'in' ELSE 'out' END
         FROM app.channel_identities ci
         WHERE ci.channel = p_channel AND ci.external_id = p_external_id),
      'unknown');
  $$;
--> statement-breakpoint

-- STOP (p_out) or START, with the message's own send time (`p_at`); false when the sender has no
-- identity, or for a START sent before the STOP in force (a stale redelivery never undoes a later
-- STOP). START first drops what fell due while they were opted out and was never claimed (the
-- gateway was disconnected), as a claim would.
CREATE FUNCTION app_private.gw_set_opted_out(
  p_channel app.channel, p_external_id text, p_out boolean, p_at timestamptz
) RETURNS boolean
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  BEGIN
    IF NOT p_out THEN
      IF EXISTS (SELECT 1 FROM app.channel_identities
          WHERE channel = p_channel AND external_id = p_external_id AND opted_out_at >= p_at) THEN
        RETURN false;
      END IF;
      UPDATE app.outbox_messages o SET status = 'blocked', error = 'opted_out'
      FROM app.conversations c, app.channel_identities ci
      WHERE c.id = o.conversation_id AND o.status = 'queued'
        AND (o.deliver_after IS NULL OR o.deliver_after <= now())
        AND c.group_id IS NULL AND c.channel = p_channel AND c.external_chat_id = p_external_id
        AND ci.channel = p_channel AND ci.external_id = p_external_id AND ci.opted_out_at IS NOT NULL;
    END IF;
    UPDATE app.channel_identities
      SET opted_out_at = CASE WHEN p_out THEN greatest(opted_out_at, p_at) END, updated_at = now()
      WHERE channel = p_channel AND external_id = p_external_id;
    RETURN FOUND;
  END
  $$;
--> statement-breakpoint

-- The outbox's one exit: due rows for a private chat whose number opted out are finished `blocked`
-- with `opted_out` (dropped, never sent later, whether proactive or not), then the rest is claimed
-- as before (0027).
CREATE OR REPLACE FUNCTION app_private.gw_claim_outbox(p_shard integer, p_limit integer)
  RETURNS TABLE (id uuid, user_id uuid, channel app.channel, to_external_id text, group_external_id text,
    payload jsonb, idempotency_key text, proactive boolean)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  #variable_conflict use_column
  BEGIN
    UPDATE app.outbox_messages o SET status = 'blocked', error = 'opted_out'
    FROM app.conversations c, app.channel_identities ci
    WHERE c.id = o.conversation_id AND o.status = 'queued' AND c.shard = p_shard
      AND (o.deliver_after IS NULL OR o.deliver_after <= now())
      AND c.group_id IS NULL AND ci.channel = c.channel AND ci.external_id = c.external_chat_id
      AND ci.opted_out_at IS NOT NULL;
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
REVOKE ALL ON FUNCTION
  app_private.gw_opt_state(app.channel, text),
  app_private.gw_set_opted_out(app.channel, text, boolean, timestamptz)
  FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION
  app_private.gw_opt_state(app.channel, text),
  app_private.gw_set_opted_out(app.channel, text, boolean, timestamptz)
  TO rift_app;
