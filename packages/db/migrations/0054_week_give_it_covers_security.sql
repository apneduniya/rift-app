-- Family Week: "Give it" covers removing the owner's own event (ADR-0022 as built; Adarsh,
-- 2026-10-18). When someone asks to take an item ("I'll take it") and the event is on the
-- current owner's own calendar, the ask tells the owner it comes off their calendar. Their yes
-- ("Give it", or a short yes right after the ask) is then their consent for removing exactly that
-- event: it is recorded as an approval answered in chat (`answer_approval_id`, state `executed`,
-- shown in their Approvals history) with the event as it is now (`remove_*`). The toolhost removes
-- it through `runCovered`, which checks the approval and the event again and decides through the
-- policy. In every other case (a parent handing over an event on someone else's calendar, a
-- different calendar owner) nothing is recorded and the calendar's owner gets a card.

-- Same signature as 0047/0052 (grants unchanged). On a yes to a take whose event is on the
-- answering owner's own, shared calendar and moves to someone else's, the answer is recorded as
-- that owner's approval for removing it.
CREATE OR REPLACE FUNCTION app_private.week_answer_handover(
  p_user uuid, p_handover uuid, p_yes boolean, p_outbox_id uuid, p_payload jsonb
) RETURNS boolean
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  DECLARE
    v_h app.week_handovers%ROWTYPE;
    v_answer app.household_members%ROWTYPE;
    v_to app.household_members%ROWTYPE;
    v_item app.week_items%ROWTYPE;
    v_conversation uuid;
    v_moves boolean;
    v_approval uuid;
    v_to_name text;
  BEGIN
    SELECT * INTO v_h FROM app.week_handovers h WHERE h.id = p_handover FOR UPDATE;
    IF NOT FOUND OR v_h.status <> 'asked' OR v_h.created_at <= now() - interval '24 hours' THEN
      RETURN false;
    END IF;
    SELECT * INTO v_answer FROM app.household_members m
    WHERE m.id = coalesce(v_h.answer_member_id, v_h.to_member_id) AND m.user_id = p_user
      AND m.household_id = v_h.household_id;
    SELECT * INTO v_to FROM app.household_members m
    WHERE m.id = v_h.to_member_id AND m.household_id = v_h.household_id;
    SELECT * INTO v_item FROM app.week_items i
    WHERE i.id = v_h.item_id AND i.removed_at IS NULL FOR UPDATE;
    IF v_answer.id IS NULL OR v_to.id IS NULL OR v_item.id IS NULL THEN
      RETURN false;
    END IF;
    IF p_yes THEN
      v_moves := v_to.user_id IS NOT NULL AND v_item.source_user_id <> v_to.user_id;
      PERFORM app_private.week_change_owner(v_item.id, v_to.id);
      -- "I'll take it" answered by the owner of the calendar the event is on: their yes covers
      -- removing it from there (the ask said so). Only for a shared event that moves.
      IF v_moves AND v_answer.id <> v_to.id AND v_item.source_user_id = p_user
         AND v_item.title IS NOT NULL
         AND app_private.week_account_shares(v_item.source_user_id, v_item.toolkit,
                                             v_item.account) THEN
        v_approval := uuidv7();
        SELECT split_part(btrim(coalesce(v_to.display_name, u.display_name, 'them')), ' ', 1)
        INTO v_to_name FROM app.users u WHERE u.id = v_to.user_id;
        INSERT INTO app.approval_requests (id, user_id, capability, tool, action_hash, preview,
                                           state, expires_at, decided_at, decided_via)
        VALUES (v_approval, p_user, 'calendar.delete_own', 'family_week_answer_handover',
                'week-handover-answer:' || v_h.id::text,
                jsonb_build_object(
                  'card', '🔁 Give “' || v_item.title || '” to ' || coalesce(v_to_name, 'them')
                          || '? It moves to their calendar and comes off yours.',
                  'handoverId', v_h.id),
                'executed', now() + interval '1 day', now(), 'chat');
      END IF;
      UPDATE app.week_handovers
      SET status = 'accepted', answered_at = now(),
          sync = CASE WHEN v_moves THEN 'pending'::app.week_handover_sync
                      ELSE 'none'::app.week_handover_sync END,
          answer_approval_id = coalesce(v_approval, answer_approval_id),
          remove_source_user_id = CASE WHEN v_approval IS NOT NULL THEN v_item.source_user_id
                                       ELSE remove_source_user_id END,
          remove_toolkit = CASE WHEN v_approval IS NOT NULL THEN v_item.toolkit
                                ELSE remove_toolkit END,
          remove_account = CASE WHEN v_approval IS NOT NULL THEN v_item.account
                                ELSE remove_account END,
          remove_external_id = CASE WHEN v_approval IS NOT NULL THEN v_item.external_id
                                    ELSE remove_external_id END
      WHERE id = v_h.id;
    ELSE
      UPDATE app.week_handovers SET status = 'declined', answered_at = now() WHERE id = v_h.id;
    END IF;
    IF v_h.asked_by IS NOT NULL AND v_h.asked_by <> p_user AND EXISTS (
         SELECT 1 FROM app.household_members m
         WHERE m.user_id = v_h.asked_by AND m.household_id = v_h.household_id) THEN
      SELECT c.id INTO v_conversation FROM app.conversations c
      WHERE c.user_id = v_h.asked_by AND c.group_id IS NULL AND c.channel = 'whatsapp'
      ORDER BY c.last_message_at DESC NULLS LAST LIMIT 1;
      IF v_conversation IS NOT NULL THEN
        INSERT INTO app.outbox_messages (id, user_id, conversation_id, idempotency_key, payload)
        VALUES (p_outbox_id, v_h.asked_by, v_conversation,
                'week-handover-answer:' || v_h.id::text, p_payload)
        ON CONFLICT (idempotency_key) DO NOTHING;
      END IF;
    END IF;
    RETURN true;
  END
  $$;
--> statement-breakpoint

-- Toolhost: as 0052, plus the owner's recorded answer (`answer_approval_id`).
DROP FUNCTION app_private.week_handover_sync_info(uuid);
--> statement-breakpoint
CREATE FUNCTION app_private.week_handover_sync_info(p_handover uuid)
  RETURNS TABLE (item_id uuid, source_user_id uuid, toolkit text, account text,
                 external_id text, title text, location text, starts_at timestamptz,
                 ends_at timestamptz, all_day boolean, new_user_id uuid,
                 new_conversation_id uuid, new_time_zone text, old_conversation_id uuid,
                 old_time_zone text, asked_by uuid, approval_id uuid,
                 remove_source_user_id uuid, remove_toolkit text, remove_account text,
                 remove_external_id text, answer_approval_id uuid)
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  #variable_conflict use_column
  BEGIN
    RETURN QUERY
      SELECT i.id, i.source_user_id, i.toolkit, i.account, i.external_id,
             CASE WHEN sh.shares THEN i.title END, CASE WHEN sh.shares THEN i.location END,
             i.starts_at, i.ends_at, i.all_day, tm.user_id,
             (SELECT c.id FROM app.conversations c
              WHERE c.user_id = tm.user_id AND c.group_id IS NULL AND c.channel = 'whatsapp'
              ORDER BY c.last_message_at DESC NULLS LAST LIMIT 1),
             nu.time_zone,
             (SELECT c.id FROM app.conversations c
              WHERE c.user_id = i.source_user_id AND c.group_id IS NULL AND c.channel = 'whatsapp'
              ORDER BY c.last_message_at DESC NULLS LAST LIMIT 1),
             ou.time_zone, h.asked_by, h.approval_id, h.remove_source_user_id, h.remove_toolkit,
             h.remove_account, h.remove_external_id, h.answer_approval_id
      FROM app.week_handovers h
      JOIN app.week_items i ON i.id = h.item_id
      JOIN app.household_members tm ON tm.id = h.to_member_id
      JOIN app.users nu ON nu.id = tm.user_id
      JOIN app.users ou ON ou.id = i.source_user_id
      CROSS JOIN LATERAL (
        SELECT app_private.week_account_shares(i.source_user_id, i.toolkit, i.account) AS shares
      ) sh
      WHERE h.id = p_handover AND h.status = 'accepted' AND h.sync = 'moving'
        AND tm.user_id IS NOT NULL;
  END
  $$;
--> statement-breakpoint

REVOKE ALL ON FUNCTION app_private.week_handover_sync_info(uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_private.week_handover_sync_info(uuid) TO rift_app;
