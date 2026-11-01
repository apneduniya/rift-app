-- Mail alerts and family tasks (ADR-0034). The four tables are system-only: RLS forced, no
-- policies, no grants. The worker reaches them through the system functions (`mail_watch_*`,
-- `mail_alerts_outbox`, `mail_alerts_notified`), members through the current-user ones.

ALTER TABLE app.mail_watch FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE app.mail_alert_seen FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE app.family_duties FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE app.family_tasks FORCE ROW LEVEL SECURITY;
--> statement-breakpoint

-- Worker: people due a mail check, claimed for 10 minutes. Anyone in an open family with a working
-- Gmail or Outlook connection is watched from the first time they are seen here (`started_at`:
-- older mail is never alerted), unless they turned alerts off. `box_awake`: the family's box is
-- running, so a model run now costs no start.
CREATE FUNCTION app_private.mail_watch_due(p_limit integer, p_every interval)
  RETURNS TABLE (user_id uuid, household_id uuid, time_zone text, quiet_start text,
                 quiet_end text, box_awake boolean, started_at timestamptz)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  #variable_conflict use_column
  BEGIN
    INSERT INTO app.mail_watch (user_id, household_id)
    SELECT m.user_id, m.household_id FROM app.household_members m
    JOIN app.users u ON u.id = m.user_id
    WHERE u.status <> 'deleted'
      AND EXISTS (SELECT 1 FROM app.connected_accounts c
                  WHERE c.user_id = m.user_id AND c.toolkit IN ('gmail', 'outlook')
                    AND c.status = 'ok')
    ON CONFLICT DO NOTHING;
    RETURN QUERY
      WITH due AS (
        SELECT w.user_id FROM app.mail_watch w
        JOIN app.household_members m ON m.user_id = w.user_id AND m.household_id = w.household_id
        JOIN app.users u ON u.id = w.user_id
        WHERE w.enabled AND u.status <> 'deleted'
          AND app_private.household_open(w.household_id)
          AND (w.checked_at IS NULL OR w.checked_at < now() - p_every)
          AND (w.claimed_at IS NULL OR w.claimed_at < now() - interval '10 minutes')
          AND EXISTS (SELECT 1 FROM app.connected_accounts c
                      WHERE c.user_id = w.user_id AND c.toolkit IN ('gmail', 'outlook')
                        AND c.status = 'ok')
        ORDER BY w.checked_at NULLS FIRST
        LIMIT p_limit
        FOR UPDATE OF w SKIP LOCKED
      ), claimed AS (
        UPDATE app.mail_watch w SET claimed_at = now()
        FROM due WHERE w.user_id = due.user_id
        RETURNING w.user_id, w.household_id, w.started_at
      )
      SELECT c.user_id, c.household_id, u.time_zone, m.quiet_start, m.quiet_end,
             EXISTS (SELECT 1 FROM app.boxes b
                     WHERE b.household_id = c.household_id AND b.status = 'running'),
             c.started_at
      FROM claimed c
      JOIN app.users u ON u.id = c.user_id
      JOIN app.household_members m ON m.user_id = c.user_id AND m.household_id = c.household_id;
  END
  $$;
--> statement-breakpoint

-- Worker: a person's check is over (whatever happened); the next one is due after the interval.
CREATE FUNCTION app_private.mail_watch_checked(p_user uuid) RETURNS void
  LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = pg_catalog
  AS $$ UPDATE app.mail_watch SET checked_at = now(), claimed_at = NULL WHERE user_id = p_user $$;
--> statement-breakpoint

-- Current user: whether their mail alerts are on (on until they turn them off).
CREATE FUNCTION app_private.mail_alerts_on() RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
    SELECT coalesce((SELECT w.enabled FROM app.mail_watch w
                     WHERE w.user_id = app_private.current_user_id()), true)
  $$;
--> statement-breakpoint

-- Current user: turn their mail alerts on or off. Turning on again starts from now: mail that
-- came while they were off is never alerted. Returns false when they aren't in a family.
CREATE FUNCTION app_private.mail_alerts_set(p_on boolean) RETURNS boolean
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  DECLARE
    v_user uuid := app_private.current_user_id();
    v_household uuid;
  BEGIN
    SELECT m.household_id INTO v_household FROM app.household_members m WHERE m.user_id = v_user;
    IF v_user IS NULL OR v_household IS NULL THEN
      RETURN false;
    END IF;
    INSERT INTO app.mail_watch AS w (user_id, household_id, enabled)
    VALUES (v_user, v_household, p_on)
    ON CONFLICT (user_id) DO UPDATE
      SET enabled = p_on, household_id = v_household,
          started_at = CASE WHEN p_on AND NOT w.enabled THEN now() ELSE w.started_at END;
    RETURN true;
  END
  $$;
--> statement-breakpoint

-- The current user's mail alert run: which of these candidate emails it reads now (p_take), or
-- would read (not p_take: nothing is written, refs are null). New ones, and ones an earlier run
-- ended without reading or left for 30 minutes (three tries at most), up to p_max, each with a
-- short ref ("m1") the model uses. A mail's connection must be the caller's own; one that isn't
-- (or is gone) is skipped. A row stored under another label for the same connection (a stand-in
-- address) is relabelled, not read again.
CREATE FUNCTION app_private.mail_alert_note(p_turn uuid, p_mails jsonb, p_max integer,
                                            p_take boolean)
  RETURNS TABLE (ref text, toolkit text, account text, message_id text)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  #variable_conflict use_column
  DECLARE
    v_user uuid := app_private.current_user_id();
    v_household uuid;
    v_mail jsonb;
    v_n integer := 0;
    v_row app.mail_alert_seen%ROWTYPE;
    v_ref text;
    v_conn uuid;
    v_found boolean;
  BEGIN
    SELECT m.household_id INTO v_household FROM app.household_members m WHERE m.user_id = v_user;
    IF v_user IS NULL OR v_household IS NULL THEN
      RAISE EXCEPTION 'mail_alerts: not_member';
    END IF;
    IF jsonb_typeof(p_mails) IS DISTINCT FROM 'array' OR jsonb_array_length(p_mails) > 200 THEN
      RAISE EXCEPTION 'mail_alerts: bad_mails';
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
        WHERE c.id = v_conn AND c.user_id = v_user AND c.toolkit = v_mail ->> 'toolkit'
        FOR KEY SHARE;
        CONTINUE WHEN NOT FOUND;
      END IF;
      SELECT * INTO v_row FROM app.mail_alert_seen s
      WHERE s.user_id = v_user AND s.toolkit = v_mail ->> 'toolkit'
        AND s.message_id = v_mail ->> 'message_id'
        AND (s.account = v_mail ->> 'account' OR s.connected_account_id = v_conn)
      ORDER BY (s.account = v_mail ->> 'account') DESC
      LIMIT 1
      FOR UPDATE;
      v_found := FOUND;
      IF v_found AND NOT (v_row.status = 'pending' AND v_row.attempts < 3
                          AND v_row.turn_id IS DISTINCT FROM p_turn
                          AND (v_row.taken_at IS NULL
                               OR v_row.taken_at < now() - interval '30 minutes')) THEN
        IF p_take AND (v_row.account <> v_mail ->> 'account'
                       OR v_row.connected_account_id IS DISTINCT FROM
                          coalesce(v_conn, v_row.connected_account_id)) THEN
          UPDATE app.mail_alert_seen
          SET account = v_mail ->> 'account',
              connected_account_id = coalesce(v_conn, connected_account_id)
          WHERE id = v_row.id;
        END IF;
        CONTINUE;
      END IF;
      v_ref := 'm' || (v_n + 1);
      IF p_take AND NOT v_found THEN
        INSERT INTO app.mail_alert_seen (id, household_id, user_id, toolkit, account,
                                         connected_account_id, message_id, shared, turn_id, ref,
                                         link, received_at)
        VALUES (uuidv7(), v_household, v_user, v_mail ->> 'toolkit', v_mail ->> 'account',
                v_conn, v_mail ->> 'message_id', coalesce((v_mail ->> 'shared')::boolean, false),
                p_turn, v_ref, left(v_mail ->> 'link', 2048),
                (v_mail ->> 'received_at')::timestamptz);
      ELSIF p_take THEN
        UPDATE app.mail_alert_seen
        SET turn_id = p_turn, ref = v_ref, attempts = attempts + 1, taken_at = now(),
            account = v_mail ->> 'account',
            connected_account_id = coalesce(v_conn, connected_account_id)
        WHERE id = v_row.id;
      END IF;
      v_n := v_n + 1;
      ref := CASE WHEN p_take THEN v_ref END;
      toolkit := v_mail ->> 'toolkit';
      account := v_mail ->> 'account';
      message_id := v_mail ->> 'message_id';
      RETURN NEXT;
    END LOOP;
  END
  $$;
--> statement-breakpoint

-- The current user's run files an alert for the email behind `p_ref` (the model's typed slots,
-- already validated by the tool; the checks here are the backstop). One task per email, at most
-- 20 from a person's mail in 24 hours. Where it goes is decided here, never by the model:
--   * a mailbox shared with the family as items, an area other than work or other: a family task,
--     for whoever handles the area (`family_duties`, still an adult in this family), else the owner;
--   * anything else (a busy-or-free mailbox such as work, or work/other): the owner's own private
--     task.
-- Returns `filed` with the task, or `no_mail`, `exists`, `limit`.
CREATE FUNCTION app_private.mail_alert_file(
  p_turn uuid, p_ref text, p_area text, p_title text, p_due date, p_amount numeric,
  p_currency text
) RETURNS TABLE (outcome text, task_id uuid, assignee uuid, is_private boolean)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  #variable_conflict use_column
  DECLARE
    v_user uuid := app_private.current_user_id();
    v_seen app.mail_alert_seen%ROWTYPE;
    v_private boolean;
    v_assignee uuid;
    v_id uuid := uuidv7();
  BEGIN
    SELECT * INTO v_seen FROM app.mail_alert_seen s
    WHERE s.user_id = v_user AND s.turn_id = p_turn AND s.ref = p_ref AND s.status = 'pending'
      AND EXISTS (SELECT 1 FROM app.household_members m
                  WHERE m.user_id = v_user AND m.household_id = s.household_id)
    FOR UPDATE;
    IF v_user IS NULL OR NOT FOUND THEN
      RETURN QUERY SELECT 'no_mail'::text, NULL::uuid, NULL::uuid, NULL::boolean;
      RETURN;
    END IF;
    IF EXISTS (SELECT 1 FROM app.family_tasks t WHERE t.mail_seen_id = v_seen.id) THEN
      RETURN QUERY SELECT 'exists'::text, NULL::uuid, NULL::uuid, NULL::boolean;
      RETURN;
    END IF;
    IF (SELECT count(*) FROM app.family_tasks t
        WHERE t.user_id = v_user AND t.source = 'mail'
          AND t.created_at > now() - interval '24 hours') >= 20 THEN
      RETURN QUERY SELECT 'limit'::text, NULL::uuid, NULL::uuid, NULL::boolean;
      RETURN;
    END IF;
    v_private := NOT v_seen.shared OR p_area IN ('work', 'other');
    IF v_private THEN
      v_assignee := v_user;
    ELSE
      SELECT d.user_id INTO v_assignee FROM app.family_duties d
      JOIN app.household_members m ON m.user_id = d.user_id AND m.household_id = d.household_id
      WHERE d.household_id = v_seen.household_id AND d.area = p_area
        AND m.role IN ('admin', 'co_admin');
      v_assignee := coalesce(v_assignee, v_user);
    END IF;
    INSERT INTO app.family_tasks (id, household_id, user_id, assignee_user_id, private, title,
                                  area, due_on, amount, currency, source, mail_seen_id, turn_id)
    VALUES (v_id, v_seen.household_id, v_user, v_assignee, v_private, left(btrim(p_title), 120),
            p_area, p_due, p_amount, CASE WHEN p_amount IS NOT NULL THEN upper(p_currency) END,
            'mail', v_seen.id, p_turn);
    RETURN QUERY SELECT 'filed'::text, v_id, v_assignee, v_private;
  END
  $$;
--> statement-breakpoint

-- The current user's run is over: its emails are read (p_ok), or will be tried again unless they
-- have had three tries.
CREATE FUNCTION app_private.mail_alert_finish(p_turn uuid, p_ok boolean) RETURNS void
  LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
    UPDATE app.mail_alert_seen s
    SET status = CASE WHEN p_ok OR s.attempts >= 3 THEN 'done' ELSE 'pending' END,
        taken_at = NULL
    WHERE s.user_id = app_private.current_user_id() AND s.turn_id = p_turn
      AND s.status = 'pending';
  $$;
--> statement-breakpoint

-- Worker: the tasks a run filed whose message isn't queued yet, each with who gets it: the
-- assignee if they have a chat with Otie (reply-first), else the mail's owner; and that person's
-- quiet hours and time zone. Names are the family's names for them; the assignee is named too, so
-- the owner can be told whose it is when it falls back to them.
CREATE FUNCTION app_private.mail_alerts_outbox(p_turn uuid)
  RETURNS TABLE (task_id uuid, owner_id uuid, owner_name text, recipient_id uuid,
                 recipient_name text, assignee_id uuid, assignee_name text, time_zone text,
                 quiet_start text, quiet_end text,
                 is_private boolean, area text, title text, due_on date, amount numeric,
                 currency text, link text)
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  #variable_conflict use_column
  BEGIN
    RETURN QUERY
      WITH t AS (
        SELECT t.*, s.link AS mail_link,
               CASE WHEN t.assignee_user_id IS NOT NULL
                         AND EXISTS (SELECT 1 FROM app.conversations c
                                     WHERE c.user_id = t.assignee_user_id)
                         AND EXISTS (SELECT 1 FROM app.household_members m
                                     WHERE m.user_id = t.assignee_user_id
                                       AND m.household_id = t.household_id)
                    THEN t.assignee_user_id ELSE t.user_id END AS to_user
        FROM app.family_tasks t
        JOIN app.mail_alert_seen s ON s.id = t.mail_seen_id
        WHERE t.turn_id = p_turn AND t.notified_at IS NULL AND t.done_at IS NULL
      )
      SELECT t.id, t.user_id,
             (SELECT app_private.member_name(m.id) FROM app.household_members m
              WHERE m.user_id = t.user_id AND m.household_id = t.household_id),
             t.to_user,
             (SELECT app_private.member_name(m.id) FROM app.household_members m
              WHERE m.user_id = t.to_user AND m.household_id = t.household_id),
             t.assignee_user_id,
             (SELECT app_private.member_name(m.id) FROM app.household_members m
              WHERE m.user_id = t.assignee_user_id AND m.household_id = t.household_id),
             u.time_zone, rm.quiet_start, rm.quiet_end, t.private, t.area, t.title, t.due_on,
             t.amount, t.currency, t.mail_link
      FROM t
      JOIN app.users u ON u.id = t.to_user
      LEFT JOIN app.household_members rm
        ON rm.user_id = t.to_user AND rm.household_id = t.household_id
      ORDER BY t.created_at;
  END
  $$;
--> statement-breakpoint

-- Worker: these tasks' messages are queued.
CREATE FUNCTION app_private.mail_alerts_notified(p_ids uuid[]) RETURNS void
  LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = pg_catalog
  AS $$ UPDATE app.family_tasks SET notified_at = now() WHERE id = ANY (p_ids) $$;
--> statement-breakpoint

-- Current user: a parent sets who handles an area (p_user null clears it). The person must be an
-- adult (admin, co-admin) in the same family. Returns `ok`, `not_allowed` or `not_adult`.
CREATE FUNCTION app_private.family_duty_set(p_area text, p_user uuid) RETURNS text
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  DECLARE
    v_user uuid := app_private.current_user_id();
    v_household uuid;
  BEGIN
    SELECT m.household_id INTO v_household FROM app.household_members m
    WHERE m.user_id = v_user AND m.role IN ('admin', 'co_admin');
    IF v_user IS NULL OR v_household IS NULL OR p_area NOT IN ('bills', 'school', 'health',
                                                              'travel', 'home') THEN
      RETURN 'not_allowed';
    END IF;
    IF p_user IS NULL THEN
      DELETE FROM app.family_duties d WHERE d.household_id = v_household AND d.area = p_area;
      RETURN 'ok';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM app.household_members m
                   WHERE m.user_id = p_user AND m.household_id = v_household
                     AND m.role IN ('admin', 'co_admin')) THEN
      RETURN 'not_adult';
    END IF;
    INSERT INTO app.family_duties (household_id, area, user_id, set_by)
    VALUES (v_household, p_area, p_user, v_user)
    ON CONFLICT (household_id, area) DO UPDATE
      SET user_id = p_user, set_by = v_user, updated_at = now();
    RETURN 'ok';
  END
  $$;
--> statement-breakpoint

-- Current user: who handles what in their family (any member may see it).
CREATE FUNCTION app_private.family_duties_list()
  RETURNS TABLE (area text, user_id uuid, name text)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
    SELECT d.area, d.user_id, app_private.member_name(dm.id)
    FROM app.household_members me
    JOIN app.family_duties d ON d.household_id = me.household_id
    JOIN app.household_members dm ON dm.user_id = d.user_id AND dm.household_id = d.household_id
    WHERE me.user_id = app_private.current_user_id()
    ORDER BY d.area
  $$;
--> statement-breakpoint

-- Whether the current user may see a task: their family's, and private ones only their own;
-- the others the family's parents, the assignee and whoever added it.
CREATE FUNCTION app_private.family_task_visible(p_task app.family_tasks) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
    SELECT EXISTS (
      SELECT 1 FROM app.household_members me
      WHERE me.user_id = app_private.current_user_id() AND me.household_id = p_task.household_id
        AND (p_task.user_id = me.user_id
             OR (NOT p_task.private
                 AND (p_task.assignee_user_id = me.user_id
                      OR me.role IN ('admin', 'co_admin')))))
  $$;
--> statement-breakpoint

-- Current user: add a task from chat. The assignee (optional) must be in the same family; a
-- private task is the user's own. Returns the id, or null when they aren't in a family or the
-- assignee isn't in it.
CREATE FUNCTION app_private.family_task_add(p_title text, p_due date, p_assignee uuid,
                                            p_private boolean, p_area text)
  RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  DECLARE
    v_user uuid := app_private.current_user_id();
    v_household uuid;
    v_id uuid := uuidv7();
  BEGIN
    SELECT m.household_id INTO v_household FROM app.household_members m WHERE m.user_id = v_user;
    IF v_user IS NULL OR v_household IS NULL THEN
      RETURN NULL;
    END IF;
    IF p_assignee IS NOT NULL AND NOT EXISTS (
         SELECT 1 FROM app.household_members m
         WHERE m.user_id = p_assignee AND m.household_id = v_household) THEN
      RETURN NULL;
    END IF;
    INSERT INTO app.family_tasks (id, household_id, user_id, assignee_user_id, private, title,
                                  area, due_on, source)
    VALUES (v_id, v_household, v_user,
            CASE WHEN p_private THEN v_user ELSE p_assignee END, coalesce(p_private, false),
            left(btrim(p_title), 120), p_area, p_due, 'chat');
    RETURN v_id;
  END
  $$;
--> statement-breakpoint

-- Current user: the tasks they may see, open ones (and, with p_done, ones done in the last 7
-- days), soonest due first.
CREATE FUNCTION app_private.family_tasks_list(p_done boolean)
  RETURNS TABLE (id uuid, title text, area text, due_on date, amount numeric, currency text,
                 is_private boolean, source text, assignee_id uuid, assignee_name text,
                 added_by_name text, done_at timestamptz)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
    SELECT t.id, t.title, t.area, t.due_on, t.amount, t.currency, t.private, t.source,
           t.assignee_user_id,
           (SELECT app_private.member_name(m.id) FROM app.household_members m
            WHERE m.user_id = t.assignee_user_id AND m.household_id = t.household_id),
           (SELECT app_private.member_name(m.id) FROM app.household_members m
            WHERE m.user_id = t.user_id AND m.household_id = t.household_id),
           t.done_at
    FROM app.family_tasks t
    WHERE app_private.family_task_visible(t)
      AND (t.done_at IS NULL OR (p_done AND t.done_at > now() - interval '7 days'))
    ORDER BY t.done_at NULLS FIRST, t.due_on NULLS LAST, t.created_at
    LIMIT 100
  $$;
--> statement-breakpoint

-- Current user: tick a task they may see as done (or open it again). Returns false if they can't
-- see it.
CREATE FUNCTION app_private.family_task_done(p_id uuid, p_done boolean) RETURNS boolean
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  DECLARE
    v_user uuid := app_private.current_user_id();
    v_task app.family_tasks%ROWTYPE;
  BEGIN
    SELECT * INTO v_task FROM app.family_tasks t WHERE t.id = p_id FOR UPDATE;
    IF NOT FOUND OR NOT app_private.family_task_visible(v_task) THEN
      RETURN false;
    END IF;
    UPDATE app.family_tasks
    SET done_at = CASE WHEN p_done THEN now() END,
        done_by = CASE WHEN p_done THEN v_user END, updated_at = now()
    WHERE id = p_id;
    RETURN true;
  END
  $$;
--> statement-breakpoint

-- Flow E7: the current user removed a mailbox. Deletes the mail rows read from it (from these
-- connections or, without one, that address), and with them the tasks filed from them. Call
-- before deleting the connection rows. Returns how many tasks went.
CREATE FUNCTION app_private.mail_alert_forget_account(
  p_account text, p_connections uuid[] DEFAULT '{}'
) RETURNS integer
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  DECLARE
    v_user uuid := app_private.current_user_id();
    v_seen uuid[];
    v_tasks integer;
  BEGIN
    IF v_user IS NULL OR nullif(btrim(p_account), '') IS NULL THEN
      RETURN 0;
    END IF;
    SELECT array_agg(s.id) INTO v_seen FROM app.mail_alert_seen s
    WHERE s.user_id = v_user
      AND (s.connected_account_id = ANY (coalesce(p_connections, '{}'))
           OR (s.connected_account_id IS NULL AND lower(s.account) = lower(btrim(p_account))));
    IF v_seen IS NULL THEN
      RETURN 0;
    END IF;
    SELECT count(*)::integer INTO v_tasks FROM app.family_tasks t
    WHERE t.mail_seen_id = ANY (v_seen);
    DELETE FROM app.mail_alert_seen s WHERE s.id = ANY (v_seen);
    INSERT INTO app.audit_events (id, user_id, actor, type, data)
    VALUES (uuidv7(), v_user, 'user', 'account.data_deleted',
            jsonb_build_object('mail_tasks', v_tasks));
    RETURN v_tasks;
  END
  $$;
--> statement-breakpoint

-- How many tasks were filed from one of the current user's mailboxes (the confirm screen).
CREATE FUNCTION app_private.mail_alert_account_item_count(
  p_account text, p_connections uuid[] DEFAULT '{}'
) RETURNS integer
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
    SELECT count(*)::integer FROM app.family_tasks t
    JOIN app.mail_alert_seen s ON s.id = t.mail_seen_id
    WHERE s.user_id = app_private.current_user_id()
      AND (s.connected_account_id = ANY (coalesce(p_connections, '{}'))
           OR (s.connected_account_id IS NULL AND lower(s.account) = lower(btrim(p_account))));
  $$;
--> statement-breakpoint

-- Leaving or removal (any path that deletes the membership): their mail stops being watched here,
-- the mail read from it and the tasks filed from it go, as do their private tasks; tasks assigned
-- to them stay the family's, unassigned, and areas they handled are handled by nobody.
CREATE FUNCTION app_private.mail_alerts_member_gone() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  BEGIN
    IF OLD.user_id IS NULL THEN
      RETURN OLD;
    END IF;
    DELETE FROM app.mail_watch WHERE user_id = OLD.user_id AND household_id = OLD.household_id;
    DELETE FROM app.mail_alert_seen
    WHERE user_id = OLD.user_id AND household_id = OLD.household_id;
    DELETE FROM app.family_tasks
    WHERE household_id = OLD.household_id AND user_id = OLD.user_id AND private;
    UPDATE app.family_tasks SET assignee_user_id = NULL, updated_at = now()
    WHERE household_id = OLD.household_id AND assignee_user_id = OLD.user_id;
    DELETE FROM app.family_duties
    WHERE household_id = OLD.household_id AND user_id = OLD.user_id;
    RETURN OLD;
  END
  $$;
--> statement-breakpoint
CREATE TRIGGER household_members_mail_alerts_gone
  AFTER DELETE ON app.household_members
  FOR EACH ROW EXECUTE FUNCTION app_private.mail_alerts_member_gone();
--> statement-breakpoint

REVOKE ALL ON FUNCTION
  app_private.mail_watch_due(integer, interval),
  app_private.mail_watch_checked(uuid),
  app_private.mail_alerts_on(),
  app_private.mail_alerts_set(boolean),
  app_private.mail_alert_note(uuid, jsonb, integer, boolean),
  app_private.mail_alert_file(uuid, text, text, text, date, numeric, text),
  app_private.mail_alert_finish(uuid, boolean),
  app_private.mail_alerts_outbox(uuid),
  app_private.mail_alerts_notified(uuid[]),
  app_private.family_duty_set(text, uuid),
  app_private.family_duties_list(),
  app_private.family_task_visible(app.family_tasks),
  app_private.family_task_add(text, date, uuid, boolean, text),
  app_private.family_tasks_list(boolean),
  app_private.family_task_done(uuid, boolean),
  app_private.mail_alert_forget_account(text, uuid[]),
  app_private.mail_alert_account_item_count(text, uuid[]),
  app_private.mail_alerts_member_gone()
  FROM PUBLIC;
--> statement-breakpoint
-- `family_task_visible` and the trigger function stay internal.
GRANT EXECUTE ON FUNCTION
  app_private.mail_watch_due(integer, interval),
  app_private.mail_watch_checked(uuid),
  app_private.mail_alerts_on(),
  app_private.mail_alerts_set(boolean),
  app_private.mail_alert_note(uuid, jsonb, integer, boolean),
  app_private.mail_alert_file(uuid, text, text, text, date, numeric, text),
  app_private.mail_alert_finish(uuid, boolean),
  app_private.mail_alerts_outbox(uuid),
  app_private.mail_alerts_notified(uuid[]),
  app_private.family_duty_set(text, uuid),
  app_private.family_duties_list(),
  app_private.family_task_add(text, date, uuid, boolean, text),
  app_private.family_tasks_list(boolean),
  app_private.family_task_done(uuid, boolean),
  app_private.mail_alert_forget_account(text, uuid[]),
  app_private.mail_alert_account_item_count(text, uuid[])
  TO rift_app;
