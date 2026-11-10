-- OT-005: a claim is a 5-minute lease. Only the gateway's drain loop moved a `sending` row on, so a
-- crash, an OOM kill or a shutdown mid-batch left it `sending` forever and it never arrived.
-- `updated_at` is the lease: `outbox_touch` (0013) sets it on every update, so it is the claim's
-- time for as long as the row stays `sending`.

-- Rows already `sending` get a full lease from now, so a deploy doesn't hand back a row the old
-- process is still sending.
UPDATE app.outbox_messages SET updated_at = now() WHERE status = 'sending';
--> statement-breakpoint

-- The outbox's one exit, as 0119, with a first step: this shard's rows claimed over 5 minutes ago
-- go back to `queued` (`stale_sending`), or are finished `failed` with it once claimed 3 times. A
-- handed-back row then meets the opt-out step and the send gate like any other.
CREATE OR REPLACE FUNCTION app_private.gw_claim_outbox(p_shard integer, p_limit integer)
  RETURNS TABLE (id uuid, user_id uuid, channel app.channel, to_external_id text, group_external_id text,
    payload jsonb, idempotency_key text, proactive boolean)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  #variable_conflict use_column
  BEGIN
    UPDATE app.outbox_messages o
      SET status = CASE WHEN o.attempts >= 3 THEN 'failed'::app.outbox_status ELSE 'queued' END,
        error = 'stale_sending', updated_at = now()
    FROM (
      SELECT s.id FROM app.outbox_messages s JOIN app.conversations c ON c.id = s.conversation_id
      WHERE s.status = 'sending' AND c.shard = p_shard AND s.updated_at < now() - interval '5 minutes'
      FOR UPDATE OF s SKIP LOCKED
    ) stale
    WHERE o.id = stale.id;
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
    UPDATE app.outbox_messages o SET status = 'sending', attempts = o.attempts + 1, updated_at = now()
    FROM picked, app.conversations c
    WHERE o.id = picked.id AND c.id = o.conversation_id
    RETURNING o.id, o.user_id, c.channel,
      CASE WHEN c.group_id IS NULL THEN c.external_chat_id END,
      CASE WHEN c.group_id IS NOT NULL THEN c.external_chat_id END,
      o.payload, o.idempotency_key, o.proactive;
  END
  $$;
