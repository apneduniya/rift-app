-- Follow-ups to leaving a family (ADR-0021 as built 2026-10-18).

-- 1. A handover tells the rest of the family who the new admin is, in their own chats (the
--    gateway's reply-first gate still decides delivery).
CREATE OR REPLACE FUNCTION app_private.leave_my_family(p_new_admin uuid)
  RETURNS TABLE (outcome text, box_id uuid)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  #variable_conflict use_column
  DECLARE
    v_user uuid := app_private.current_user_id();
    v_me app.household_members%ROWTYPE;
    v_co app.household_members%ROWTYPE;
    v_admin uuid;
    v_others integer;
    v_family text;
    v_name text;
    v_box uuid;
    v_other uuid;
  BEGIN
    IF v_user IS NULL THEN
      RAISE EXCEPTION 'leave_my_family: no current user';
    END IF;
    SELECT * INTO v_me FROM app.household_members m WHERE m.user_id = v_user;
    IF NOT FOUND THEN
      RETURN QUERY SELECT 'not_member'::text, NULL::uuid;
      RETURN;
    END IF;
    PERFORM pg_advisory_xact_lock(hashtextextended('rift.family:' || v_me.household_id::text, 0));
    SELECT * INTO v_me FROM app.household_members m WHERE m.user_id = v_user FOR UPDATE;
    IF NOT FOUND THEN
      RETURN QUERY SELECT 'not_member'::text, NULL::uuid;
      RETURN;
    END IF;
    SELECT coalesce(nullif(btrim(h.name), ''), 'your family') INTO v_family
    FROM app.households h WHERE h.id = v_me.household_id;
    v_name := app_private.member_name(v_me.id);

    IF v_me.role = 'admin' THEN
      SELECT count(*) INTO v_others FROM app.household_members m
      WHERE m.household_id = v_me.household_id AND m.id <> v_me.id AND m.user_id IS NOT NULL;
      IF v_others = 0 THEN
        DELETE FROM app.household_members m
        WHERE m.household_id = v_me.household_id AND m.role = 'child_profile';
        UPDATE app.household_invites SET revoked_at = now()
        WHERE household_id = v_me.household_id AND used_at IS NULL AND revoked_at IS NULL;
        UPDATE app.households SET closed_at = now() WHERE id = v_me.household_id;
        v_box := app_private.end_household_membership(v_me.id, v_user, 'closed');
        DELETE FROM app.live_pages WHERE household_id = v_me.household_id;
        INSERT INTO app.audit_events (id, user_id, actor, type, data)
        VALUES (uuidv7(), v_user, 'user', 'family.closed',
                jsonb_build_object('household', v_me.household_id));
        PERFORM app_private.family_tell(v_user, 'family-left:' || v_me.id::text,
          'You''ve closed ' || v_family || ' on Otie. Your own accounts and connections stay '
          || 'yours. Next time you sign in to Otie, you''ll start a new family.');
        RETURN QUERY SELECT 'closed'::text, v_box;
        RETURN;
      END IF;
      SELECT * INTO v_co FROM app.household_members m
      WHERE m.household_id = v_me.household_id AND m.role = 'co_admin' FOR UPDATE;
      IF NOT FOUND THEN
        RETURN QUERY SELECT 'remove_members_first'::text, NULL::uuid;
        RETURN;
      END IF;
      IF p_new_admin IS DISTINCT FROM v_co.id THEN
        RETURN QUERY SELECT 'needs_new_admin'::text, NULL::uuid;
        RETURN;
      END IF;
      -- One admin at a time (a unique index that can't be deferred): the old admin goes first.
      v_box := app_private.end_household_membership(v_me.id, v_user, 'left');
      UPDATE app.household_members SET role = 'admin' WHERE id = v_co.id;
      INSERT INTO app.audit_events (id, user_id, actor, type, data)
      VALUES (uuidv7(), v_user, 'user', 'family.admin_handed_over',
              jsonb_build_object('household', v_me.household_id, 'to_member', v_co.id));
      PERFORM app_private.family_tell(v_co.user_id, 'family-left:' || v_me.id::text,
        v_name || ' left ' || v_family || ' on Otie and made you its admin. You can invite a '
        || 'co-admin on Family and access.');
      -- Everyone else with an account learns who runs the family now.
      FOR v_other IN
        SELECT m.user_id FROM app.household_members m
        WHERE m.household_id = v_me.household_id AND m.id <> v_co.id AND m.user_id IS NOT NULL
      LOOP
        PERFORM app_private.family_tell(v_other,
          'family-new-admin:' || v_me.id::text || ':' || v_other::text,
          v_name || ' left ' || v_family || ' on Otie. '
          || app_private.member_name(v_co.id) || ' is its admin now.');
      END LOOP;
    ELSE
      v_box := app_private.end_household_membership(v_me.id, v_user, 'left');
      SELECT m.user_id INTO v_admin FROM app.household_members m
      WHERE m.household_id = v_me.household_id AND m.role = 'admin';
      IF v_admin IS NOT NULL THEN
        PERFORM app_private.family_tell(v_admin, 'family-left:' || v_me.id::text,
          v_name || ' left ' || v_family || ' on Otie. Their calendars no longer show on the '
          || 'family''s week.');
      END IF;
    END IF;
    PERFORM app_private.family_tell(v_user, 'family-you-left:' || v_me.id::text,
      'You''ve left ' || v_family || ' on Otie. Your own accounts and connections stay yours, '
      || 'and no longer show on the family''s week. Next time you sign in to Otie, you''ll start '
      || 'a family of your own.');
    RETURN QUERY SELECT 'left'::text, v_box;
  END
  $$;
--> statement-breakpoint

-- 2. Who relies on a member's shared plan: the family's other members with an account and no
--    connected plan of their own, when this member shares a connected plan with the family and
--    no other parent's plan is shared. One rule for the leave and removal previews and the
--    notice, which now reaches whoever removed them too.
CREATE FUNCTION app_private.plan_relying_users(p_member uuid) RETURNS SETOF uuid
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
    SELECT o.user_id FROM app.household_members m
    JOIN app.household_members o
      ON o.household_id = m.household_id AND o.id <> m.id AND o.user_id IS NOT NULL
    WHERE m.id = p_member AND m.user_id IS NOT NULL
      AND EXISTS (SELECT 1 FROM app.ai_plans p
                  WHERE p.owner_user_id = m.user_id AND p.shared_with_household
                    AND p.household_id = m.household_id AND p.status = 'connected')
      AND NOT EXISTS (SELECT 1 FROM app.ai_plans p
                      WHERE p.household_id = m.household_id AND p.shared_with_household
                        AND p.status = 'connected' AND p.owner_user_id <> m.user_id)
      AND NOT EXISTS (SELECT 1 FROM app.ai_plans p
                      WHERE p.owner_user_id = o.user_id AND p.status = 'connected')
  $$;
--> statement-breakpoint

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
      UPDATE app.web_sessions SET revoked_at = now()
      WHERE user_id = v_m.user_id AND revoked_at IS NULL;
      SELECT b.id INTO v_box FROM app.boxes b
      WHERE b.household_id = v_m.household_id AND b.status <> 'destroyed';
      IF v_box IS NOT NULL THEN
        INSERT INTO app.box_account_removals (id, box_id, user_id)
        VALUES (uuidv7(), v_box, v_m.user_id)
        ON CONFLICT (box_id, user_id) WHERE done_at IS NULL DO NOTHING;
      END IF;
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

-- The remove confirm screen (a parent): per member, how many would lose their AI plan if they
-- were removed, and whether you are one of them. Nothing for anyone else.
CREATE FUNCTION app_private.removal_plan_effects()
  RETURNS TABLE (member_id uuid, relying integer, me_relying boolean)
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  #variable_conflict use_column
  DECLARE v_me app.household_members%ROWTYPE;
  BEGIN
    SELECT * INTO v_me FROM app.household_members m
    WHERE m.user_id = app_private.current_user_id() AND m.role IN ('admin', 'co_admin');
    IF NOT FOUND THEN
      RETURN;
    END IF;
    RETURN QUERY
      SELECT m.id, count(*)::integer, bool_or(r.u = v_me.user_id)
      FROM app.household_members m
      CROSS JOIN LATERAL app_private.plan_relying_users(m.id) AS r(u)
      WHERE m.household_id = v_me.household_id
      GROUP BY m.id;
  END
  $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION
  app_private.plan_relying_users(uuid),
  app_private.removal_plan_effects()
  FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_private.removal_plan_effects() TO rift_app;
--> statement-breakpoint

-- 3. The leave confirm screen counts the school items that leave with you (read from your
--    mailbox), and counts who relies on your plan with the shared rule. A new column: dropped
--    and created again, with its grant.
DROP FUNCTION app_private.leave_family_preview();
--> statement-breakpoint
CREATE FUNCTION app_private.leave_family_preview()
  RETURNS TABLE (role app.member_role, family_name text, can_leave text, closes boolean,
                 others integer, child_profiles integer, co_admin_member_id uuid,
                 co_admin_name text, shares_plan boolean, relying integer,
                 my_calendar_items integer, items_i_own integer,
                 my_school_items integer)
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  #variable_conflict use_column
  DECLARE
    v_me app.household_members%ROWTYPE;
    v_others integer;
    v_co uuid;
    v_shares boolean;
  BEGIN
    SELECT * INTO v_me FROM app.household_members m
    WHERE m.user_id = app_private.current_user_id();
    IF NOT FOUND THEN
      RETURN;
    END IF;
    SELECT count(*) INTO v_others FROM app.household_members m
    WHERE m.household_id = v_me.household_id AND m.id <> v_me.id AND m.user_id IS NOT NULL;
    SELECT m.id INTO v_co FROM app.household_members m
    WHERE m.household_id = v_me.household_id AND m.role = 'co_admin' AND m.id <> v_me.id;
    v_shares := EXISTS (SELECT 1 FROM app.ai_plans p
                        WHERE p.owner_user_id = v_me.user_id AND p.shared_with_household
                          AND p.household_id = v_me.household_id AND p.status = 'connected');
    RETURN QUERY SELECT
      v_me.role,
      (SELECT h.name FROM app.households h WHERE h.id = v_me.household_id),
      CASE WHEN v_me.role <> 'admin' OR v_others = 0 THEN 'yes'
           WHEN v_co IS NOT NULL THEN 'hand_over'
           ELSE 'remove_members_first' END,
      v_me.role = 'admin' AND v_others = 0,
      v_others,
      (SELECT count(*)::integer FROM app.household_members m
       WHERE m.household_id = v_me.household_id AND m.role = 'child_profile'),
      v_co,
      CASE WHEN v_co IS NOT NULL THEN app_private.member_name(v_co) END,
      v_shares,
      (SELECT count(*)::integer FROM app_private.plan_relying_users(v_me.id)),
      (SELECT count(*)::integer FROM app.week_items i
       WHERE i.household_id = v_me.household_id AND i.source_user_id = v_me.user_id
         AND i.removed_at IS NULL),
      (SELECT count(*)::integer FROM app.week_items i
       WHERE i.household_id = v_me.household_id AND i.owner_member_id = v_me.id
         AND i.source_user_id <> v_me.user_id AND i.removed_at IS NULL),
      -- School items read from their mailbox (what end_household_membership deletes, shown).
      (SELECT count(*)::integer FROM app.school_items s
       WHERE s.household_id = v_me.household_id AND s.source_user_id = v_me.user_id
         AND s.source_kind = 'mail' AND s.removed_at IS NULL);
  END
  $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_private.leave_family_preview() FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_private.leave_family_preview() TO rift_app;
--> statement-breakpoint

-- 4. A closed family (households.closed_at) is inert. Closing ends every membership, so member-
--    driven paths already find nothing; these gates make it explicit for what is keyed on the
--    household: turns' box (every DM, group, routine, profile scan and school mail turn gets it
--    from box_for_turn), the Family Week and School sweeps, calendar colours, accepted handovers
--    still to move, and stale box wake-ups. Removing a sign-in from a box that is already running
--    (boxes_with_removals) stays: it isn't a wake-up. Whoever leaves, is removed or closes also
--    has their daily summary paused (it's about the family they were in).
CREATE FUNCTION app_private.household_open(p_household uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
    SELECT NOT EXISTS (SELECT 1 FROM app.households h
                       WHERE h.id = p_household AND h.closed_at IS NOT NULL)
  $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_private.household_open(uuid) FROM PUBLIC;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app_private.box_for_turn(p_provider app.ai_provider)
  RETURNS TABLE (account_user_id uuid, box_id uuid)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  DECLARE
    v_user uuid := app_private.current_user_id();
    v_owner uuid;
    v_household uuid;
  BEGIN
    IF v_user IS NULL THEN
      RAISE EXCEPTION 'box_for_turn: no current user';
    END IF;
    SELECT p.owner_user_id,
           CASE WHEN p.owner_user_id = v_user THEN NULL ELSE p.household_id END
      INTO v_owner, v_household
      FROM app.ai_plans p
      WHERE p.status = 'connected' AND p.provider = p_provider
        AND (p.owner_user_id = v_user
             OR (p.shared_with_household
                 AND p.household_id IN (SELECT app_private.my_household_ids())))
      ORDER BY (p.owner_user_id = v_user) DESC, p.signed_in_at DESC NULLS LAST
      LIMIT 1;
    IF v_owner IS NULL THEN
      RETURN;
    END IF;
    IF v_household IS NULL THEN
      v_household := app_private.ensure_my_household();
    END IF;
    IF NOT app_private.household_open(v_household) THEN
      RETURN;
    END IF;
    RETURN QUERY SELECT v_owner, (SELECT b.id FROM app.boxes b
      WHERE b.household_id = v_household AND b.status <> 'destroyed');
  END
  $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app_private.week_due_refreshes(p_limit integer)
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
        WHERE p.kind = 'week' AND app_private.household_open(p.household_id)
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
CREATE OR REPLACE FUNCTION app_private.school_due_refreshes(p_limit integer)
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
        WHERE p.kind = 'school'::app.live_page_kind AND app_private.household_open(p.household_id)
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
CREATE OR REPLACE FUNCTION app_private.week_colours_due(p_household uuid, p_limit integer)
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
        AND app_private.household_open(p_household)
        AND o.colour IS NOT NULL
        AND i.calendar_colour IS DISTINCT FROM o.colour::text
        AND app_private.week_account_shares(i.source_user_id, i.toolkit, i.account)
      ORDER BY i.owner_changed_at DESC NULLS LAST, i.starts_at
      LIMIT p_limit;
  END
  $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app_private.week_due_handover_syncs(p_limit integer)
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
          AND app_private.household_open(h.household_id)
          AND h.answered_at > now() - interval '1 day'
          AND (h.sync_claimed_at IS NULL OR h.sync_claimed_at < now() - interval '10 minutes')
        ORDER BY h.answered_at LIMIT p_limit FOR UPDATE SKIP LOCKED)
      UPDATE app.week_handovers h SET sync_claimed_at = now()
      FROM due WHERE h.id = due.id
      RETURNING h.id;
  END
  $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app_private.boxes_stale(p_before timestamptz) RETURNS SETOF app.boxes
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  BEGIN
    RETURN QUERY SELECT * FROM app.boxes b
      WHERE b.status = 'stopped' AND b.last_used_at < p_before
        AND app_private.box_signed_in(b.id) AND app_private.household_open(b.household_id)
      ORDER BY b.last_used_at LIMIT 20;
  END
  $$;
--> statement-breakpoint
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
      UPDATE app.web_sessions SET revoked_at = now()
      WHERE user_id = v_m.user_id AND revoked_at IS NULL;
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
      END IF;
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
