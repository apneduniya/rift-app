-- Live pages and Family Week (ADR-0022). Every table is system-only (RLS forced, no policies, no
-- grants): members reach them only through the functions below, which check membership on every
-- call and redact per item. A busy/free account's events are stored without title or place, and
-- titles are shown only while the account's current sharing choice is `family_items`.
ALTER TABLE app.live_pages FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE app.week_sources FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE app.week_items FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE app.week_views FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE app.week_otie_events FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE app.week_handovers FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE app.week_suppressed FORCE ROW LEVEL SECURITY;
--> statement-breakpoint

-- The current user's membership, or an error: every member-facing function starts here.
CREATE FUNCTION app_private.week_me() RETURNS app.household_members
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  DECLARE v_me app.household_members%ROWTYPE;
  BEGIN
    SELECT * INTO v_me FROM app.household_members m
    WHERE m.user_id = app_private.current_user_id();
    IF NOT FOUND THEN
      RAISE EXCEPTION 'family: not_allowed' USING ERRCODE = 'insufficient_privilege';
    END IF;
    RETURN v_me;
  END
  $$;
--> statement-breakpoint

-- Whether the family may see titles from this account: its owner chose `family_items` for it.
-- Anything else (busy/free, an account not found, an address not known yet) is busy only.
CREATE FUNCTION app_private.week_account_shares(p_user uuid, p_toolkit text, p_account text)
  RETURNS boolean
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  BEGIN
    RETURN EXISTS (
      SELECT 1 FROM app.connected_accounts a
      WHERE a.user_id = p_user AND a.provider = 'composio' AND a.toolkit = p_toolkit
        AND a.email = lower(btrim(p_account)) AND a.sharing = 'family_items');
  END
  $$;
--> statement-breakpoint

-- A visible change to a family's week: the page's revision goes up.
CREATE FUNCTION app_private.week_bump(p_household uuid) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  BEGIN
    INSERT INTO app.live_pages (household_id, kind, revision) VALUES (p_household, 'week', 1)
    ON CONFLICT (household_id, kind) DO UPDATE SET revision = app.live_pages.revision + 1;
  END
  $$;
--> statement-breakpoint

-- An item's owner: the member it was given to, else the member whose calendar it is on.
CREATE FUNCTION app_private.week_item_owner(p_item uuid) RETURNS uuid
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  DECLARE v_owner uuid;
  BEGIN
    SELECT coalesce(o.id, src.id) INTO v_owner
    FROM app.week_items i
    LEFT JOIN app.household_members o ON o.id = i.owner_member_id AND o.household_id = i.household_id
    LEFT JOIN app.household_members src
      ON src.user_id = i.source_user_id AND src.household_id = i.household_id
    WHERE i.id = p_item;
    RETURN v_owner;
  END
  $$;
--> statement-breakpoint

-- Gives an item to another member: "was X's" for 24 hours, the strip shows it, open asks lapse.
CREATE FUNCTION app_private.week_change_owner(p_item uuid, p_member uuid) RETURNS boolean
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
    RETURN true;
  END
  $$;
--> statement-breakpoint

-- Toolhost refresh, as the account's owner: one calendar account's events in [p_from, p_to). A
-- failed read (p_ok false) only marks the source; its last snapshot stays. A good read upserts
-- what it saw and marks what's gone as removed. Returns how many items changed.
CREATE FUNCTION app_private.week_store_account(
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
      -- Busy/free: never stored, so nothing can show it later.
      v_title := CASE WHEN v_shares THEN left(nullif(btrim(v_item ->> 'title'), ''), 200) END;
      v_location := CASE WHEN v_shares THEN left(nullif(btrim(v_item ->> 'location'), ''), 120) END;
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
      ELSIF v_row.removed_at IS NOT NULL OR v_row.title IS DISTINCT FROM v_title
            OR v_row.location IS DISTINCT FROM v_location OR v_row.starts_at <> v_start
            OR v_row.ends_at <> v_end OR v_row.all_day <> v_all_day THEN
        UPDATE app.week_items
        SET title = v_title, location = v_location, starts_at = v_start, ends_at = v_end,
            all_day = v_all_day, removed_at = NULL, seen_at = now(), changed_at = now()
        WHERE id = v_row.id;
        v_changes := v_changes + 1;
      ELSE
        UPDATE app.week_items SET seen_at = now() WHERE id = v_row.id;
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

-- The current user's family's week between two instants, as they may see it: only items on the
-- calendars of people still in the family; titles and places only from accounts shared as family
-- items right now; the account's address only for the person's own items. Removed items are
-- included (removed_at set) for the "changed" strip.
CREATE FUNCTION app_private.week_items(p_from timestamptz, p_to timestamptz)
  RETURNS TABLE (id uuid, owner_member_id uuid, source_member_id uuid,
                 previous_owner_member_id uuid, owner_changed_at timestamptz, title text,
                 location text, busy boolean, starts_at timestamptz, ends_at timestamptz,
                 all_day boolean, toolkit text, account text, mine boolean, otie_source text,
                 first_seen_at timestamptz, changed_at timestamptz, seen_at timestamptz,
                 removed_at timestamptz, stale boolean)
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
             coalesce(s.last_error_at > coalesce(s.last_ok_at, '-infinity'::timestamptz), false)
      FROM app.week_items i
      JOIN app.household_members src
        ON src.user_id = i.source_user_id AND src.household_id = i.household_id
      LEFT JOIN app.household_members o
        ON o.id = i.owner_member_id AND o.household_id = i.household_id
      LEFT JOIN app.week_sources s
        ON s.household_id = i.household_id AND s.user_id = i.source_user_id
       AND s.toolkit = i.toolkit AND s.account = i.account
      CROSS JOIN LATERAL (
        SELECT i.title IS NOT NULL
               AND app_private.week_account_shares(i.source_user_id, i.toolkit, i.account)
               AS visible) v
      WHERE i.household_id = v_me.household_id AND i.starts_at < p_to AND i.ends_at > p_from
      ORDER BY i.starts_at, i.id;
  END
  $$;
--> statement-breakpoint

-- The page's state for the current user's family, without marking it seen (the model's reads).
CREATE FUNCTION app_private.week_state()
  RETURNS TABLE (revision bigint, refreshed_at timestamptz, refresh_requested_at timestamptz)
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  #variable_conflict use_column
  DECLARE v_me app.household_members%ROWTYPE := app_private.week_me();
  BEGIN
    RETURN QUERY
      SELECT coalesce(p.revision, 0), p.refreshed_at, p.refresh_requested_at
      FROM (SELECT 1) one
      LEFT JOIN app.live_pages p ON p.household_id = v_me.household_id AND p.kind = 'week';
  END
  $$;
--> statement-breakpoint

-- Opening Family Week: records the view and returns the one before it (what the "changed since
-- you last looked" strip compares with). Views within 10 minutes keep the earlier comparison,
-- so reloading the page doesn't empty the strip.
CREATE FUNCTION app_private.week_open() RETURNS timestamptz
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  DECLARE
    v_me app.household_members%ROWTYPE := app_private.week_me();
    v_previous timestamptz;
  BEGIN
    INSERT INTO app.week_views AS w (user_id, household_id, seen_at, previous_seen_at)
    VALUES (v_me.user_id, v_me.household_id, now(), NULL)
    ON CONFLICT (user_id) DO UPDATE
      SET previous_seen_at = CASE
            WHEN w.household_id <> EXCLUDED.household_id THEN NULL
            WHEN w.seen_at < now() - interval '10 minutes' THEN w.seen_at
            ELSE w.previous_seen_at END,
          seen_at = now(),
          household_id = EXCLUDED.household_id
    RETURNING previous_seen_at INTO v_previous;
    RETURN v_previous;
  END
  $$;
--> statement-breakpoint

-- The family's calendar sources: whose, which app, when they last read fine or failed. The
-- address only for the person's own.
CREATE FUNCTION app_private.week_sources_state()
  RETURNS TABLE (member_id uuid, toolkit text, account text, mine boolean,
                 last_ok_at timestamptz, last_error_at timestamptz)
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  #variable_conflict use_column
  DECLARE v_me app.household_members%ROWTYPE := app_private.week_me();
  BEGIN
    RETURN QUERY
      SELECT m.id, s.toolkit, CASE WHEN s.user_id = v_me.user_id THEN s.account END,
             s.user_id = v_me.user_id, s.last_ok_at, s.last_error_at
      FROM app.week_sources s
      JOIN app.household_members m ON m.user_id = s.user_id AND m.household_id = s.household_id
      WHERE s.household_id = v_me.household_id
      ORDER BY m.joined_at, s.toolkit, s.id;
  END
  $$;
--> statement-breakpoint

-- Ask for fresh data (the page's Refresh, or a stale read): at most once a minute.
CREATE FUNCTION app_private.week_request_refresh() RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  DECLARE v_me app.household_members%ROWTYPE := app_private.week_me();
  BEGIN
    INSERT INTO app.live_pages AS p (household_id, kind, refresh_requested_at)
    VALUES (v_me.household_id, 'week', now())
    ON CONFLICT (household_id, kind) DO UPDATE
      SET refresh_requested_at = CASE
            WHEN p.refresh_requested_at IS NULL
              OR p.refresh_requested_at < now() - interval '1 minute' THEN now()
            ELSE p.refresh_requested_at END;
  END
  $$;
--> statement-breakpoint

-- Worker: families whose week should refresh now, claimed for 5 minutes. Due when someone asked,
-- or every 15 minutes while anyone in the family is active (a message in their own chat, or the
-- page opened, in the last 24 hours).
CREATE FUNCTION app_private.week_due_refreshes(p_limit integer)
  RETURNS TABLE (household_id uuid)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  #variable_conflict use_column
  BEGIN
    INSERT INTO app.live_pages (household_id, kind)
    SELECT DISTINCT m.household_id, 'week'::app.live_page_kind
    FROM app.household_members m
    JOIN app.conversations c ON c.user_id = m.user_id AND c.group_id IS NULL
    WHERE c.last_message_at > now() - interval '24 hours'
    ON CONFLICT DO NOTHING;
    RETURN QUERY
      WITH due AS (
        SELECT p.household_id FROM app.live_pages p
        WHERE p.kind = 'week'
          AND (p.refresh_claimed_at IS NULL OR p.refresh_claimed_at < now() - interval '5 minutes')
          AND (p.refresh_requested_at IS NOT NULL
               OR ((p.refreshed_at IS NULL OR p.refreshed_at < now() - interval '15 minutes')
                   AND (EXISTS (
                          SELECT 1 FROM app.household_members m
                          JOIN app.conversations c ON c.user_id = m.user_id AND c.group_id IS NULL
                          WHERE m.household_id = p.household_id
                            AND c.last_message_at > now() - interval '24 hours')
                        OR EXISTS (
                          SELECT 1 FROM app.week_views w
                          WHERE w.household_id = p.household_id
                            AND w.seen_at > now() - interval '24 hours'))))
        ORDER BY p.refresh_requested_at NULLS LAST, p.refreshed_at NULLS FIRST
        LIMIT p_limit
        FOR UPDATE SKIP LOCKED)
      UPDATE app.live_pages p SET refresh_claimed_at = now()
      FROM due WHERE p.household_id = due.household_id AND p.kind = 'week'
      RETURNING p.household_id;
  END
  $$;
--> statement-breakpoint

-- Toolhost: the family's members who have accounts (whose calendars to read), with time zones.
CREATE FUNCTION app_private.week_refresh_members(p_household uuid)
  RETURNS TABLE (user_id uuid, time_zone text, role app.member_role)
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  #variable_conflict use_column
  BEGIN
    RETURN QUERY
      SELECT m.user_id, u.time_zone, m.role
      FROM app.household_members m JOIN app.users u ON u.id = m.user_id
      WHERE m.household_id = p_household AND u.status <> 'deleted'
      ORDER BY (m.role = 'admin') DESC, m.joined_at;
  END
  $$;
--> statement-breakpoint

-- Toolhost: a refresh finished. Clears a request made before it started, and drops what belongs
-- to people who left the family and items over two weeks old.
CREATE FUNCTION app_private.week_refreshed(p_household uuid) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  BEGIN
    UPDATE app.live_pages p
    SET refreshed_at = now(),
        refresh_requested_at = CASE
          WHEN p.refresh_requested_at <= coalesce(p.refresh_claimed_at, now()) THEN NULL
          ELSE p.refresh_requested_at END,
        refresh_claimed_at = NULL
    WHERE p.household_id = p_household AND p.kind = 'week';
    DELETE FROM app.week_items i
    WHERE i.household_id = p_household
      AND (i.ends_at < now() - interval '14 days'
           OR NOT EXISTS (SELECT 1 FROM app.household_members m
                          WHERE m.user_id = i.source_user_id AND m.household_id = p_household));
    DELETE FROM app.week_sources s
    WHERE s.household_id = p_household
      AND NOT EXISTS (SELECT 1 FROM app.household_members m
                      WHERE m.user_id = s.user_id AND m.household_id = p_household);
  END
  $$;
--> statement-breakpoint

-- Change an item's owner from the page: the family's admin or co-admin, or the item's owner, to
-- anyone in the family (child profiles included). Busy blocks have no owner to change.
CREATE FUNCTION app_private.week_set_owner(p_item uuid, p_member uuid) RETURNS boolean
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  DECLARE
    v_me app.household_members%ROWTYPE := app_private.week_me();
    v_item app.week_items%ROWTYPE;
  BEGIN
    SELECT * INTO v_item FROM app.week_items i
    WHERE i.id = p_item AND i.household_id = v_me.household_id AND i.removed_at IS NULL
    FOR UPDATE;
    IF NOT FOUND OR NOT EXISTS (
      SELECT 1 FROM app.household_members m
      WHERE m.id = p_member AND m.household_id = v_me.household_id) THEN
      RAISE EXCEPTION 'family: bad_member' USING ERRCODE = 'check_violation';
    END IF;
    IF v_item.title IS NULL OR NOT app_private.week_account_shares(
         v_item.source_user_id, v_item.toolkit, v_item.account) THEN
      RAISE EXCEPTION 'family: busy_item' USING ERRCODE = 'check_violation';
    END IF;
    IF v_me.role NOT IN ('admin', 'co_admin')
       AND app_private.week_item_owner(p_item) IS DISTINCT FROM v_me.id THEN
      RAISE EXCEPTION 'family: not_allowed' USING ERRCODE = 'insufficient_privilege';
    END IF;
    RETURN app_private.week_change_owner(p_item, p_member);
  END
  $$;
--> statement-breakpoint

-- "Ask someone to take a slot" (current user: the item's owner, or the admin or co-admin). For a
-- member with a chat, queues the ask in their own chat (the gateway's reply-first gate still
-- decides delivery) and returns 'asked'. A child profile has no chat: parents give it the item
-- directly ('assigned'), as they do when they take it themselves. Otherwise one of 'not_found',
-- 'busy_item', 'not_allowed', 'bad_member', 'same_owner', 'no_chat'.
CREATE FUNCTION app_private.week_ask_handover(
  p_id uuid, p_item uuid, p_to uuid, p_outbox_id uuid, p_payload jsonb
) RETURNS text
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  DECLARE
    v_me app.household_members%ROWTYPE := app_private.week_me();
    v_item app.week_items%ROWTYPE;
    v_to app.household_members%ROWTYPE;
    v_owner uuid;
    v_conversation uuid;
    v_parent boolean := v_me.role IN ('admin', 'co_admin');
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
    v_owner := app_private.week_item_owner(p_item);
    IF v_owner IS DISTINCT FROM v_me.id AND NOT v_parent THEN
      RETURN 'not_allowed';
    END IF;
    SELECT * INTO v_to FROM app.household_members m
    WHERE m.id = p_to AND m.household_id = v_me.household_id;
    IF NOT FOUND THEN
      RETURN 'bad_member';
    END IF;
    IF v_to.id = v_owner THEN
      RETURN 'same_owner';
    END IF;
    IF v_to.role = 'child_profile' OR v_to.id = v_me.id THEN
      IF NOT v_parent THEN
        RETURN 'not_allowed';
      END IF;
      PERFORM app_private.week_change_owner(p_item, v_to.id);
      RETURN 'assigned';
    END IF;
    SELECT c.id INTO v_conversation FROM app.conversations c
    WHERE c.user_id = v_to.user_id AND c.group_id IS NULL AND c.channel = 'whatsapp'
    ORDER BY c.last_message_at DESC NULLS LAST LIMIT 1;
    IF v_conversation IS NULL THEN
      RETURN 'no_chat';
    END IF;
    UPDATE app.week_handovers SET status = 'expired', answered_at = now()
    WHERE item_id = p_item AND status = 'asked';
    INSERT INTO app.week_handovers (id, household_id, item_id, from_member_id, to_member_id,
                                    asked_by)
    VALUES (p_id, v_me.household_id, p_item, v_owner, v_to.id, v_me.user_id);
    INSERT INTO app.outbox_messages (id, user_id, conversation_id, idempotency_key, payload)
    VALUES (p_outbox_id, v_to.user_id, v_conversation, 'week-handover:' || p_id::text, p_payload)
    ON CONFLICT (idempotency_key) DO NOTHING;
    RETURN 'asked';
  END
  $$;
--> statement-breakpoint

-- Whether a family member can be asked in their own chat: they have one and have written in it
-- (ADR-0002: never message anyone who hasn't messaged Otie first). Current user, same family.
CREATE FUNCTION app_private.week_member_reachable(p_member uuid) RETURNS boolean
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  DECLARE v_me app.household_members%ROWTYPE := app_private.week_me();
  BEGIN
    RETURN EXISTS (
      SELECT 1 FROM app.household_members m
      JOIN app.conversations c
        ON c.user_id = m.user_id AND c.group_id IS NULL AND c.channel = 'whatsapp'
      WHERE m.id = p_member AND m.household_id = v_me.household_id
        AND EXISTS (SELECT 1 FROM app.messages msg
                    WHERE msg.conversation_id = c.id AND msg.direction = 'inbound'));
  END
  $$;
--> statement-breakpoint

-- Gateway: the newest open ask to this person (within 24 hours), to answer "Take it"/"Not now".
CREATE FUNCTION app_private.week_open_handover(p_user uuid)
  RETURNS TABLE (id uuid, title text, starts_at timestamptz, ends_at timestamptz,
                 all_day boolean, from_name text, asked_by uuid, asker_name text,
                 to_name text, time_zone text)
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  #variable_conflict use_column
  BEGIN
    RETURN QUERY
      SELECT h.id, i.title, i.starts_at, i.ends_at, i.all_day,
             coalesce(fm.display_name, fu.display_name), h.asked_by,
             coalesce(am.display_name, au.display_name), coalesce(tm.display_name, u.display_name),
             u.time_zone
      FROM app.week_handovers h
      JOIN app.household_members tm ON tm.id = h.to_member_id AND tm.user_id = p_user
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

-- Gateway: the person's explicit answer to that ask. Yes: the item is theirs (and, if it is on
-- someone else's calendar, the move is queued for the toolhost); no: declined. Either way the
-- person who asked is told in their own chat (p_payload, built by the gateway). False if the ask
-- is no longer open or not theirs.
CREATE FUNCTION app_private.week_answer_handover(
  p_user uuid, p_handover uuid, p_yes boolean, p_outbox_id uuid, p_payload jsonb
) RETURNS boolean
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  DECLARE
    v_h app.week_handovers%ROWTYPE;
    v_to app.household_members%ROWTYPE;
    v_item app.week_items%ROWTYPE;
    v_conversation uuid;
  BEGIN
    SELECT * INTO v_h FROM app.week_handovers h WHERE h.id = p_handover FOR UPDATE;
    IF NOT FOUND OR v_h.status <> 'asked' OR v_h.created_at <= now() - interval '24 hours' THEN
      RETURN false;
    END IF;
    SELECT * INTO v_to FROM app.household_members m
    WHERE m.id = v_h.to_member_id AND m.user_id = p_user AND m.household_id = v_h.household_id;
    SELECT * INTO v_item FROM app.week_items i
    WHERE i.id = v_h.item_id AND i.removed_at IS NULL FOR UPDATE;
    IF v_to.id IS NULL OR v_item.id IS NULL THEN
      RETURN false;
    END IF;
    IF p_yes THEN
      PERFORM app_private.week_change_owner(v_item.id, v_to.id);
      UPDATE app.week_handovers
      SET status = 'accepted', answered_at = now(),
          sync = CASE WHEN v_item.source_user_id <> p_user THEN 'pending'::app.week_handover_sync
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

-- Worker: accepted handovers whose calendar move hasn't run, claimed for 10 minutes. A move that
-- started and never finished (`moving` past its claim) becomes `failed`: it is never run twice,
-- so a retry can't put a second event on anyone's calendar.
CREATE FUNCTION app_private.week_due_handover_syncs(p_limit integer)
  RETURNS TABLE (id uuid)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  #variable_conflict use_column
  BEGIN
    UPDATE app.week_handovers h SET sync = 'failed', sync_claimed_at = NULL
    WHERE h.sync = 'moving' AND h.sync_claimed_at < now() - interval '10 minutes';
    RETURN QUERY
      WITH due AS (
        SELECT h.id FROM app.week_handovers h
        WHERE h.status = 'accepted' AND h.sync = 'pending'
          AND h.answered_at > now() - interval '1 day'
          AND (h.sync_claimed_at IS NULL OR h.sync_claimed_at < now() - interval '10 minutes')
        ORDER BY h.answered_at LIMIT p_limit FOR UPDATE SKIP LOCKED)
      UPDATE app.week_handovers h SET sync_claimed_at = now()
      FROM due WHERE h.id = due.id
      RETURNING h.id;
  END
  $$;
--> statement-breakpoint

-- Toolhost: start a handover's calendar move, once. True only for the caller that turns
-- `pending` into `moving`; every later try (a retry, a second job) gets false and does nothing.
CREATE FUNCTION app_private.week_begin_handover_sync(p_handover uuid) RETURNS boolean
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  BEGIN
    UPDATE app.week_handovers SET sync = 'moving', sync_claimed_at = now()
    WHERE id = p_handover AND status = 'accepted' AND sync = 'pending';
    RETURN FOUND;
  END
  $$;
--> statement-breakpoint

-- Toolhost: what moving a handed-over event needs: the event as stored, the new owner and the
-- account it is on now, and each person's private chat (for the policy's turn context).
CREATE FUNCTION app_private.week_handover_sync_info(p_handover uuid)
  RETURNS TABLE (item_id uuid, source_user_id uuid, toolkit text, account text,
                 external_id text, title text, location text, starts_at timestamptz,
                 ends_at timestamptz, all_day boolean, new_user_id uuid,
                 new_conversation_id uuid, new_time_zone text, old_conversation_id uuid,
                 old_time_zone text)
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  #variable_conflict use_column
  BEGIN
    RETURN QUERY
      SELECT i.id, i.source_user_id, i.toolkit, i.account, i.external_id, i.title, i.location,
             i.starts_at, i.ends_at, i.all_day, tm.user_id,
             (SELECT c.id FROM app.conversations c
              WHERE c.user_id = tm.user_id AND c.group_id IS NULL AND c.channel = 'whatsapp'
              ORDER BY c.last_message_at DESC NULLS LAST LIMIT 1),
             nu.time_zone,
             (SELECT c.id FROM app.conversations c
              WHERE c.user_id = i.source_user_id AND c.group_id IS NULL AND c.channel = 'whatsapp'
              ORDER BY c.last_message_at DESC NULLS LAST LIMIT 1),
             ou.time_zone
      FROM app.week_handovers h
      JOIN app.week_items i ON i.id = h.item_id
      JOIN app.household_members tm ON tm.id = h.to_member_id
      JOIN app.users nu ON nu.id = tm.user_id
      JOIN app.users ou ON ou.id = i.source_user_id
      WHERE h.id = p_handover AND h.status = 'accepted' AND h.sync = 'moving'
        AND tm.user_id IS NOT NULL;
  END
  $$;
--> statement-breakpoint

-- Toolhost: the move ran (or couldn't). With the new event, the item follows it to the new
-- owner's calendar, and the old copy is kept out of later refreshes.
CREATE FUNCTION app_private.week_handover_synced(
  p_handover uuid, p_ok boolean, p_toolkit text, p_account text, p_external_id text
) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  DECLARE
    v_h app.week_handovers%ROWTYPE;
    v_item app.week_items%ROWTYPE;
    v_new_user uuid;
  BEGIN
    SELECT * INTO v_h FROM app.week_handovers WHERE id = p_handover FOR UPDATE;
    IF NOT FOUND OR v_h.sync <> 'moving' THEN
      RETURN;
    END IF;
    UPDATE app.week_handovers
    SET sync = CASE WHEN p_ok THEN 'done'::app.week_handover_sync
                    ELSE 'failed'::app.week_handover_sync END,
        sync_claimed_at = NULL
    WHERE id = v_h.id;
    IF NOT p_ok OR p_external_id IS NULL THEN
      RETURN;
    END IF;
    SELECT m.user_id INTO v_new_user FROM app.household_members m WHERE m.id = v_h.to_member_id;
    SELECT * INTO v_item FROM app.week_items WHERE id = v_h.item_id FOR UPDATE;
    IF v_item.id IS NULL OR v_new_user IS NULL THEN
      RETURN;
    END IF;
    INSERT INTO app.week_suppressed (household_id, source_user_id, toolkit, account, external_id)
    VALUES (v_item.household_id, v_item.source_user_id, v_item.toolkit, v_item.account,
            v_item.external_id)
    ON CONFLICT DO NOTHING;
    -- A refresh may have seen the new event first: that copy gives way to the handed-over item.
    DELETE FROM app.week_items
    WHERE household_id = v_item.household_id AND source_user_id = v_new_user
      AND toolkit = p_toolkit AND account = p_account AND external_id = p_external_id
      AND id <> v_item.id;
    UPDATE app.week_items
    SET source_user_id = v_new_user, toolkit = p_toolkit, account = p_account,
        external_id = p_external_id
    WHERE id = v_item.id;
  END
  $$;
--> statement-breakpoint

-- calendar_add_event succeeded (current user): remember the event as Otie's, with where it came
-- from and, if named and unambiguous, the family member it is for.
CREATE FUNCTION app_private.week_note_otie_event(
  p_toolkit text, p_account text, p_external_id text, p_source text, p_owner_name text
) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  DECLARE
    v_user uuid := app_private.current_user_id();
    v_household uuid;
    v_owner uuid;
    v_source text := left(coalesce(nullif(btrim(p_source), ''), 'chat'), 80);
  BEGIN
    IF v_user IS NULL THEN
      RAISE EXCEPTION 'week: no current user';
    END IF;
    SELECT m.household_id INTO v_household FROM app.household_members m WHERE m.user_id = v_user;
    IF v_household IS NOT NULL AND nullif(btrim(p_owner_name), '') IS NOT NULL THEN
      SELECT min(m.id::text)::uuid INTO v_owner
      FROM app.household_members m LEFT JOIN app.users u ON u.id = m.user_id
      WHERE m.household_id = v_household
        AND lower(split_part(btrim(coalesce(m.display_name, u.display_name, '')), ' ', 1))
          = lower(split_part(btrim(p_owner_name), ' ', 1))
      HAVING count(*) = 1;
    END IF;
    INSERT INTO app.week_otie_events (user_id, toolkit, account, external_id, source,
                                      owner_member_id)
    VALUES (v_user, p_toolkit, p_account, p_external_id, v_source, v_owner)
    ON CONFLICT DO NOTHING;
    UPDATE app.week_items i
    SET otie_source = v_source, owner_member_id = coalesce(i.owner_member_id, v_owner)
    WHERE i.source_user_id = v_user AND i.toolkit = p_toolkit AND i.account = p_account
      AND i.external_id = p_external_id;
  END
  $$;
--> statement-breakpoint

REVOKE ALL ON FUNCTION
  app_private.week_me(),
  app_private.week_account_shares(uuid, text, text),
  app_private.week_bump(uuid),
  app_private.week_item_owner(uuid),
  app_private.week_change_owner(uuid, uuid),
  app_private.week_store_account(text, text, timestamptz, timestamptz, boolean, jsonb),
  app_private.week_items(timestamptz, timestamptz),
  app_private.week_state(),
  app_private.week_open(),
  app_private.week_sources_state(),
  app_private.week_request_refresh(),
  app_private.week_due_refreshes(integer),
  app_private.week_refresh_members(uuid),
  app_private.week_refreshed(uuid),
  app_private.week_set_owner(uuid, uuid),
  app_private.week_ask_handover(uuid, uuid, uuid, uuid, jsonb),
  app_private.week_member_reachable(uuid),
  app_private.week_open_handover(uuid),
  app_private.week_answer_handover(uuid, uuid, boolean, uuid, jsonb),
  app_private.week_due_handover_syncs(integer),
  app_private.week_begin_handover_sync(uuid),
  app_private.week_handover_sync_info(uuid),
  app_private.week_handover_synced(uuid, boolean, text, text, text),
  app_private.week_note_otie_event(text, text, text, text, text)
  FROM PUBLIC;
--> statement-breakpoint
-- Internal helpers (week_me, week_account_shares, week_bump, week_item_owner, week_change_owner)
-- stay callable only from the functions above.
GRANT EXECUTE ON FUNCTION
  app_private.week_store_account(text, text, timestamptz, timestamptz, boolean, jsonb),
  app_private.week_items(timestamptz, timestamptz),
  app_private.week_state(),
  app_private.week_open(),
  app_private.week_sources_state(),
  app_private.week_request_refresh(),
  app_private.week_due_refreshes(integer),
  app_private.week_refresh_members(uuid),
  app_private.week_refreshed(uuid),
  app_private.week_set_owner(uuid, uuid),
  app_private.week_ask_handover(uuid, uuid, uuid, uuid, jsonb),
  app_private.week_member_reachable(uuid),
  app_private.week_open_handover(uuid),
  app_private.week_answer_handover(uuid, uuid, boolean, uuid, jsonb),
  app_private.week_due_handover_syncs(integer),
  app_private.week_begin_handover_sync(uuid),
  app_private.week_handover_sync_info(uuid),
  app_private.week_handover_synced(uuid, boolean, text, text, text),
  app_private.week_note_otie_event(text, text, text, text, text)
  TO rift_app;
