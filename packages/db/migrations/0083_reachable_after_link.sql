-- A family member can be asked in their own chat once they have messaged Otie, by the same rule
-- the gateway's reply-first gate uses (ADR-0002 §3, ADR-0015): an inbound message from their
-- number, or a number verified by the link message they sent themselves. The link message is
-- never stored (it carries the one-time code), so requiring a stored inbound row made a parent
-- who had just linked unreachable until they wrote a second time (live run 2). Rows Otie writes
-- itself (outbound messages, the "[connected: …]" note, which has no sender number) never count.
CREATE OR REPLACE FUNCTION app_private.week_member_reachable(p_member uuid) RETURNS boolean
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  DECLARE v_me app.household_members%ROWTYPE := app_private.week_me();
  BEGIN
    RETURN EXISTS (
      SELECT 1 FROM app.household_members m
      JOIN app.conversations c
        ON c.user_id = m.user_id AND c.group_id IS NULL AND c.channel = 'whatsapp'
      JOIN app.channel_identities ci
        ON ci.user_id = m.user_id AND ci.channel = c.channel AND ci.external_id = c.external_chat_id
      WHERE m.id = p_member AND m.household_id = v_me.household_id
        AND app_private.gw_has_messaged(c.channel, c.external_chat_id, false));
  END
  $$;
