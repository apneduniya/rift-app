-- Account removal follow-ups (ADR-0022, ADR-0024 as built 2026-10-18).
--
-- 1. A calendar removed while a refresh reads it: `week_store_account` returns null and stores
--    nothing when its connection is gone, instead of failing the family's refresh. It takes a
--    KEY SHARE lock on the connection; removal locks the connection rows FOR UPDATE first (the
--    portal, `removeConnection`), so a store and a removal never interleave: either the store
--    finishes first and the removal's forget sees its rows, or the removal commits first and the
--    store finds the connection gone.
-- 2. School mail is keyed on the connection, as Family Week (0063) and the profile scan (0059)
--    are. `school_mail_note` takes each mail's connection (skipping a mail whose connection is
--    gone or not the caller's), records it, and relabels a row read under a stand-in label before
--    the address was known. `school_forget_account` deletes the mail read from removed
--    connections and the School items filed from it; `school_account_item_count` counts those
--    items for the confirm screen; `school_repoint_connection` moves rows on a reconnect.
--    `school_file_items` files mail items only from an email the caller's run noted whose mailbox
--    is still connected (with the same lock), and `school_refreshed` keeps the mail rows items
--    still come from, so removal always finds them.

-- 1. Skip a calendar whose connection is gone (same signature and grants as 0063).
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
            OR (v_shares AND (v_row.title IS DISTINCT FROM v_title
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

-- The current parent's school mail run: which of these candidate emails to read now. New ones,
-- and ones an earlier run ended without reading or left for 30 minutes (three tries at most), up
-- to p_max, each with a short ref ("m1") the model uses. Everything else was read already. Each
-- mail may carry its connection (`connection`): one gone or not the caller's is skipped; a row
-- that connection stored under another label (a stand-in) is relabelled, not read again.
CREATE OR REPLACE FUNCTION app_private.school_mail_note(p_turn uuid, p_mails jsonb, p_max integer)
  RETURNS TABLE (ref text, toolkit text, account text, message_id text)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  #variable_conflict use_column
  DECLARE
    v_me app.household_members%ROWTYPE := app_private.school_parent();
    v_mail jsonb;
    v_n integer := 0;
    v_row app.school_mail_seen%ROWTYPE;
    v_ref text;
    v_conn uuid;
    v_found boolean;
  BEGIN
    IF jsonb_typeof(p_mails) IS DISTINCT FROM 'array' OR jsonb_array_length(p_mails) > 200 THEN
      RAISE EXCEPTION 'school: bad_mails';
    END IF;
    FOR v_mail IN SELECT value FROM jsonb_array_elements(p_mails) LOOP
      EXIT WHEN v_n >= p_max;
      CONTINUE WHEN (v_mail ->> 'toolkit') NOT IN ('gmail', 'outlook')
        OR length(v_mail ->> 'message_id') NOT BETWEEN 1 AND 512
        OR length(v_mail ->> 'account') NOT BETWEEN 1 AND 320;
      v_conn := NULL;
      IF nullif(v_mail ->> 'connection', '') IS NOT NULL THEN
        BEGIN
          v_conn := (v_mail ->> 'connection')::uuid;
        EXCEPTION WHEN invalid_text_representation THEN
          CONTINUE;
        END;
        PERFORM 1 FROM app.connected_accounts c
        WHERE c.id = v_conn AND c.user_id = v_me.user_id AND c.toolkit = v_mail ->> 'toolkit'
        FOR KEY SHARE;
        CONTINUE WHEN NOT FOUND;
      END IF;
      SELECT * INTO v_row FROM app.school_mail_seen s
      WHERE s.user_id = v_me.user_id AND s.toolkit = v_mail ->> 'toolkit'
        AND s.message_id = v_mail ->> 'message_id'
        AND (s.account = v_mail ->> 'account' OR s.connected_account_id = v_conn)
      ORDER BY (s.account = v_mail ->> 'account') DESC
      LIMIT 1
      FOR UPDATE;
      v_found := FOUND;
      IF v_found AND (v_row.account <> v_mail ->> 'account'
                      OR v_row.connected_account_id IS DISTINCT FROM
                         coalesce(v_conn, v_row.connected_account_id)) THEN
        UPDATE app.school_mail_seen
        SET account = v_mail ->> 'account',
            connected_account_id = coalesce(v_conn, connected_account_id)
        WHERE id = v_row.id;
      END IF;
      v_ref := 'm' || (v_n + 1);
      IF NOT v_found THEN
        INSERT INTO app.school_mail_seen (id, household_id, user_id, toolkit, account,
                                          connected_account_id, message_id, turn_id, ref, label,
                                          link, received_at)
        VALUES (uuidv7(), v_me.household_id, v_me.user_id, v_mail ->> 'toolkit',
                v_mail ->> 'account', v_conn, v_mail ->> 'message_id', p_turn, v_ref,
                left(coalesce(nullif(v_mail ->> 'label', ''), 'School email'), 80),
                left(v_mail ->> 'link', 2048), (v_mail ->> 'received_at')::timestamptz);
      ELSIF v_row.status = 'pending' AND v_row.attempts < 3 AND v_row.turn_id IS DISTINCT FROM p_turn
            AND (v_row.taken_at IS NULL OR v_row.taken_at < now() - interval '30 minutes') THEN
        UPDATE app.school_mail_seen
        SET turn_id = p_turn, ref = v_ref, attempts = attempts + 1, taken_at = now()
        WHERE id = v_row.id;
      ELSE
        CONTINUE;
      END IF;
      v_n := v_n + 1;
      ref := v_ref;
      toolkit := v_mail ->> 'toolkit';
      account := v_mail ->> 'account';
      message_id := v_mail ->> 'message_id';
      RETURN NEXT;
    END LOOP;
  END
  $$;
--> statement-breakpoint

-- Flow E7: the current user removed a mailbox. Deletes the School items filed from mail read
-- from the removed connections (and, for rows without one, from that address), then those mail
-- rows. Call before deleting the connection rows. Returns how many School items went.
CREATE FUNCTION app_private.school_forget_account(
  p_account text, p_connections uuid[] DEFAULT '{}'
) RETURNS integer
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  DECLARE
    v_user uuid := app_private.current_user_id();
    v_account text := lower(btrim(p_account));
    v_ids uuid[] := coalesce(p_connections, '{}');
    v_seen uuid[];
    v_items integer := 0;
    v_household uuid;
  BEGIN
    IF v_user IS NULL OR v_account IS NULL OR v_account = '' THEN
      RETURN 0;
    END IF;
    SELECT array_agg(s.id) INTO v_seen FROM app.school_mail_seen s
    WHERE s.user_id = v_user
      AND (s.connected_account_id = ANY (v_ids)
           OR (s.connected_account_id IS NULL AND lower(s.account) = v_account));
    IF v_seen IS NULL THEN
      RETURN 0;
    END IF;
    DELETE FROM app.school_items i
    WHERE i.source_kind = 'mail' AND i.source_user_id = v_user AND i.source_id = ANY (v_seen);
    GET DIAGNOSTICS v_items = ROW_COUNT;
    DELETE FROM app.school_mail_seen s WHERE s.id = ANY (v_seen);
    SELECT m.household_id INTO v_household FROM app.household_members m WHERE m.user_id = v_user;
    IF v_items > 0 AND v_household IS NOT NULL THEN
      PERFORM app_private.school_bump(v_household);
    END IF;
    INSERT INTO app.audit_events (id, user_id, actor, type, data)
    VALUES (uuidv7(), v_user, 'user', 'account.data_deleted',
            jsonb_build_object('school_items', v_items));
    RETURN v_items;
  END
  $$;
--> statement-breakpoint

-- How many School items were filed from one of the current user's mailboxes (the confirm
-- screen): from mail read from these connections, or, without one, from that address.
CREATE FUNCTION app_private.school_account_item_count(
  p_account text, p_connections uuid[] DEFAULT '{}'
) RETURNS integer
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
    SELECT count(*)::integer FROM app.school_items i
    JOIN app.school_mail_seen s ON s.id = i.source_id
    WHERE i.source_kind = 'mail' AND i.source_user_id = app_private.current_user_id()
      AND s.user_id = app_private.current_user_id()
      AND (s.connected_account_id = ANY (coalesce(p_connections, '{}'))
           OR (s.connected_account_id IS NULL AND lower(s.account) = lower(btrim(p_account))));
  $$;
--> statement-breakpoint

-- A reconnect retires older connections for the same address and app: the school mail read from
-- them now belongs to the new one. Only the current user's own rows, to their own connection.
CREATE FUNCTION app_private.school_repoint_connection(p_from uuid[], p_to uuid) RETURNS integer
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  DECLARE
    v_user uuid := app_private.current_user_id();
    v_n integer;
  BEGIN
    IF v_user IS NULL OR p_from IS NULL OR cardinality(p_from) = 0 OR NOT EXISTS (
         SELECT 1 FROM app.connected_accounts c WHERE c.id = p_to AND c.user_id = v_user) THEN
      RETURN 0;
    END IF;
    UPDATE app.school_mail_seen s SET connected_account_id = p_to
    WHERE s.user_id = v_user AND s.connected_account_id = ANY (p_from);
    GET DIAGNOSTICS v_n = ROW_COUNT;
    RETURN v_n;
  END
  $$;
--> statement-breakpoint
-- Mail items only from a noted email of a still-connected mailbox (same signature and grants).
CREATE OR REPLACE FUNCTION app_private.school_file_items(
  p_child uuid, p_source_kind app.school_source_kind, p_source_id uuid, p_label text,
  p_link text, p_items jsonb
) RETURNS integer
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  DECLARE
    v_me app.household_members%ROWTYPE := app_private.week_me();
    v_child app.household_members%ROWTYPE := app_private.school_child(p_child);
    v_n integer;
    v_conn uuid;
  BEGIN
    IF p_source_kind = 'calendar' OR p_source_id IS NULL
       OR length(p_label) NOT BETWEEN 1 AND 80 OR length(p_link) > 2048 THEN
      RAISE EXCEPTION 'school: bad_source';
    END IF;
    IF v_me.role NOT IN ('admin', 'co_admin') AND p_source_kind <> 'chat' THEN
      RAISE EXCEPTION 'family: not_allowed' USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF jsonb_typeof(p_items) IS DISTINCT FROM 'array' OR jsonb_array_length(p_items) > 50 THEN
      RAISE EXCEPTION 'school: bad_items';
    END IF;
    -- From an email: it must be one the caller's run noted, and its mailbox still connected. The
    -- key-share lock on the connection makes a removal wait for this filing (and its forget then
    -- sees these items), or this filing find the mailbox gone and file nothing.
    IF p_source_kind = 'mail' THEN
      SELECT s.connected_account_id INTO v_conn FROM app.school_mail_seen s
      WHERE s.id = p_source_id AND s.user_id = v_me.user_id;
      IF NOT FOUND THEN
        RETURN 0;
      END IF;
      IF v_conn IS NOT NULL THEN
        PERFORM 1 FROM app.connected_accounts c WHERE c.id = v_conn FOR KEY SHARE;
        IF NOT FOUND THEN
          RETURN 0;
        END IF;
      END IF;
    END IF;
    v_n := app_private.school_upsert(v_child.household_id, v_child.id, p_source_kind,
                                     p_source_id, p_label, p_link, v_me.user_id, p_items);
    IF v_n > 0 THEN
      PERFORM app_private.school_bump(v_child.household_id);
    END IF;
    RETURN v_n;
  END
  $$;
--> statement-breakpoint

-- Keeps the mail rows School items still come from (same signature and grants).
CREATE OR REPLACE FUNCTION app_private.school_refreshed(p_household uuid) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  BEGIN
    UPDATE app.live_pages p
    SET refreshed_at = now(),
        refresh_requested_at = CASE
          WHEN p.refresh_requested_at <= coalesce(p.refresh_claimed_at, now()) THEN NULL
          ELSE p.refresh_requested_at END,
        refresh_claimed_at = NULL
    WHERE p.household_id = p_household AND p.kind = 'school'::app.live_page_kind;
    DELETE FROM app.school_items i
    WHERE i.household_id = p_household
      AND (i.due_at < now() - interval '60 days' OR i.removed_at < now() - interval '14 days'
           OR (i.due_at IS NULL AND i.seen_at < now() - interval '60 days'));
    -- Old mail rows go, except those items still come from: removing the mailbox finds those
    -- items through them.
    DELETE FROM app.school_mail_seen s
    WHERE s.household_id = p_household AND s.created_at < now() - interval '90 days'
      AND NOT EXISTS (SELECT 1 FROM app.school_items i
                      WHERE i.source_kind = 'mail' AND i.source_id = s.id);
  END
  $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION
  app_private.school_forget_account(text, uuid[]),
  app_private.school_account_item_count(text, uuid[]),
  app_private.school_repoint_connection(uuid[], uuid)
  FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION
  app_private.school_forget_account(text, uuid[]),
  app_private.school_account_item_count(text, uuid[]),
  app_private.school_repoint_connection(uuid[], uuid)
  TO rift_app;
