-- The School page (ADR-0024, on ADR-0022's live pages). Every table is system-only (RLS forced,
-- no policies, no grants): members reach them only through the functions below. Who sees a
-- child's page: the admin and co-admin of the child's family see every child; a child with a
-- phone sees only their own; nobody else sees anything. Calendar link URLs are encrypted by the
-- caller and never returned to members.
--
-- 'school' was added to app.live_page_kind in 0060, in the same transaction as this file, so it
-- is used only inside plpgsql bodies (resolved when they run, after the commit).
ALTER TABLE app.school_feeds FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE app.school_items FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE app.school_mail_seen FORCE ROW LEVEL SECURITY;
--> statement-breakpoint

-- The child whose page the current user wants, if they may see it; else 'family: not_allowed'.
CREATE FUNCTION app_private.school_child(p_child uuid) RETURNS app.household_members
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  DECLARE
    v_me app.household_members%ROWTYPE := app_private.week_me();
    v_child app.household_members%ROWTYPE;
  BEGIN
    SELECT * INTO v_child FROM app.household_members c
    WHERE c.id = p_child AND c.household_id = v_me.household_id
      AND c.role IN ('child', 'child_profile');
    IF NOT FOUND OR NOT (v_me.role IN ('admin', 'co_admin') OR v_me.id = v_child.id) THEN
      RAISE EXCEPTION 'family: not_allowed' USING ERRCODE = 'insufficient_privilege';
    END IF;
    RETURN v_child;
  END
  $$;
--> statement-breakpoint

-- The current user's membership if they are a parent (admin or co-admin); else not_allowed.
CREATE FUNCTION app_private.school_parent() RETURNS app.household_members
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  DECLARE v_me app.household_members%ROWTYPE := app_private.week_me();
  BEGIN
    IF v_me.role NOT IN ('admin', 'co_admin') THEN
      RAISE EXCEPTION 'family: not_allowed' USING ERRCODE = 'insufficient_privilege';
    END IF;
    RETURN v_me;
  END
  $$;
--> statement-breakpoint

-- A visible change to a family's School pages.
CREATE FUNCTION app_private.school_bump(p_household uuid) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  BEGIN
    INSERT INTO app.live_pages (household_id, kind, revision)
    VALUES (p_household, 'school'::app.live_page_kind, 1)
    ON CONFLICT (household_id, kind) DO UPDATE SET revision = app.live_pages.revision + 1;
  END
  $$;
--> statement-breakpoint

-- Upserts one source's items for a child; returns how many changed. p_prefix namespaces the
-- external ids (a feed's id, a mail's id, a chat message's id).
CREATE FUNCTION app_private.school_upsert(
  p_household uuid, p_child uuid, p_source_kind app.school_source_kind, p_source_id uuid,
  p_label text, p_link text, p_user uuid, p_items jsonb
) RETURNS integer
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  DECLARE
    v_item jsonb;
    v_row app.school_items%ROWTYPE;
    v_changes integer := 0;
    v_ext text;
    v_kind app.school_item_kind;
    v_title text;
    v_subject text;
    v_due timestamptz;
    v_all_day boolean;
    v_status app.school_item_status;
    v_grade text;
    v_sign text;
  BEGIN
    IF jsonb_typeof(p_items) IS DISTINCT FROM 'array' OR jsonb_array_length(p_items) > 500 THEN
      RAISE EXCEPTION 'school: bad_items';
    END IF;
    FOR v_item IN SELECT value FROM jsonb_array_elements(p_items) LOOP
      v_ext := left(v_item ->> 'external_id', 1100);
      v_title := left(nullif(btrim(v_item ->> 'title'), ''), 200);
      CONTINUE WHEN v_ext IS NULL OR v_title IS NULL;
      BEGIN
        v_kind := (v_item ->> 'kind')::app.school_item_kind;
        v_status := (v_item ->> 'status')::app.school_item_status;
        v_due := (v_item ->> 'due_at')::timestamptz;
      EXCEPTION WHEN invalid_text_representation OR datetime_field_overflow
                     OR invalid_datetime_format THEN
        CONTINUE;
      END;
      CONTINUE WHEN v_kind IS NULL;
      v_subject := left(nullif(btrim(v_item ->> 'subject'), ''), 80);
      v_all_day := coalesce((v_item ->> 'all_day')::boolean, false);
      v_grade := left(nullif(btrim(v_item ->> 'grade'), ''), 40);
      v_sign := left(nullif(btrim(v_item ->> 'sign_in'), ''), 60);

      SELECT * INTO v_row FROM app.school_items i
      WHERE i.child_member_id = p_child AND i.source_kind = p_source_kind
        AND i.external_id = v_ext
      FOR UPDATE;
      IF NOT FOUND THEN
        INSERT INTO app.school_items (id, household_id, child_member_id, kind, title, subject,
                                      due_at, all_day, status, grade, sign_in, source_kind,
                                      source_id, source_label, source_link, source_user_id,
                                      external_id)
        VALUES (uuidv7(), p_household, p_child, v_kind, v_title, v_subject, v_due, v_all_day,
                v_status, v_grade, v_sign, p_source_kind, p_source_id, p_label, p_link, p_user,
                v_ext);
        v_changes := v_changes + 1;
      ELSIF v_row.removed_at IS NOT NULL OR v_row.kind <> v_kind OR v_row.title <> v_title
            OR v_row.subject IS DISTINCT FROM v_subject OR v_row.due_at IS DISTINCT FROM v_due
            OR v_row.all_day <> v_all_day OR v_row.status IS DISTINCT FROM v_status
            OR v_row.grade IS DISTINCT FROM v_grade OR v_row.sign_in IS DISTINCT FROM v_sign THEN
        UPDATE app.school_items
        SET kind = v_kind, title = v_title, subject = v_subject, due_at = v_due,
            all_day = v_all_day, status = v_status, grade = v_grade, sign_in = v_sign,
            source_label = p_label, source_link = p_link, removed_at = NULL, seen_at = now(),
            changed_at = now()
        WHERE id = v_row.id;
        v_changes := v_changes + 1;
      ELSE
        UPDATE app.school_items SET seen_at = now() WHERE id = v_row.id;
      END IF;
    END LOOP;
    RETURN v_changes;
  END
  $$;
--> statement-breakpoint

-- The children whose School page the current user may open (parents: every child; a child: only
-- themself; anyone else: none).
CREATE FUNCTION app_private.school_children()
  RETURNS TABLE (member_id uuid, name text, role app.member_role, colour app.member_colour,
                 school_level text, me boolean)
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  #variable_conflict use_column
  DECLARE v_me app.household_members%ROWTYPE := app_private.week_me();
  BEGIN
    RETURN QUERY
      SELECT c.id, coalesce(c.display_name, u.display_name, ''), c.role, c.colour,
             c.school_level, c.id = v_me.id
      FROM app.household_members c LEFT JOIN app.users u ON u.id = c.user_id
      WHERE c.household_id = v_me.household_id AND c.role IN ('child', 'child_profile')
        AND (v_me.role IN ('admin', 'co_admin') OR c.id = v_me.id)
      ORDER BY c.joined_at, c.id;
  END
  $$;
--> statement-breakpoint

-- One child's items, as the current user may see them. The link to an email opens only for the
-- person whose mailbox it is in.
CREATE FUNCTION app_private.school_items(p_child uuid)
  RETURNS TABLE (id uuid, kind app.school_item_kind, title text, subject text,
                 due_at timestamptz, all_day boolean, status app.school_item_status, grade text,
                 sign_in text, source_kind app.school_source_kind, source_label text,
                 source_link text, mine boolean, first_seen_at timestamptz,
                 changed_at timestamptz, seen_at timestamptz, stale boolean)
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  #variable_conflict use_column
  DECLARE
    v_child app.household_members%ROWTYPE := app_private.school_child(p_child);
    v_user uuid := app_private.current_user_id();
  BEGIN
    RETURN QUERY
      SELECT i.id, i.kind, i.title, i.subject, i.due_at, i.all_day, i.status, i.grade,
             i.sign_in, i.source_kind, i.source_label,
             CASE WHEN i.source_user_id = v_user THEN i.source_link END,
             i.source_user_id IS NOT DISTINCT FROM v_user, i.first_seen_at, i.changed_at,
             i.seen_at,
             coalesce(f.last_error_at > coalesce(f.last_ok_at, '-infinity'::timestamptz), false)
      FROM app.school_items i
      LEFT JOIN app.school_feeds f ON i.source_kind = 'calendar' AND f.id = i.source_id
      WHERE i.child_member_id = v_child.id AND i.household_id = v_child.household_id
        AND i.removed_at IS NULL
      ORDER BY i.due_at NULLS LAST, i.id;
  END
  $$;
--> statement-breakpoint

-- The family's School page state (refresh is per family: one sweep reads every child's sources).
CREATE FUNCTION app_private.school_state()
  RETURNS TABLE (revision bigint, refreshed_at timestamptz, refresh_requested_at timestamptz)
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  #variable_conflict use_column
  DECLARE v_me app.household_members%ROWTYPE := app_private.week_me();
  BEGIN
    RETURN QUERY
      SELECT coalesce(p.revision, 0), p.refreshed_at, p.refresh_requested_at
      FROM (SELECT 1) one
      LEFT JOIN app.live_pages p
        ON p.household_id = v_me.household_id AND p.kind = 'school'::app.live_page_kind;
  END
  $$;
--> statement-breakpoint

-- A child's calendar links, without their URLs: host, when added, how the last read went.
CREATE FUNCTION app_private.school_feeds_state(p_child uuid)
  RETURNS TABLE (id uuid, host text, created_at timestamptz, last_ok_at timestamptz,
                 last_error_at timestamptz, last_error text)
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  #variable_conflict use_column
  DECLARE v_child app.household_members%ROWTYPE := app_private.school_child(p_child);
  BEGIN
    RETURN QUERY
      SELECT f.id, f.host, f.created_at, f.last_ok_at, f.last_error_at, f.last_error
      FROM app.school_feeds f
      WHERE f.child_member_id = v_child.id
      ORDER BY f.created_at, f.id;
  END
  $$;
--> statement-breakpoint

-- Ask for fresh data (Refresh, a stale read): at most once a minute.
CREATE FUNCTION app_private.school_request_refresh() RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  DECLARE v_me app.household_members%ROWTYPE := app_private.week_me();
  BEGIN
    INSERT INTO app.live_pages AS p (household_id, kind, refresh_requested_at)
    VALUES (v_me.household_id, 'school'::app.live_page_kind, now())
    ON CONFLICT (household_id, kind) DO UPDATE
      SET refresh_requested_at = CASE
            WHEN p.refresh_requested_at IS NULL
              OR p.refresh_requested_at < now() - interval '1 minute' THEN now()
            ELSE p.refresh_requested_at END;
  END
  $$;
--> statement-breakpoint

-- A parent adds a calendar link for a child (already validated and encrypted by the caller,
-- bound to p_id). 'added', 'exists' (same link for this child) or 'too_many' (5 per child).
CREATE FUNCTION app_private.school_feed_add(
  p_id uuid, p_child uuid, p_envelope text, p_hash text, p_host text
) RETURNS text
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  DECLARE
    v_me app.household_members%ROWTYPE := app_private.school_parent();
    v_child app.household_members%ROWTYPE := app_private.school_child(p_child);
  BEGIN
    IF p_envelope IS NULL OR p_envelope NOT LIKE '{"v":1,%' OR length(p_envelope) > 8000
       OR p_hash !~ '^[0-9a-f]{64}$' OR length(p_host) NOT BETWEEN 1 AND 253 THEN
      RAISE EXCEPTION 'school: bad_feed';
    END IF;
    IF EXISTS (SELECT 1 FROM app.school_feeds f
               WHERE f.child_member_id = v_child.id AND f.url_hash = p_hash) THEN
      RETURN 'exists';
    END IF;
    IF (SELECT count(*) FROM app.school_feeds f WHERE f.child_member_id = v_child.id) >= 5 THEN
      RETURN 'too_many';
    END IF;
    INSERT INTO app.school_feeds (id, household_id, child_member_id, url_envelope, url_hash, host,
                                  added_by)
    VALUES (p_id, v_child.household_id, v_child.id, p_envelope, p_hash, lower(p_host),
            v_me.user_id);
    PERFORM app_private.school_request_refresh();
    RETURN 'added';
  END
  $$;
--> statement-breakpoint

-- A parent removes a calendar link; its items go with it.
CREATE FUNCTION app_private.school_feed_remove(p_id uuid) RETURNS boolean
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  DECLARE
    v_me app.household_members%ROWTYPE := app_private.school_parent();
    v_feed app.school_feeds%ROWTYPE;
  BEGIN
    DELETE FROM app.school_feeds f WHERE f.id = p_id AND f.household_id = v_me.household_id
    RETURNING * INTO v_feed;
    IF NOT FOUND THEN
      RETURN false;
    END IF;
    DELETE FROM app.school_items i WHERE i.source_kind = 'calendar' AND i.source_id = v_feed.id;
    PERFORM app_private.school_bump(v_me.household_id);
    RETURN true;
  END
  $$;
--> statement-breakpoint

-- The current user files items about a child from a chat message or a school email (the
-- toolhost, after the model read it). Parents for any child; a child only for themself and only
-- from their own chat. Returns how many changed.
CREATE FUNCTION app_private.school_file_items(
  p_child uuid, p_source_kind app.school_source_kind, p_source_id uuid, p_label text,
  p_link text, p_items jsonb
) RETURNS integer
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  DECLARE
    v_me app.household_members%ROWTYPE := app_private.week_me();
    v_child app.household_members%ROWTYPE := app_private.school_child(p_child);
    v_n integer;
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
    v_n := app_private.school_upsert(v_child.household_id, v_child.id, p_source_kind,
                                     p_source_id, p_label, p_link, v_me.user_id, p_items);
    IF v_n > 0 THEN
      PERFORM app_private.school_bump(v_child.household_id);
    END IF;
    RETURN v_n;
  END
  $$;
--> statement-breakpoint

-- Worker: families whose School pages should refresh now, claimed for 10 minutes. Due when
-- someone asked, or once a day for families with a calendar link or a parent's school mail to
-- read.
CREATE FUNCTION app_private.school_due_refreshes(p_limit integer)
  RETURNS TABLE (household_id uuid)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  #variable_conflict use_column
  BEGIN
    INSERT INTO app.live_pages (household_id, kind)
    SELECT DISTINCT f.household_id, 'school'::app.live_page_kind FROM app.school_feeds f
    UNION
    SELECT DISTINCT m.household_id, 'school'::app.live_page_kind
    FROM app.household_members m
    JOIN app.connected_accounts a ON a.user_id = m.user_id
    WHERE m.role IN ('admin', 'co_admin') AND a.provider = 'composio' AND a.status = 'ok'
      AND a.toolkit IN ('gmail', 'outlook')
      AND EXISTS (SELECT 1 FROM app.household_members c
                  WHERE c.household_id = m.household_id AND c.role IN ('child', 'child_profile'))
    ON CONFLICT DO NOTHING;
    RETURN QUERY
      WITH due AS (
        SELECT p.household_id FROM app.live_pages p
        WHERE p.kind = 'school'::app.live_page_kind
          AND (p.refresh_claimed_at IS NULL OR p.refresh_claimed_at < now() - interval '10 minutes')
          AND (p.refresh_requested_at IS NOT NULL
               OR p.refreshed_at IS NULL OR p.refreshed_at < now() - interval '24 hours')
        ORDER BY p.refresh_requested_at NULLS LAST, p.refreshed_at NULLS FIRST
        LIMIT p_limit
        FOR UPDATE SKIP LOCKED)
      UPDATE app.live_pages p SET refresh_claimed_at = now()
      FROM due WHERE p.household_id = due.household_id AND p.kind = 'school'::app.live_page_kind
      RETURNING p.household_id;
  END
  $$;
--> statement-breakpoint

-- Toolhost: the family's calendar links to read (encrypted), and the family's time zone (the
-- admin's) for all-day dates and floating times.
CREATE FUNCTION app_private.school_refresh_feeds(p_household uuid)
  RETURNS TABLE (id uuid, child_member_id uuid, url_envelope text, time_zone text)
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  #variable_conflict use_column
  BEGIN
    RETURN QUERY
      SELECT f.id, f.child_member_id, f.url_envelope,
             coalesce((SELECT u.time_zone FROM app.household_members m
                       JOIN app.users u ON u.id = m.user_id
                       WHERE m.household_id = p_household AND m.role = 'admin'),
                      'Asia/Singapore')
      FROM app.school_feeds f
      WHERE f.household_id = p_household
      ORDER BY f.created_at, f.id;
  END
  $$;
--> statement-breakpoint

-- Toolhost: one calendar link's read. A failed read only marks the link (its items stay, shown as
-- not updated). A good read upserts what it saw and removes what's gone from the link.
CREATE FUNCTION app_private.school_store_feed(
  p_feed uuid, p_ok boolean, p_error text, p_items jsonb
) RETURNS integer
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  DECLARE
    v_feed app.school_feeds%ROWTYPE;
    v_changes integer;
    v_n integer;
  BEGIN
    SELECT * INTO v_feed FROM app.school_feeds f WHERE f.id = p_feed FOR UPDATE;
    IF NOT FOUND THEN
      RETURN 0;
    END IF;
    IF NOT p_ok THEN
      UPDATE app.school_feeds SET last_error_at = now(), last_error = left(p_error, 40)
      WHERE id = p_feed;
      RETURN 0;
    END IF;
    UPDATE app.school_feeds SET last_ok_at = now(), last_error = NULL WHERE id = p_feed;
    v_changes := app_private.school_upsert(v_feed.household_id, v_feed.child_member_id,
                                           'calendar', v_feed.id, v_feed.host || ' calendar',
                                           NULL, NULL, p_items);
    UPDATE app.school_items i SET removed_at = now(), changed_at = now()
    WHERE i.source_kind = 'calendar' AND i.source_id = v_feed.id AND i.removed_at IS NULL
      AND NOT (i.external_id IN (SELECT value ->> 'external_id'
                                 FROM jsonb_array_elements(p_items)));
    GET DIAGNOSTICS v_n = ROW_COUNT;
    v_changes := v_changes + v_n;
    IF v_changes > 0 THEN
      PERFORM app_private.school_bump(v_feed.household_id);
    END IF;
    RETURN v_changes;
  END
  $$;
--> statement-breakpoint

-- Toolhost: the family's parents whose mail is read for school items (with their time zone).
CREATE FUNCTION app_private.school_mail_parents(p_household uuid)
  RETURNS TABLE (user_id uuid, time_zone text)
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  #variable_conflict use_column
  BEGIN
    RETURN QUERY
      SELECT m.user_id, u.time_zone
      FROM app.household_members m JOIN app.users u ON u.id = m.user_id
      WHERE m.household_id = p_household AND m.role IN ('admin', 'co_admin')
        AND u.status <> 'deleted'
        AND EXISTS (SELECT 1 FROM app.household_members c
                    WHERE c.household_id = p_household AND c.role IN ('child', 'child_profile'))
      ORDER BY (m.role = 'admin') DESC, m.joined_at;
  END
  $$;
--> statement-breakpoint

-- Toolhost: a refresh finished. Clears a request made before it started; drops items long past.
CREATE FUNCTION app_private.school_refreshed(p_household uuid) RETURNS void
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
    DELETE FROM app.school_mail_seen s
    WHERE s.household_id = p_household AND s.created_at < now() - interval '90 days';
  END
  $$;
--> statement-breakpoint

-- The current parent's school mail run: which of these candidate emails to read now. New ones,
-- and ones an earlier run ended without reading or left for 30 minutes (three tries at most), up
-- to p_max, each with a short ref ("m1") the model uses. Everything else was read already.
CREATE FUNCTION app_private.school_mail_note(p_turn uuid, p_mails jsonb, p_max integer)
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
  BEGIN
    IF jsonb_typeof(p_mails) IS DISTINCT FROM 'array' OR jsonb_array_length(p_mails) > 200 THEN
      RAISE EXCEPTION 'school: bad_mails';
    END IF;
    FOR v_mail IN SELECT value FROM jsonb_array_elements(p_mails) LOOP
      EXIT WHEN v_n >= p_max;
      CONTINUE WHEN (v_mail ->> 'toolkit') NOT IN ('gmail', 'outlook')
        OR length(v_mail ->> 'message_id') NOT BETWEEN 1 AND 512
        OR length(v_mail ->> 'account') NOT BETWEEN 1 AND 320;
      SELECT * INTO v_row FROM app.school_mail_seen s
      WHERE s.user_id = v_me.user_id AND s.toolkit = v_mail ->> 'toolkit'
        AND s.account = v_mail ->> 'account' AND s.message_id = v_mail ->> 'message_id'
      FOR UPDATE;
      v_ref := 'm' || (v_n + 1);
      IF NOT FOUND THEN
        INSERT INTO app.school_mail_seen (id, household_id, user_id, toolkit, account, message_id,
                                          turn_id, ref, label, link, received_at)
        VALUES (uuidv7(), v_me.household_id, v_me.user_id, v_mail ->> 'toolkit',
                v_mail ->> 'account', v_mail ->> 'message_id', p_turn, v_ref,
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

-- The current parent's email behind a ref in a run (what school_mail_items files items from).
CREATE FUNCTION app_private.school_mail_source(p_turn uuid, p_ref text)
  RETURNS TABLE (id uuid, label text, link text)
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  #variable_conflict use_column
  DECLARE v_me app.household_members%ROWTYPE := app_private.school_parent();
  BEGIN
    RETURN QUERY
      SELECT s.id, s.label, s.link FROM app.school_mail_seen s
      WHERE s.user_id = v_me.user_id AND s.turn_id = p_turn AND s.ref = p_ref
        AND s.status = 'pending';
  END
  $$;
--> statement-breakpoint

-- The current parent's run is over: its emails are read (p_ok), or will be tried again unless
-- they have had three tries.
CREATE FUNCTION app_private.school_mail_finish(p_turn uuid, p_ok boolean) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  DECLARE v_me app.household_members%ROWTYPE := app_private.school_parent();
  BEGIN
    UPDATE app.school_mail_seen s
    SET status = CASE WHEN p_ok OR s.attempts >= 3 THEN 'done' ELSE 'pending' END,
        taken_at = NULL
    WHERE s.user_id = v_me.user_id AND s.turn_id = p_turn AND s.status = 'pending';
  END
  $$;
--> statement-breakpoint

REVOKE ALL ON FUNCTION
  app_private.school_child(uuid),
  app_private.school_parent(),
  app_private.school_bump(uuid),
  app_private.school_upsert(uuid, uuid, app.school_source_kind, uuid, text, text, uuid, jsonb),
  app_private.school_children(),
  app_private.school_items(uuid),
  app_private.school_state(),
  app_private.school_feeds_state(uuid),
  app_private.school_request_refresh(),
  app_private.school_feed_add(uuid, uuid, text, text, text),
  app_private.school_feed_remove(uuid),
  app_private.school_file_items(uuid, app.school_source_kind, uuid, text, text, jsonb),
  app_private.school_due_refreshes(integer),
  app_private.school_refresh_feeds(uuid),
  app_private.school_store_feed(uuid, boolean, text, jsonb),
  app_private.school_mail_parents(uuid),
  app_private.school_refreshed(uuid),
  app_private.school_mail_note(uuid, jsonb, integer),
  app_private.school_mail_source(uuid, text),
  app_private.school_mail_finish(uuid, boolean)
  FROM PUBLIC;
--> statement-breakpoint
-- Internal helpers (school_child, school_parent, school_bump, school_upsert) stay callable only
-- from the functions above.
GRANT EXECUTE ON FUNCTION
  app_private.school_children(),
  app_private.school_items(uuid),
  app_private.school_state(),
  app_private.school_feeds_state(uuid),
  app_private.school_request_refresh(),
  app_private.school_feed_add(uuid, uuid, text, text, text),
  app_private.school_feed_remove(uuid),
  app_private.school_file_items(uuid, app.school_source_kind, uuid, text, text, jsonb),
  app_private.school_due_refreshes(integer),
  app_private.school_refresh_feeds(uuid),
  app_private.school_store_feed(uuid, boolean, text, jsonb),
  app_private.school_mail_parents(uuid),
  app_private.school_refreshed(uuid),
  app_private.school_mail_note(uuid, jsonb, integer),
  app_private.school_mail_source(uuid, text),
  app_private.school_mail_finish(uuid, boolean)
  TO rift_app;
