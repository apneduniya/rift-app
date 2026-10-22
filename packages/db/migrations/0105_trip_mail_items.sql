-- Trip items from a person's mail (ADR-0029; Adarsh, 2026-10-22).
--
-- 1. They go when that person removes a mailbox, and when they leave or are removed from the
--    family, as Family Week's and School's do. A trip item doesn't record which mailbox it came
--    from (it was filed in a turn that read mail through `mail_recent`, which may span several),
--    so removing any one of a person's mailboxes deletes every trip item filed from their mail.
--    That errs on the side of deleting. `trip_forget_mail` deletes them, `trip_mail_item_count`
--    counts them for the Connections confirm screen. Both act on the current user only.
-- 2. The label of an item from mail reads "Added by Otie from Maya's mail or chat": code files an
--    item as mail whenever the turn had read outside content, so it may be something typed in
--    chat just after. Existing labels are rewritten here.
-- 3. `end_household_membership` is 0103's with only the trip deletion added.

UPDATE app.trip_items
SET source_label = regexp_replace(source_label, '^From (.+)''s booking mail$',
                                  'Added by Otie from \1''s mail or chat')
WHERE source = 'mail' AND source_label ~ '^From .+''s booking mail$';
--> statement-breakpoint

-- Current user: how many trip items in their family were filed from their mail.
CREATE FUNCTION app_private.trip_mail_item_count() RETURNS integer
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  DECLARE
    v_me uuid := app_private.current_user_id();
  BEGIN
    RETURN (SELECT count(*)::integer FROM app.trip_items i
            JOIN app.trips t ON t.id = i.trip_id
            JOIN app.household_members m ON m.household_id = t.household_id AND m.user_id = v_me
            WHERE i.source_user_id = v_me AND i.source = 'mail');
  END
  $$;
--> statement-breakpoint

-- Current user, removing a mailbox: the trip items filed from their mail go now (not marked
-- removed: a later read of the same booking files it again). Returns how many went.
CREATE FUNCTION app_private.trip_forget_mail() RETURNS integer
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  DECLARE
    v_me uuid := app_private.current_user_id();
    v_household uuid;
    v_n integer;
  BEGIN
    SELECT m.household_id INTO v_household FROM app.household_members m WHERE m.user_id = v_me;
    IF v_me IS NULL OR v_household IS NULL THEN
      RETURN 0;
    END IF;
    DELETE FROM app.trip_items i
    USING app.trips t
    WHERE t.id = i.trip_id AND t.household_id = v_household
      AND i.source_user_id = v_me AND i.source = 'mail';
    GET DIAGNOSTICS v_n = ROW_COUNT;
    IF v_n > 0 THEN
      PERFORM app_private.trip_bump(v_household, NULL);
    END IF;
    RETURN v_n;
  END
  $$;
--> statement-breakpoint

-- Leaving or removal (copied from 0103): trip items from their mail go too.
CREATE OR REPLACE FUNCTION app_private.end_household_membership(p_member uuid, p_by uuid, p_how text)
  RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  DECLARE
    v_m app.household_members%ROWTYPE;
    v_box uuid;
    v_family text;
    v_name text;
    v_relying uuid;
  BEGIN
    IF p_how NOT IN ('left', 'removed', 'closed') THEN
      RAISE EXCEPTION 'end_household_membership: bad reason';
    END IF;
    SELECT * INTO v_m FROM app.household_members WHERE id = p_member FOR UPDATE;
    IF NOT FOUND THEN
      RETURN NULL;
    END IF;
    UPDATE app.week_items
    SET owner_member_id = NULL, previous_owner_member_id = NULL, owner_changed_at = now(),
        changed_at = now()
    WHERE household_id = v_m.household_id AND owner_member_id = v_m.id;
    UPDATE app.week_items SET previous_owner_member_id = NULL
    WHERE household_id = v_m.household_id AND previous_owner_member_id = v_m.id;
    IF v_m.user_id IS NOT NULL THEN
      -- Members who relied on their shared plan are told in their own chat, whoever did this
      -- (a parent removing the person whose plan they used loses it too).
      FOR v_relying IN SELECT app_private.plan_relying_users(v_m.id) LOOP
        IF v_family IS NULL THEN
          SELECT coalesce(nullif(btrim(h.name), ''), 'your family') INTO v_family
          FROM app.households h WHERE h.id = v_m.household_id;
          v_name := app_private.member_name(v_m.id);
        END IF;
        PERFORM app_private.family_tell(v_relying,
          'family-plan-unshared:' || v_m.id::text || ':' || v_relying::text,
          v_name || ' is no longer in ' || v_family || ', so their AI plan isn''t shared with '
          || 'you any more. Connect a plan of your own in Otie''s settings to keep using Otie.');
      END LOOP;
      UPDATE app.ai_plans
      SET shared_with_household = false, household_id = NULL,
          status = CASE WHEN status IN ('connected', 'connecting')
                        THEN 'signed_out'::app.ai_plan_status ELSE status END
      WHERE owner_user_id = v_m.user_id AND status <> 'removed';
      DELETE FROM app.week_items
      WHERE household_id = v_m.household_id AND source_user_id = v_m.user_id;
      DELETE FROM app.week_sources
      WHERE household_id = v_m.household_id AND user_id = v_m.user_id;
      DELETE FROM app.week_suppressed
      WHERE household_id = v_m.household_id AND source_user_id = v_m.user_id;
      DELETE FROM app.week_views WHERE user_id = v_m.user_id;
      -- School items read from their mailbox leave the School page too (ADR-0024); items
      -- they filed from chat, and calendar links, stay the family's.
      DELETE FROM app.school_items
      WHERE household_id = v_m.household_id AND source_user_id = v_m.user_id
        AND source_kind = 'mail';
      IF FOUND THEN
        PERFORM app_private.school_bump(v_m.household_id);
      END IF;
      DELETE FROM app.school_mail_seen
      WHERE household_id = v_m.household_id AND user_id = v_m.user_id;
      -- Trip items filed from their mail (or a chat turn that read outside content: the "mail or
      -- chat" label) leave the family's trips too (ADR-0029, Adarsh 2026-10-22). Items they told
      -- Otie in a plain chat turn stay the family's, as for School.
      DELETE FROM app.trip_items i
      USING app.trips t
      WHERE t.id = i.trip_id AND t.household_id = v_m.household_id
        AND i.source_user_id = v_m.user_id AND i.source = 'mail';
      IF FOUND THEN
        PERFORM app_private.trip_bump(v_m.household_id, NULL);
      END IF;
      UPDATE app.web_sessions SET revoked_at = now()
      WHERE user_id = v_m.user_id AND revoked_at IS NULL;
      -- Every WhatsApp a parent linked (ADR-0030), child phones included, ends with the
      -- membership, exactly as an unlink (keys wiped, chats disconnected, messages and cursors
      -- kept). The gateway logs each device out when its session drops off `gw_own_wa_sessions`.
      IF v_m.role IN ('admin', 'co_admin') THEN
        PERFORM app_private.own_wa_end(v_m.user_id,
          CASE p_how WHEN 'removed' THEN 'removed' ELSE 'left_household' END);
      END IF;
      -- Their daily summary is the family's: it pauses until they're in a family again (the
      -- summary sync turns it back on there from their new membership's setting).
      UPDATE app.routines SET status = 'paused', next_run_at = NULL
      WHERE user_id = v_m.user_id AND template_slug = 'daily-summary' AND status = 'active';
      SELECT b.id INTO v_box FROM app.boxes b
      WHERE b.household_id = v_m.household_id AND b.status <> 'destroyed';
      IF v_box IS NOT NULL THEN
        INSERT INTO app.box_account_removals (id, box_id, user_id)
        VALUES (uuidv7(), v_box, v_m.user_id)
        ON CONFLICT (box_id, user_id) WHERE done_at IS NULL DO NOTHING;
        -- The family closes: its box is deleted through the provider (never woken for it).
        IF p_how = 'closed' THEN
          UPDATE app.boxes SET destroy_requested_at = now()
          WHERE id = v_box AND destroy_requested_at IS NULL;
        END IF;
      END IF;
    END IF;
    -- A child (with an account, or a profile) leaving or removed: their phone's links end
    -- (ADR-0030, `child_left`), whoever linked them.
    IF v_m.role IN ('child', 'child_profile') THEN
      PERFORM app_private.own_wa_end_child(v_m.id);
    END IF;
    -- The family closes: its portal reads (Vault, ADR-0017/0018) end now. A running one sees its
    -- lease refused within 30 s and its runner destroys the browser VM; a VM whose runner is
    -- gone is destroyed by the worker's lost-task sweep (`browser_tasks_lost`, box_ref kept).
    IF p_how = 'closed' THEN
      UPDATE app.browser_tasks SET state = 'failed', result = 'closed', finished_at = now(),
        lease_until = NULL, updated_at = now()
      WHERE household_id = v_m.household_id AND state IN ('queued', 'running', 'waiting_check');
      UPDATE app.vault_checks c SET state = 'expired'
      WHERE c.state = 'waiting'
        AND EXISTS (SELECT 1 FROM app.vault_items i
                    WHERE i.id = c.item_id AND i.household_id = v_m.household_id);
    END IF;
    DELETE FROM app.household_members WHERE id = v_m.id;
    PERFORM app_private.week_bump(v_m.household_id);
    INSERT INTO app.audit_events (id, user_id, actor, type, data)
    VALUES (uuidv7(), p_by, 'user',
            CASE p_how WHEN 'removed' THEN 'family.member_removed' ELSE 'family.left' END,
            jsonb_build_object('role', v_m.role, 'member', v_m.id, 'household', v_m.household_id,
                               'self', v_m.user_id IS NOT DISTINCT FROM p_by,
                               'box_queued', v_box IS NOT NULL));
    RETURN v_box;
  END
  $$;
--> statement-breakpoint

REVOKE ALL ON FUNCTION
  app_private.trip_mail_item_count(),
  app_private.trip_forget_mail()
  FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION
  app_private.trip_mail_item_count(),
  app_private.trip_forget_mail()
  TO rift_app;
