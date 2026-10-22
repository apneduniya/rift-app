-- Family items (ADR-0022 amendment; Adarsh, 2026-10-21). A handed-over event stays a family item:
-- `week_items.family_item` is set when a handover changes its owner (`week_change_owner`) and
-- lives on the item's row, which `week_handover_synced` repoints to the new calendar and event id
-- after the move, and which re-reads, relabels and reconnects match by that id. So it survives the
-- move and every later refresh, and is never matched by title.
--
-- Wherever Family Week asked "is this account shared with the family right now?" for an item, it
-- now asks "is this a family item, or is its account shared?" (`week_item_shared`): full detail on
-- the page and in the handover asks, handed on or back by the same rules, the title for the move,
-- the owner's "Give it" covering the removal, and title changes on the "changed" strip. Owner
-- colours are still written only to shared calendars (`week_colours_due` unchanged). The owner's
-- other events keep their account's sharing level. The calendar's owner can make it private again
-- (`week_make_private`). If they delete the event it is removed as usual.
--
-- Every function below is the latest version (0052, 0054, 0067, 0090) with only that change.

CREATE FUNCTION app_private.week_item_shared(p_family_item boolean, p_user uuid, p_toolkit text,
                                             p_account text)
  RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
    SELECT p_family_item OR app_private.week_account_shares(p_user, p_toolkit, p_account)
  $$;
--> statement-breakpoint

-- As 0067; a title or place change of a family item counts as a change (the family sees it).
-- A relabel that drops an old copy keeps its family mark on the copy that stays.
CREATE OR REPLACE FUNCTION app_private.week_store_account(
  p_toolkit text, p_account text, p_from timestamptz, p_to timestamptz, p_ok boolean,
  p_items jsonb, p_connection uuid DEFAULT NULL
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
    v_old text[];
    v_conn_user uuid;
    v_conn_toolkit text;
  BEGIN
    IF v_me.user_id IS NULL OR p_toolkit NOT IN ('googlecalendar', 'outlook')
       OR length(p_account) NOT BETWEEN 1 AND 320 THEN
      RAISE EXCEPTION 'week: bad_source';
    END IF;
    -- The connection read. Gone (removed while it was being read): skip it, storing nothing, so
    -- what removal deleted isn't brought back. The lock makes a removal wait for this store (and
    -- this store wait for a removal), so its forget sees every row stored here.
    IF p_connection IS NOT NULL THEN
      SELECT c.user_id, c.toolkit INTO v_conn_user, v_conn_toolkit
      FROM app.connected_accounts c WHERE c.id = p_connection FOR KEY SHARE;
      IF NOT FOUND THEN
        RETURN NULL;
      END IF;
      IF v_conn_user <> v_me.user_id OR v_conn_toolkit IS DISTINCT FROM p_toolkit THEN
        RAISE EXCEPTION 'week: bad_source';
      END IF;
    END IF;
    IF p_to <= p_from OR p_to - p_from > interval '31 days' THEN
      RAISE EXCEPTION 'week: bad_window';
    END IF;

    -- The connection was read before under another label (a stand-in, before its address was
    -- known): what it stored moves to this label. Where a row already exists under this label,
    -- the old copy goes instead.
    IF p_connection IS NOT NULL THEN
      SELECT array_agg(DISTINCT x.account) INTO v_old FROM (
        SELECT s.account FROM app.week_sources s
        WHERE s.user_id = v_me.user_id AND s.connected_account_id = p_connection
          AND s.account <> p_account
        UNION
        SELECT i.account FROM app.week_items i
        WHERE i.source_user_id = v_me.user_id AND i.connected_account_id = p_connection
          AND i.account <> p_account) x;
    END IF;
    IF v_old IS NOT NULL THEN
      -- Whichever copy stays keeps a family mark that any of the copies had.
      UPDATE app.week_items n SET family_item = true
      WHERE n.source_user_id = v_me.user_id AND NOT n.family_item
        AND (n.account = p_account OR n.connected_account_id = p_connection)
        AND EXISTS (
          SELECT 1 FROM app.week_items i
          WHERE i.household_id = n.household_id AND i.source_user_id = n.source_user_id
            AND i.toolkit = n.toolkit AND i.external_id = n.external_id AND i.id <> n.id
            AND i.connected_account_id = p_connection AND i.account <> p_account
            AND i.family_item);
      DELETE FROM app.week_items i
      WHERE i.source_user_id = v_me.user_id AND i.connected_account_id = p_connection
        AND i.account <> p_account
        AND EXISTS (
          SELECT 1 FROM app.week_items n
          WHERE n.household_id = i.household_id AND n.source_user_id = i.source_user_id
            AND n.toolkit = i.toolkit AND n.external_id = i.external_id AND n.id <> i.id
            AND (n.account = p_account
                 OR (n.connected_account_id = p_connection AND n.id > i.id)));
      UPDATE app.week_items i SET account = p_account
      WHERE i.source_user_id = v_me.user_id AND i.connected_account_id = p_connection
        AND i.account <> p_account;
      DELETE FROM app.week_sources s
      WHERE s.user_id = v_me.user_id AND s.connected_account_id = p_connection
        AND s.account <> p_account
        AND EXISTS (
          SELECT 1 FROM app.week_sources n
          WHERE n.household_id = s.household_id AND n.user_id = s.user_id
            AND n.toolkit = s.toolkit AND n.id <> s.id
            AND (n.account = p_account
                 OR (n.connected_account_id = p_connection AND n.id > s.id)));
      UPDATE app.week_sources s SET account = p_account
      WHERE s.user_id = v_me.user_id AND s.connected_account_id = p_connection
        AND s.account <> p_account;
      DELETE FROM app.week_otie_events o
      WHERE o.user_id = v_me.user_id AND o.toolkit = p_toolkit AND o.account = ANY (v_old)
        AND EXISTS (
          SELECT 1 FROM app.week_otie_events n
          WHERE n.user_id = o.user_id AND n.toolkit = o.toolkit AND n.external_id = o.external_id
            AND (n.account = p_account OR (n.account = ANY (v_old) AND n.account > o.account)));
      UPDATE app.week_otie_events o SET account = p_account
      WHERE o.user_id = v_me.user_id AND o.toolkit = p_toolkit AND o.account = ANY (v_old);
      DELETE FROM app.week_suppressed x
      WHERE x.source_user_id = v_me.user_id AND x.toolkit = p_toolkit AND x.account = ANY (v_old)
        AND EXISTS (
          SELECT 1 FROM app.week_suppressed n
          WHERE n.household_id = x.household_id AND n.source_user_id = x.source_user_id
            AND n.toolkit = x.toolkit AND n.external_id = x.external_id
            AND (n.account = p_account OR (n.account = ANY (v_old) AND n.account > x.account)));
      UPDATE app.week_suppressed x SET account = p_account
      WHERE x.source_user_id = v_me.user_id AND x.toolkit = p_toolkit AND x.account = ANY (v_old);
      UPDATE app.week_handovers h SET remove_account = p_account
      WHERE h.remove_source_user_id = v_me.user_id AND h.remove_toolkit = p_toolkit
        AND h.remove_account = ANY (v_old);
    END IF;

    INSERT INTO app.week_sources (id, household_id, user_id, toolkit, account,
                                  connected_account_id, last_ok_at, last_error_at)
    VALUES (uuidv7(), v_me.household_id, v_me.user_id, p_toolkit, p_account, p_connection,
            CASE WHEN p_ok THEN now() END, CASE WHEN NOT p_ok THEN now() END)
    ON CONFLICT (household_id, user_id, toolkit, account) DO UPDATE
      SET connected_account_id = coalesce(EXCLUDED.connected_account_id,
                                          app.week_sources.connected_account_id),
          last_ok_at = CASE WHEN p_ok THEN now() ELSE app.week_sources.last_ok_at END,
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
        INSERT INTO app.week_items (id, household_id, source_user_id, toolkit, account,
                                    connected_account_id, external_id, title, location, starts_at,
                                    ends_at, all_day, owner_member_id, otie_source)
        VALUES (uuidv7(), v_me.household_id, v_me.user_id, p_toolkit, p_account, p_connection,
                v_ext, v_title, v_location, v_start, v_end, v_all_day,
                (SELECT m.id FROM app.household_members m
                 WHERE m.id = v_otie.owner_member_id AND m.household_id = v_me.household_id),
                v_otie.source);
        v_changes := v_changes + 1;
      ELSIF v_row.removed_at IS NOT NULL OR v_row.starts_at <> v_start OR v_row.ends_at <> v_end
            OR v_row.all_day <> v_all_day
            OR ((v_shares OR v_row.family_item) AND (v_row.title IS DISTINCT FROM v_title
                              OR v_row.location IS DISTINCT FROM v_location)) THEN
        UPDATE app.week_items
        SET title = v_title, location = v_location, starts_at = v_start, ends_at = v_end,
            all_day = v_all_day, removed_at = NULL, seen_at = now(), changed_at = now(),
            connected_account_id = coalesce(p_connection, connected_account_id)
        WHERE id = v_row.id;
        v_changes := v_changes + 1;
      ELSE
        -- A busy/free title only its owner sees: kept current without a change on the strip.
        UPDATE app.week_items
        SET title = v_title, location = v_location, seen_at = now(),
            connected_account_id = coalesce(p_connection, connected_account_id)
        WHERE id = v_row.id;
      END IF;
    END LOOP;

    UPDATE app.week_items i SET removed_at = now(), changed_at = now()
    WHERE i.household_id = v_me.household_id AND i.source_user_id = v_me.user_id
      AND i.toolkit = p_toolkit AND i.account = p_account AND i.removed_at IS NULL
      AND i.starts_at < p_to AND i.ends_at > p_from AND NOT (i.external_id = ANY (v_ids));
    GET DIAGNOSTICS v_n = ROW_COUNT;
    v_changes := v_changes + v_n;
    IF v_changes > 0 OR v_old IS NOT NULL THEN
      PERFORM app_private.week_bump(v_me.household_id);
    END IF;
    RETURN v_changes;
  END
  $$;
--> statement-breakpoint

-- As 0052: a family item shows in full and is `shared` whatever its account's sharing level; the
-- new last column `family_item` says it is one.
DROP FUNCTION app_private.week_items(timestamptz, timestamptz);
--> statement-breakpoint
CREATE FUNCTION app_private.week_items(p_from timestamptz, p_to timestamptz)
  RETURNS TABLE (id uuid, owner_member_id uuid, source_member_id uuid,
                 previous_owner_member_id uuid, owner_changed_at timestamptz, title text,
                 location text, busy boolean, starts_at timestamptz, ends_at timestamptz,
                 all_day boolean, toolkit text, account text, mine boolean, otie_source text,
                 first_seen_at timestamptz, changed_at timestamptz, seen_at timestamptz,
                 removed_at timestamptz, stale boolean, shared boolean, family_item boolean)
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
             sh.shares, i.family_item
      FROM app.week_items i
      JOIN app.household_members src
        ON src.user_id = i.source_user_id AND src.household_id = i.household_id
      LEFT JOIN app.household_members o
        ON o.id = i.owner_member_id AND o.household_id = i.household_id
      LEFT JOIN app.week_sources s
        ON s.household_id = i.household_id AND s.user_id = i.source_user_id
       AND s.toolkit = i.toolkit AND s.account = i.account
      CROSS JOIN LATERAL (
        SELECT app_private.week_item_shared(i.family_item, i.source_user_id, i.toolkit,
                                           i.account) AS shares
      ) sh
      CROSS JOIN LATERAL (
        SELECT i.title IS NOT NULL AND (sh.shares OR i.source_user_id = v_me.user_id) AS visible
      ) v
      WHERE i.household_id = v_me.household_id AND i.starts_at < p_to AND i.ends_at > p_from
      ORDER BY i.starts_at, i.id;
  END
  $$;
--> statement-breakpoint

-- As 0052; the item becomes a family item (an accepted ask, or a parent's direct change for a
-- child profile).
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
        changed_at = now(), family_item = true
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

-- As 0052; a family item can be handed on or back like any shared item.
CREATE OR REPLACE FUNCTION app_private.week_ask_handover(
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
    IF v_item.title IS NULL OR NOT app_private.week_item_shared(
         v_item.family_item, v_item.source_user_id, v_item.toolkit, v_item.account) THEN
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

-- As 0052; the ask names a family item's title.
CREATE OR REPLACE FUNCTION app_private.week_open_handover(p_user uuid)
  RETURNS TABLE (id uuid, title text, starts_at timestamptz, ends_at timestamptz,
                 all_day boolean, from_name text, asked_by uuid, asker_name text,
                 to_name text, time_zone text, take boolean)
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  #variable_conflict use_column
  BEGIN
    RETURN QUERY
      SELECT h.id,
             CASE WHEN app_private.week_item_shared(i.family_item, i.source_user_id, i.toolkit,
                                                    i.account)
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

-- As 0090 (the six-argument answer; the five-argument wrapper calls it); the owner's "Give it"
-- for a family item on their own calendar covers its removal too (the hand-back from a busy/free
-- calendar).
CREATE OR REPLACE FUNCTION app_private.week_answer_handover(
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
         AND app_private.week_item_shared(v_item.family_item, v_item.source_user_id, v_item.toolkit,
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

-- As 0090; Home's "Asked of you" names a family item's title.
CREATE OR REPLACE FUNCTION app_private.week_my_asks()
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
             CASE WHEN app_private.week_item_shared(i.family_item, i.source_user_id, i.toolkit,
                                          i.account)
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

-- As 0054; a family item's title and place go with the move (handing it on or back from a busy/free
-- calendar).
CREATE OR REPLACE FUNCTION app_private.week_handover_sync_info(p_handover uuid)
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
        SELECT app_private.week_item_shared(i.family_item, i.source_user_id, i.toolkit,
                                           i.account) AS shares
      ) sh
      WHERE h.id = p_handover AND h.status = 'accepted' AND h.sync = 'moving'
        AND tm.user_id IS NOT NULL;
  END
  $$;
--> statement-breakpoint

-- Current user, the calendar's owner: a family item on their calendar goes back to that calendar's
-- sharing level (on a busy/free calendar the family sees "busy" again and it can't be handed
-- over). Open asks for it expire. Returns 'private', 'not_family' or 'not_found' (not theirs).
CREATE FUNCTION app_private.week_make_private(p_item uuid)
  RETURNS text
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  DECLARE
    v_me app.household_members%ROWTYPE := app_private.week_me();
    v_item app.week_items%ROWTYPE;
  BEGIN
    SELECT * INTO v_item FROM app.week_items i
    WHERE i.id = p_item AND i.household_id = v_me.household_id
      AND i.source_user_id = v_me.user_id
    FOR UPDATE;
    IF NOT FOUND THEN
      RETURN 'not_found';
    END IF;
    IF NOT v_item.family_item THEN
      RETURN 'not_family';
    END IF;
    UPDATE app.week_items SET family_item = false, changed_at = now() WHERE id = v_item.id;
    UPDATE app.week_handovers SET status = 'expired', answered_at = now()
    WHERE item_id = v_item.id AND status = 'asked';
    PERFORM app_private.week_bump(v_item.household_id);
    RETURN 'private';
  END
  $$;
--> statement-breakpoint

REVOKE ALL ON FUNCTION
  app_private.week_item_shared(boolean, uuid, text, text),
  app_private.week_items(timestamptz, timestamptz),
  app_private.week_make_private(uuid)
  FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION
  app_private.week_items(timestamptz, timestamptz),
  app_private.week_make_private(uuid)
  TO rift_app;
--> statement-breakpoint
