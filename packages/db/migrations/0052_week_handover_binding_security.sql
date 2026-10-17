-- Family Week follow-ups (ADR-0022 as built 2026-10-18; Adarsh's decisions of 2026-10-18).
--
-- 1. Busy/free accounts: the account's owner sees their own titles (like Google and Outlook);
--    everyone else still sees "busy". Titles of busy/free accounts are now stored, and every
--    function that returns a title shows it only to its owner unless the account is shared as
--    family items right now. `week_items` gains `shared` (the account is shared with the family),
--    so a busy/free item can't be handed over even by its owner.
-- 2. Handovers: one yes from the asker. The asker's approval of the ask (a card, or their click on
--    the page) is stored on the handover, with the exact event it covers removing from the asker's
--    own calendar once the other person accepts. "I'll take it" asks the current owner, so a
--    handover now records whose yes it waits for (`answer_member_id`).
-- 3. Changing an owner from the page goes through the same handover as the chat, so the direct
--    `week_set_owner` is dropped.
-- 4. Owner colours on the shared calendars: the toolhost writes each explicitly owned item's
--    owner colour once per change (`week_colours_due`, `week_colour_done`).

-- ---------------------------------------------------------------------------------------------
-- 1. Store titles of busy/free accounts too (shown only to their owner). Same signature as 0047.
CREATE OR REPLACE FUNCTION app_private.week_store_account(
  p_toolkit text, p_account text, p_from timestamptz, p_to timestamptz, p_ok boolean,
  p_items jsonb
) RETURNS integer
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  DECLARE
    v_me app.household_members%ROWTYPE := app_private.week_me();
    v_shares boolean;
    v_changes integer := 0;
    v_n integer;
    v_item jsonb;
    v_ext text;
    v_title text;
    v_location text;
    v_start timestamptz;
    v_end timestamptz;
    v_all_day boolean;
    v_row app.week_items%ROWTYPE;
    v_otie app.week_otie_events%ROWTYPE;
    v_ids text[] := '{}';
  BEGIN
    IF v_me.user_id IS NULL OR p_toolkit NOT IN ('googlecalendar', 'outlook')
       OR length(p_account) NOT BETWEEN 1 AND 320 THEN
      RAISE EXCEPTION 'week: bad_source';
    END IF;
    IF p_to <= p_from OR p_to - p_from > interval '31 days' THEN
      RAISE EXCEPTION 'week: bad_window';
    END IF;
    INSERT INTO app.week_sources (id, household_id, user_id, toolkit, account, last_ok_at,
                                  last_error_at)
    VALUES (uuidv7(), v_me.household_id, v_me.user_id, p_toolkit, p_account,
            CASE WHEN p_ok THEN now() END, CASE WHEN NOT p_ok THEN now() END)
    ON CONFLICT (household_id, user_id, toolkit, account) DO UPDATE
      SET last_ok_at = CASE WHEN p_ok THEN now() ELSE app.week_sources.last_ok_at END,
          last_error_at = CASE WHEN p_ok THEN app.week_sources.last_error_at ELSE now() END;
    IF NOT p_ok THEN
      RETURN 0;
    END IF;
    IF jsonb_typeof(p_items) IS DISTINCT FROM 'array' OR jsonb_array_length(p_items) > 1000 THEN
      RAISE EXCEPTION 'week: bad_items';
    END IF;

    v_shares := app_private.week_account_shares(v_me.user_id, p_toolkit, p_account);
    FOR v_item IN SELECT value FROM jsonb_array_elements(p_items) LOOP
      v_ext := v_item ->> 'id';
      v_start := (v_item ->> 'starts_at')::timestamptz;
      v_end := (v_item ->> 'ends_at')::timestamptz;
      CONTINUE WHEN v_ext IS NULL OR length(v_ext) > 1024 OR v_start IS NULL OR v_end IS NULL
        OR v_end < v_start;
      CONTINUE WHEN EXISTS (
        SELECT 1 FROM app.week_suppressed s
        WHERE s.household_id = v_me.household_id AND s.source_user_id = v_me.user_id
          AND s.toolkit = p_toolkit AND s.account = p_account AND s.external_id = v_ext);
      v_ids := v_ids || v_ext;
      -- Stored for every account; `week_items` shows a busy/free account's titles only to its owner.
      v_title := left(nullif(btrim(v_item ->> 'title'), ''), 200);
      v_location := left(nullif(btrim(v_item ->> 'location'), ''), 120);
      v_all_day := coalesce((v_item ->> 'all_day')::boolean, false);

      SELECT * INTO v_row FROM app.week_items i
      WHERE i.household_id = v_me.household_id AND i.source_user_id = v_me.user_id
        AND i.toolkit = p_toolkit AND i.account = p_account AND i.external_id = v_ext
      FOR UPDATE;
      IF NOT FOUND THEN
        SELECT * INTO v_otie FROM app.week_otie_events o
        WHERE o.user_id = v_me.user_id AND o.toolkit = p_toolkit AND o.account = p_account
          AND o.external_id = v_ext;
        INSERT INTO app.week_items (id, household_id, source_user_id, toolkit, account, external_id,
                                    title, location, starts_at, ends_at, all_day, owner_member_id,
                                    otie_source)
        VALUES (uuidv7(), v_me.household_id, v_me.user_id, p_toolkit, p_account, v_ext, v_title,
                v_location, v_start, v_end, v_all_day,
                (SELECT m.id FROM app.household_members m
                 WHERE m.id = v_otie.owner_member_id AND m.household_id = v_me.household_id),
                v_otie.source);
        v_changes := v_changes + 1;
      ELSIF v_row.removed_at IS NOT NULL OR v_row.starts_at <> v_start OR v_row.ends_at <> v_end
            OR v_row.all_day <> v_all_day
            OR (v_shares AND (v_row.title IS DISTINCT FROM v_title
                              OR v_row.location IS DISTINCT FROM v_location)) THEN
        UPDATE app.week_items
        SET title = v_title, location = v_location, starts_at = v_start, ends_at = v_end,
            all_day = v_all_day, removed_at = NULL, seen_at = now(), changed_at = now()
        WHERE id = v_row.id;
        v_changes := v_changes + 1;
      ELSE
        -- A busy/free title only its owner sees: kept current without a change on the strip.
        UPDATE app.week_items SET title = v_title, location = v_location, seen_at = now()
        WHERE id = v_row.id;
      END IF;
    END LOOP;

    UPDATE app.week_items i SET removed_at = now(), changed_at = now()
    WHERE i.household_id = v_me.household_id AND i.source_user_id = v_me.user_id
      AND i.toolkit = p_toolkit AND i.account = p_account AND i.removed_at IS NULL
      AND i.starts_at < p_to AND i.ends_at > p_from AND NOT (i.external_id = ANY (v_ids));
    GET DIAGNOSTICS v_n = ROW_COUNT;
    v_changes := v_changes + v_n;
    IF v_changes > 0 THEN
      PERFORM app_private.week_bump(v_me.household_id);
    END IF;
    RETURN v_changes;
  END
  $$;
--> statement-breakpoint

-- The family's week as the current member may see it. A title or place shows when the account is
-- shared as family items right now, or to the account's owner; anything else is busy. `shared`
-- says whether the family may see it (only shared items can be handed over).
DROP FUNCTION app_private.week_items(timestamptz, timestamptz);
--> statement-breakpoint
CREATE FUNCTION app_private.week_items(p_from timestamptz, p_to timestamptz)
  RETURNS TABLE (id uuid, owner_member_id uuid, source_member_id uuid,
                 previous_owner_member_id uuid, owner_changed_at timestamptz, title text,
                 location text, busy boolean, starts_at timestamptz, ends_at timestamptz,
                 all_day boolean, toolkit text, account text, mine boolean, otie_source text,
                 first_seen_at timestamptz, changed_at timestamptz, seen_at timestamptz,
                 removed_at timestamptz, stale boolean, shared boolean)
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  #variable_conflict use_column
  DECLARE v_me app.household_members%ROWTYPE := app_private.week_me();
  BEGIN
    IF p_to <= p_from OR p_to - p_from > interval '31 days' THEN
      RAISE EXCEPTION 'week: bad_window';
    END IF;
    RETURN QUERY
      SELECT i.id, coalesce(o.id, src.id), src.id,
             CASE WHEN i.owner_changed_at > now() - interval '24 hours'
                  THEN i.previous_owner_member_id END,
             i.owner_changed_at,
             CASE WHEN v.visible THEN i.title END,
             CASE WHEN v.visible THEN i.location END,
             NOT v.visible, i.starts_at, i.ends_at, i.all_day, i.toolkit,
             CASE WHEN i.source_user_id = v_me.user_id THEN i.account END,
             i.source_user_id = v_me.user_id, i.otie_source, i.first_seen_at, i.changed_at,
             i.seen_at, i.removed_at,
             coalesce(s.last_error_at > coalesce(s.last_ok_at, '-infinity'::timestamptz), false),
             sh.shares
      FROM app.week_items i
      JOIN app.household_members src
        ON src.user_id = i.source_user_id AND src.household_id = i.household_id
      LEFT JOIN app.household_members o
        ON o.id = i.owner_member_id AND o.household_id = i.household_id
      LEFT JOIN app.week_sources s
        ON s.household_id = i.household_id AND s.user_id = i.source_user_id
       AND s.toolkit = i.toolkit AND s.account = i.account
      CROSS JOIN LATERAL (
        SELECT app_private.week_account_shares(i.source_user_id, i.toolkit, i.account) AS shares
      ) sh
      CROSS JOIN LATERAL (
        SELECT i.title IS NOT NULL AND (sh.shares OR i.source_user_id = v_me.user_id) AS visible
      ) v
      WHERE i.household_id = v_me.household_id AND i.starts_at < p_to AND i.ends_at > p_from
      ORDER BY i.starts_at, i.id;
  END
  $$;
--> statement-breakpoint

-- ---------------------------------------------------------------------------------------------
-- 2–3. Handovers.

-- Gives an item to another member, as before, and asks for a refresh so the new owner's colour
-- reaches the calendar within a minute.
CREATE OR REPLACE FUNCTION app_private.week_change_owner(p_item uuid, p_member uuid)
  RETURNS boolean
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  DECLARE
    v_owner uuid := app_private.week_item_owner(p_item);
    v_household uuid;
  BEGIN
    IF v_owner IS NOT DISTINCT FROM p_member THEN
      RETURN false;
    END IF;
    UPDATE app.week_items
    SET owner_member_id = p_member, previous_owner_member_id = v_owner, owner_changed_at = now(),
        changed_at = now()
    WHERE id = p_item
    RETURNING household_id INTO v_household;
    UPDATE app.week_handovers SET status = 'expired', answered_at = now()
    WHERE item_id = p_item AND status = 'asked' AND to_member_id <> p_member;
    PERFORM app_private.week_bump(v_household);
    UPDATE app.live_pages SET refresh_requested_at = coalesce(refresh_requested_at, now())
    WHERE household_id = v_household AND kind = 'week';
    RETURN true;
  END
  $$;
--> statement-breakpoint

-- The page no longer sets owners directly: "Give to …" and "I'll take it" are handovers.
DROP FUNCTION app_private.week_set_owner(uuid, uuid);
--> statement-breakpoint
DROP FUNCTION app_private.week_ask_handover(uuid, uuid, uuid, uuid, jsonb);
--> statement-breakpoint

-- "Ask someone to take a slot" (current user), and "I'll take it" (p_to is the current user):
--   * give (p_to is someone else): the item's owner, or the admin or co-admin, asks p_to in their
--     own chat; a child profile (no chat) is given the item directly by a parent ('assigned');
--   * take (p_to is me): I ask the current owner in their own chat; a child profile's item is
--     taken directly by a parent.
-- p_approval is the asker's approval of this ask (the card they said yes to, or their click on
-- Family Week). It counts only if it is theirs, for this tool, and being acted on now. For a give
-- of an event on the asker's own calendar, it also covers removing that event from it once the
-- other person accepts: the event is captured here and checked again before the removal.
-- Returns 'asked', 'assigned', 'not_found', 'busy_item', 'not_allowed', 'bad_member',
-- 'same_owner' or 'no_chat'.
CREATE FUNCTION app_private.week_ask_handover(
  p_id uuid, p_item uuid, p_to uuid, p_outbox_id uuid, p_payload jsonb, p_approval uuid
) RETURNS text
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  DECLARE
    v_me app.household_members%ROWTYPE := app_private.week_me();
    v_item app.week_items%ROWTYPE;
    v_to app.household_members%ROWTYPE;
    v_owner app.household_members%ROWTYPE;
    v_answer app.household_members%ROWTYPE;
    v_conversation uuid;
    v_parent boolean := v_me.role IN ('admin', 'co_admin');
    v_take boolean;
    v_approval uuid;
    v_covers boolean;
  BEGIN
    SELECT * INTO v_item FROM app.week_items i
    WHERE i.id = p_item AND i.household_id = v_me.household_id AND i.removed_at IS NULL
    FOR UPDATE;
    IF NOT FOUND THEN
      RETURN 'not_found';
    END IF;
    IF v_item.title IS NULL OR NOT app_private.week_account_shares(
         v_item.source_user_id, v_item.toolkit, v_item.account) THEN
      RETURN 'busy_item';
    END IF;
    SELECT * INTO v_owner FROM app.household_members m
    WHERE m.id = app_private.week_item_owner(p_item);
    SELECT * INTO v_to FROM app.household_members m
    WHERE m.id = p_to AND m.household_id = v_me.household_id;
    IF NOT FOUND THEN
      RETURN 'bad_member';
    END IF;
    IF v_to.id = v_owner.id THEN
      RETURN 'same_owner';
    END IF;
    v_take := v_to.id = v_me.id;
    IF v_take THEN
      -- Anyone in the family may ask; the owner decides. A child profile has no chat.
      IF v_owner.role = 'child_profile' OR v_owner.user_id IS NULL THEN
        IF NOT v_parent THEN
          RETURN 'not_allowed';
        END IF;
        PERFORM app_private.week_change_owner(p_item, v_me.id);
        RETURN 'assigned';
      END IF;
      v_answer := v_owner;
    ELSE
      IF v_owner.id IS DISTINCT FROM v_me.id AND NOT v_parent THEN
        RETURN 'not_allowed';
      END IF;
      IF v_to.role = 'child_profile' OR v_to.user_id IS NULL THEN
        IF NOT v_parent THEN
          RETURN 'not_allowed';
        END IF;
        PERFORM app_private.week_change_owner(p_item, v_to.id);
        RETURN 'assigned';
      END IF;
      v_answer := v_to;
    END IF;
    SELECT c.id INTO v_conversation FROM app.conversations c
    WHERE c.user_id = v_answer.user_id AND c.group_id IS NULL AND c.channel = 'whatsapp'
    ORDER BY c.last_message_at DESC NULLS LAST LIMIT 1;
    IF v_conversation IS NULL THEN
      RETURN 'no_chat';
    END IF;
    -- The same ask still open (a double click, a replay): nothing new is sent.
    IF EXISTS (
      SELECT 1 FROM app.week_handovers h
      WHERE h.item_id = p_item AND h.status = 'asked' AND h.to_member_id = v_to.id
        AND coalesce(h.answer_member_id, h.to_member_id) = v_answer.id
        AND h.created_at > now() - interval '24 hours') THEN
      RETURN 'asked';
    END IF;
    SELECT a.id INTO v_approval FROM app.approval_requests a
    WHERE a.id = p_approval AND a.user_id = v_me.user_id
      AND a.tool = 'family_week_ask_handover' AND a.state = 'approved';
    v_covers := v_approval IS NOT NULL AND NOT v_take AND v_item.source_user_id = v_me.user_id;
    UPDATE app.week_handovers SET status = 'expired', answered_at = now()
    WHERE item_id = p_item AND status = 'asked';
    INSERT INTO app.week_handovers (id, household_id, item_id, from_member_id, to_member_id,
                                    answer_member_id, asked_by, approval_id,
                                    remove_source_user_id, remove_toolkit, remove_account,
                                    remove_external_id)
    VALUES (p_id, v_me.household_id, p_item, v_owner.id, v_to.id, v_answer.id, v_me.user_id,
            v_approval,
            CASE WHEN v_covers THEN v_item.source_user_id END,
            CASE WHEN v_covers THEN v_item.toolkit END,
            CASE WHEN v_covers THEN v_item.account END,
            CASE WHEN v_covers THEN v_item.external_id END);
    INSERT INTO app.outbox_messages (id, user_id, conversation_id, idempotency_key, payload)
    VALUES (p_outbox_id, v_answer.user_id, v_conversation, 'week-handover:' || p_id::text,
            p_payload)
    ON CONFLICT (idempotency_key) DO NOTHING;
    RETURN 'asked';
  END
  $$;
--> statement-breakpoint

-- Gateway: the newest open ask waiting for this person's yes (within 24 hours). `take`: they are
-- the current owner and someone asked to take it (`to_name`). The title shows only while the
-- account is shared with the family.
DROP FUNCTION app_private.week_open_handover(uuid);
--> statement-breakpoint
CREATE FUNCTION app_private.week_open_handover(p_user uuid)
  RETURNS TABLE (id uuid, title text, starts_at timestamptz, ends_at timestamptz,
                 all_day boolean, from_name text, asked_by uuid, asker_name text,
                 to_name text, time_zone text, take boolean)
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  #variable_conflict use_column
  BEGIN
    RETURN QUERY
      SELECT h.id,
             CASE WHEN app_private.week_account_shares(i.source_user_id, i.toolkit, i.account)
                  THEN i.title END,
             i.starts_at, i.ends_at, i.all_day,
             coalesce(fm.display_name, fu.display_name), h.asked_by,
             coalesce(am.display_name, au.display_name), coalesce(tm.display_name, tu.display_name),
             u.time_zone, coalesce(h.answer_member_id, h.to_member_id) <> h.to_member_id
      FROM app.week_handovers h
      JOIN app.household_members ans
        ON ans.id = coalesce(h.answer_member_id, h.to_member_id) AND ans.user_id = p_user
      JOIN app.household_members tm ON tm.id = h.to_member_id
      LEFT JOIN app.users tu ON tu.id = tm.user_id
      JOIN app.week_items i ON i.id = h.item_id AND i.removed_at IS NULL
      JOIN app.users u ON u.id = p_user
      LEFT JOIN app.household_members fm ON fm.id = h.from_member_id
      LEFT JOIN app.users fu ON fu.id = fm.user_id
      LEFT JOIN app.users au ON au.id = h.asked_by
      LEFT JOIN app.household_members am ON am.user_id = h.asked_by
      WHERE h.status = 'asked' AND h.created_at > now() - interval '24 hours'
      ORDER BY h.created_at DESC LIMIT 1;
  END
  $$;
--> statement-breakpoint

-- Gateway: the answer of the person the ask waits for. Yes: the item is the new owner's (and, if
-- it is on someone else's calendar, the move is queued for the toolhost); no: declined. The
-- person who asked is told in their own chat (p_payload). False if no longer open or not theirs.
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
      PERFORM app_private.week_change_owner(v_item.id, v_to.id);
      UPDATE app.week_handovers
      SET status = 'accepted', answered_at = now(),
          sync = CASE WHEN v_to.user_id IS NOT NULL AND v_item.source_user_id <> v_to.user_id
                      THEN 'pending'::app.week_handover_sync
                      ELSE 'none'::app.week_handover_sync END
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

-- Toolhost: what moving a handed-over event needs, plus who asked, the approval and the event it
-- covers removing (checked against the event as stored before the move). Title and place only
-- while the account is shared with the family.
DROP FUNCTION app_private.week_handover_sync_info(uuid);
--> statement-breakpoint
CREATE FUNCTION app_private.week_handover_sync_info(p_handover uuid)
  RETURNS TABLE (item_id uuid, source_user_id uuid, toolkit text, account text,
                 external_id text, title text, location text, starts_at timestamptz,
                 ends_at timestamptz, all_day boolean, new_user_id uuid,
                 new_conversation_id uuid, new_time_zone text, old_conversation_id uuid,
                 old_time_zone text, asked_by uuid, approval_id uuid,
                 remove_source_user_id uuid, remove_toolkit text, remove_account text,
                 remove_external_id text)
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
             h.remove_account, h.remove_external_id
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

-- ---------------------------------------------------------------------------------------------
-- 4. Owner colours on the shared calendars (toolhost, during a refresh). Items with an explicit
-- owner (a handover, the page, or Otie's "for") on an account shared as family items, not over,
-- whose owner has a colour that hasn't been written yet.
CREATE FUNCTION app_private.week_colours_due(p_household uuid, p_limit integer)
  RETURNS TABLE (item_id uuid, user_id uuid, toolkit text, account text, external_id text,
                 colour text, owner_name text, conversation_id uuid)
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  #variable_conflict use_column
  BEGIN
    RETURN QUERY
      SELECT i.id, i.source_user_id, i.toolkit, i.account, i.external_id, o.colour::text,
             split_part(btrim(coalesce(o.display_name, ou.display_name, '')), ' ', 1),
             (SELECT c.id FROM app.conversations c
              WHERE c.user_id = i.source_user_id AND c.group_id IS NULL AND c.channel = 'whatsapp'
              ORDER BY c.last_message_at DESC NULLS LAST LIMIT 1)
      FROM app.week_items i
      JOIN app.household_members o
        ON o.id = i.owner_member_id AND o.household_id = i.household_id
      LEFT JOIN app.users ou ON ou.id = o.user_id
      WHERE i.household_id = p_household AND i.removed_at IS NULL AND i.ends_at > now()
        AND o.colour IS NOT NULL
        AND i.calendar_colour IS DISTINCT FROM o.colour::text
        AND app_private.week_account_shares(i.source_user_id, i.toolkit, i.account)
      ORDER BY i.owner_changed_at DESC NULLS LAST, i.starts_at
      LIMIT p_limit;
  END
  $$;
--> statement-breakpoint

-- Toolhost: the colour was written, or skipped (p_note says why: `has_guests`, `failed`). Either
-- way it isn't tried again until the owner or their colour changes.
CREATE FUNCTION app_private.week_colour_done(p_item uuid, p_colour text, p_note text)
  RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  BEGIN
    UPDATE app.week_items
    SET calendar_colour = p_colour, calendar_colour_note = left(p_note, 40)
    WHERE id = p_item;
  END
  $$;
--> statement-breakpoint

REVOKE ALL ON FUNCTION
  app_private.week_items(timestamptz, timestamptz),
  app_private.week_ask_handover(uuid, uuid, uuid, uuid, jsonb, uuid),
  app_private.week_open_handover(uuid),
  app_private.week_handover_sync_info(uuid),
  app_private.week_colours_due(uuid, integer),
  app_private.week_colour_done(uuid, text, text)
  FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION
  app_private.week_items(timestamptz, timestamptz),
  app_private.week_ask_handover(uuid, uuid, uuid, uuid, jsonb, uuid),
  app_private.week_open_handover(uuid),
  app_private.week_handover_sync_info(uuid),
  app_private.week_colours_due(uuid, integer),
  app_private.week_colour_done(uuid, text, text)
  TO rift_app;
