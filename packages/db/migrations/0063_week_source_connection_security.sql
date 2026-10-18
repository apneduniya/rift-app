-- Family Week keyed on the connection (ADR-0022 as built 2026-10-18), as the profile scan's sources
-- are (0059). A calendar connected before its address was known is read under a stand-in label
-- ("Google Calendar account 1a2b"); the address fills in later. Removal used to match the label
-- only, so items read under the stand-in survived removing the account.
--
-- 1. `week_store_account` takes the connection it read (checked to be the caller's own, of that
--    app) and records it on the source and its items. A read under a new label for a connection
--    first relabels what that connection stored (items, source, Otie's marks, suppressions, the
--    event an open handover covers removing), so the page never shows the same event twice.
-- 2. `week_forget_account` and `week_account_item_count` match the removed connections' ids, and
--    the address for rows without one (before 0062, or a connection deleted some other way).
-- 3. `week_repoint_connection`: a reconnect moves rows from the connections it retires to the new
--    one, so a later removal still finds them.
--
-- The old signatures are dropped (a new overload would make existing calls ambiguous); the new
-- parameters default, so a call without them behaves as before.

DROP FUNCTION app_private.week_store_account(text, text, timestamptz, timestamptz, boolean, jsonb);
--> statement-breakpoint
CREATE FUNCTION app_private.week_store_account(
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
  BEGIN
    IF v_me.user_id IS NULL OR p_toolkit NOT IN ('googlecalendar', 'outlook')
       OR length(p_account) NOT BETWEEN 1 AND 320 THEN
      RAISE EXCEPTION 'week: bad_source';
    END IF;
    IF p_connection IS NOT NULL AND NOT EXISTS (
         SELECT 1 FROM app.connected_accounts c
         WHERE c.id = p_connection AND c.user_id = v_me.user_id AND c.toolkit = p_toolkit) THEN
      RAISE EXCEPTION 'week: bad_source';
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

-- Flow E7: the current user removed an account. Deletes what Otie stored from it for Family Week:
-- the items and source rows read from the removed connections (and, for rows without one, from
-- that address), with their handovers by cascade; then Otie's marks and suppressions under any
-- label those rows had. Call before deleting the connection rows (their ids are set null then).
DROP FUNCTION app_private.week_forget_account(text);
--> statement-breakpoint
CREATE FUNCTION app_private.week_forget_account(
  p_account text, p_connections uuid[] DEFAULT '{}'
) RETURNS integer
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  DECLARE
    v_user uuid := app_private.current_user_id();
    v_account text := lower(btrim(p_account));
    v_ids uuid[] := coalesce(p_connections, '{}');
    v_labels text[];
    v_items integer;
    v_household uuid;
  BEGIN
    IF v_user IS NULL OR v_account IS NULL OR v_account = '' THEN
      RETURN 0;
    END IF;
    SELECT array_agg(DISTINCT x.account) INTO v_labels FROM (
      SELECT v_account AS account
      UNION
      SELECT lower(s.account) FROM app.week_sources s
      WHERE s.user_id = v_user AND s.connected_account_id = ANY (v_ids)
      UNION
      SELECT lower(i.account) FROM app.week_items i
      WHERE i.source_user_id = v_user AND i.connected_account_id = ANY (v_ids)) x;
    DELETE FROM app.week_items i
    WHERE i.source_user_id = v_user
      AND (i.connected_account_id = ANY (v_ids)
           OR (i.connected_account_id IS NULL AND lower(i.account) = v_account));
    GET DIAGNOSTICS v_items = ROW_COUNT;
    DELETE FROM app.week_sources s
    WHERE s.user_id = v_user
      AND (s.connected_account_id = ANY (v_ids)
           OR (s.connected_account_id IS NULL AND lower(s.account) = v_account));
    DELETE FROM app.week_otie_events e
    WHERE e.user_id = v_user AND lower(e.account) = ANY (v_labels);
    DELETE FROM app.week_suppressed x
    WHERE x.source_user_id = v_user AND lower(x.account) = ANY (v_labels);
    SELECT m.household_id INTO v_household FROM app.household_members m WHERE m.user_id = v_user;
    IF v_items > 0 AND v_household IS NOT NULL THEN
      PERFORM app_private.week_bump(v_household);
    END IF;
    INSERT INTO app.audit_events (id, user_id, actor, type, data)
    VALUES (uuidv7(), v_user, 'user', 'account.data_deleted', jsonb_build_object('items', v_items));
    RETURN v_items;
  END
  $$;
--> statement-breakpoint

-- How many Family Week items came from one of the current user's accounts (the confirm screen):
-- read from these connections, or, without one, from that address.
DROP FUNCTION app_private.week_account_item_count(text);
--> statement-breakpoint
CREATE FUNCTION app_private.week_account_item_count(
  p_account text, p_connections uuid[] DEFAULT '{}'
) RETURNS integer
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
    SELECT count(*)::integer FROM app.week_items i
    WHERE i.source_user_id = app_private.current_user_id()
      AND (i.connected_account_id = ANY (coalesce(p_connections, '{}'))
           OR (i.connected_account_id IS NULL AND lower(i.account) = lower(btrim(p_account))));
  $$;
--> statement-breakpoint

-- A reconnect retires older connections for the same address and app: what Family Week read from
-- them now belongs to the new one, so removing the account later still finds it. Only the current
-- user's own rows, and only to their own connection. Call before deleting the old rows.
CREATE FUNCTION app_private.week_repoint_connection(p_from uuid[], p_to uuid) RETURNS integer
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
    UPDATE app.week_sources s SET connected_account_id = p_to
    WHERE s.user_id = v_user AND s.connected_account_id = ANY (p_from);
    UPDATE app.week_items i SET connected_account_id = p_to
    WHERE i.source_user_id = v_user AND i.connected_account_id = ANY (p_from);
    GET DIAGNOSTICS v_n = ROW_COUNT;
    RETURN v_n;
  END
  $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION
  app_private.week_store_account(text, text, timestamptz, timestamptz, boolean, jsonb, uuid),
  app_private.week_forget_account(text, uuid[]),
  app_private.week_account_item_count(text, uuid[]),
  app_private.week_repoint_connection(uuid[], uuid)
  FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION
  app_private.week_store_account(text, text, timestamptz, timestamptz, boolean, jsonb, uuid),
  app_private.week_forget_account(text, uuid[]),
  app_private.week_account_item_count(text, uuid[]),
  app_private.week_repoint_connection(uuid[], uuid)
  TO rift_app;
