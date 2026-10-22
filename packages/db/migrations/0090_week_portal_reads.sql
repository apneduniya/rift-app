-- Family Week and Home in the Otie UI (docs/design/otie-ui-integration.md WP1, WP5): three
-- current-user reads, and the portal's answer to an ask. Nothing here widens who sees what: each
-- read starts from `week_me()` (the caller's own family) and shows only what `week_items` and
-- `week_open_handover` already show.

-- Home: when the caller last opened Family Week, without recording a view (`week_open` does
-- that). Home's "N changes since you looked" compares with it. Null: never opened in this family.
CREATE FUNCTION app_private.week_last_seen() RETURNS timestamptz
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  DECLARE v_me app.household_members%ROWTYPE := app_private.week_me();
  BEGIN
    RETURN (SELECT w.seen_at FROM app.week_views w
            WHERE w.user_id = v_me.user_id AND w.household_id = v_me.household_id);
  END
  $$;
--> statement-breakpoint

-- Home "Asked of you": every open ask waiting for the caller's yes. The list variant of
-- `week_open_handover` (same window, title rule and `take`), plus the item. Newest first.
CREATE FUNCTION app_private.week_my_asks()
  RETURNS TABLE (id uuid, item_id uuid, title text, starts_at timestamptz, ends_at timestamptz,
                 all_day boolean, from_name text, asked_by uuid, asker_name text,
                 to_name text, take boolean)
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  #variable_conflict use_column
  DECLARE v_me app.household_members%ROWTYPE := app_private.week_me();
  BEGIN
    RETURN QUERY
      SELECT h.id, i.id,
             CASE WHEN app_private.week_account_shares(i.source_user_id, i.toolkit, i.account)
                  THEN i.title END,
             i.starts_at, i.ends_at, i.all_day,
             coalesce(fm.display_name, fu.display_name), h.asked_by,
             coalesce(am.display_name, au.display_name), coalesce(tm.display_name, tu.display_name),
             coalesce(h.answer_member_id, h.to_member_id) <> h.to_member_id
      FROM app.week_handovers h
      JOIN app.household_members tm ON tm.id = h.to_member_id
      LEFT JOIN app.users tu ON tu.id = tm.user_id
      JOIN app.week_items i ON i.id = h.item_id AND i.removed_at IS NULL
      LEFT JOIN app.household_members fm ON fm.id = h.from_member_id
      LEFT JOIN app.users fu ON fu.id = fm.user_id
      LEFT JOIN app.users au ON au.id = h.asked_by
      LEFT JOIN app.household_members am
        ON am.user_id = h.asked_by AND am.household_id = h.household_id
      WHERE h.status = 'asked' AND h.created_at > now() - interval '24 hours'
        AND h.household_id = v_me.household_id
        AND coalesce(h.answer_member_id, h.to_member_id) = v_me.id
      ORDER BY h.created_at DESC LIMIT 20;
  END
  $$;
--> statement-breakpoint

-- Family Week: the open asks on the caller's family's items ("asked Arjun", "Waiting for
-- Arjun"). Ids only: the page already has the items (redacted for the caller) and the members.
-- `answer_member_id` is whose yes it waits for (the owner, for an "I'll take it").
CREATE FUNCTION app_private.week_open_asks()
  RETURNS TABLE (id uuid, item_id uuid, to_member_id uuid, answer_member_id uuid,
                 asker_member_id uuid)
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  #variable_conflict use_column
  DECLARE v_me app.household_members%ROWTYPE := app_private.week_me();
  BEGIN
    RETURN QUERY
      SELECT h.id, h.item_id, h.to_member_id, coalesce(h.answer_member_id, h.to_member_id),
             (SELECT am.id FROM app.household_members am
              WHERE am.user_id = h.asked_by AND am.household_id = h.household_id)
      FROM app.week_handovers h
      JOIN app.week_items i ON i.id = h.item_id AND i.removed_at IS NULL
      WHERE h.household_id = v_me.household_id AND h.status = 'asked'
        AND h.created_at > now() - interval '24 hours'
      ORDER BY h.created_at DESC;
  END
  $$;
--> statement-breakpoint

-- The answer, recorded where it was given: 0054's function with `p_via` on the approval that a
-- "Give it" records (from the portal it showed as answered "in your chat" otherwise). The
-- five-argument version the gateway calls stays, as `p_via = 'chat'`.
CREATE FUNCTION app_private.week_answer_handover(
  p_user uuid, p_handover uuid, p_yes boolean, p_outbox_id uuid, p_payload jsonb,
  p_via app.grant_via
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
      -- removing it from there (the ask said so). Only for a shared event that moves. Recorded
      -- as answered where it was given (`p_via`: chat, or the portal's Asked of you).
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
                'executed', now() + interval '1 day', now(), p_via);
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

CREATE OR REPLACE FUNCTION app_private.week_answer_handover(
  p_user uuid, p_handover uuid, p_yes boolean, p_outbox_id uuid, p_payload jsonb
) RETURNS boolean
  LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
    SELECT app_private.week_answer_handover(p_user, p_handover, p_yes, p_outbox_id, p_payload,
                                            'chat'::app.grant_via);
  $$;
--> statement-breakpoint

REVOKE ALL ON FUNCTION
  app_private.week_last_seen(),
  app_private.week_my_asks(),
  app_private.week_open_asks(),
  app_private.week_answer_handover(uuid, uuid, boolean, uuid, jsonb, app.grant_via)
  FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION
  app_private.week_last_seen(),
  app_private.week_my_asks(),
  app_private.week_open_asks(),
  app_private.week_answer_handover(uuid, uuid, boolean, uuid, jsonb, app.grant_via)
  TO rift_app;
