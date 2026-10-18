-- Leaving a family, and removing a member, through one path (ADR-0021 as built 2026-10-18).
-- `end_household_membership` is the shared core; `leave_my_family` (the member) and
-- `remove_household_member` (a parent) check the rules and call it under the family's lock.
-- Sign-ins in the household box are queued in `box_account_removals` in the same transaction
-- and removed by the box manager (system paths at the end).
ALTER TABLE app.box_account_removals FORCE ROW LEVEL SECURITY;
--> statement-breakpoint

-- One message to someone in their own WhatsApp chat (the gateway's reply-first gate still decides
-- delivery). Nothing when they have no private chat. Once per key.
CREATE FUNCTION app_private.family_tell(p_user uuid, p_key text, p_text text) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  DECLARE v_conversation uuid;
  BEGIN
    SELECT c.id INTO v_conversation FROM app.conversations c
    WHERE c.user_id = p_user AND c.group_id IS NULL AND c.channel = 'whatsapp'
    ORDER BY c.last_message_at DESC NULLS LAST LIMIT 1;
    IF v_conversation IS NULL THEN
      RETURN;
    END IF;
    INSERT INTO app.outbox_messages (id, user_id, conversation_id, idempotency_key, payload)
    VALUES (uuidv7(), p_user, v_conversation, p_key, jsonb_build_object('text', p_text))
    ON CONFLICT (idempotency_key) DO NOTHING;
  END
  $$;
--> statement-breakpoint

-- A member's name as the family sees it.
CREATE FUNCTION app_private.member_name(p_member uuid) RETURNS text
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
    SELECT coalesce(nullif(btrim(m.display_name), ''), nullif(btrim(u.display_name), ''),
                    'Someone')
    FROM app.household_members m LEFT JOIN app.users u ON u.id = m.user_id
    WHERE m.id = p_member
  $$;
--> statement-breakpoint

-- The shared core of leaving and removal. The caller holds the family's advisory lock and has
-- checked who may do this. For a member with an account:
--  * every AI plan of theirs stops being shared and leaves the family; it needs signing in again
--    (`signed_out`), because its sign-in lived in this family's box and is removed from it;
--  * their calendars stop feeding Family Week here (their items, sources, suppressions and
--    views in this family are deleted), and their mail stops feeding the School page (items read
--    from it, and what was seen, are deleted); their connections themselves stay theirs;
--  * their portal sessions end, so their next sign-in starts a family of their own;
--  * their sign-in folder in the household box is queued for removal.
-- Items they owned on other members' calendars go back to that calendar's owner (owner null,
-- ADR-0022), marked changed. Returns the household box whose removal was queued, if any.
CREATE FUNCTION app_private.end_household_membership(p_member uuid, p_by uuid, p_how text)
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
      -- Members who relied on their shared plan (an account, no connected plan of their own, no
      -- other parent's plan shared) are told in their own chat; not whoever did this, who saw it
      -- on the confirm screen.
      IF EXISTS (SELECT 1 FROM app.ai_plans p
                 WHERE p.owner_user_id = v_m.user_id AND p.shared_with_household
                   AND p.household_id = v_m.household_id AND p.status = 'connected')
         AND NOT EXISTS (SELECT 1 FROM app.ai_plans p
                         WHERE p.household_id = v_m.household_id AND p.shared_with_household
                           AND p.status = 'connected' AND p.owner_user_id <> v_m.user_id) THEN
        SELECT coalesce(nullif(btrim(h.name), ''), 'your family') INTO v_family
        FROM app.households h WHERE h.id = v_m.household_id;
        v_name := app_private.member_name(v_m.id);
        FOR v_relying IN
          SELECT m.user_id FROM app.household_members m
          WHERE m.household_id = v_m.household_id AND m.id <> v_m.id AND m.user_id IS NOT NULL
            AND m.user_id IS DISTINCT FROM p_by
            AND NOT EXISTS (SELECT 1 FROM app.ai_plans p
                            WHERE p.owner_user_id = m.user_id AND p.status = 'connected')
        LOOP
          PERFORM app_private.family_tell(v_relying,
            'family-plan-unshared:' || v_m.id::text || ':' || v_relying::text,
            v_name || ' is no longer in ' || v_family || ', so their AI plan isn''t shared with '
            || 'you any more. Connect a plan of your own in Otie''s settings to keep using Otie.');
        END LOOP;
      END IF;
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

-- What leaving would do, for the confirm screen (current user). `can_leave`:
--  * `yes`: a co-admin or a child; the admin of a family where nobody else has an account
--    (`closes`: the family closes and its child profiles go with it);
--  * `hand_over`: the admin, with others in the family and a co-admin to make admin first;
--  * `remove_members_first`: the admin, with others and no co-admin.
-- No row for someone in no family.
CREATE FUNCTION app_private.leave_family_preview()
  RETURNS TABLE (role app.member_role, family_name text, can_leave text, closes boolean,
                 others integer, child_profiles integer, co_admin_member_id uuid,
                 co_admin_name text, shares_plan boolean, relying integer,
                 my_calendar_items integer, items_i_own integer)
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
      -- Members with an account and no connected plan of their own, when no other parent's
      -- plan is shared with the family: they lose their AI plan.
      CASE WHEN v_shares AND NOT EXISTS (
             SELECT 1 FROM app.ai_plans p
             WHERE p.household_id = v_me.household_id AND p.shared_with_household
               AND p.status = 'connected' AND p.owner_user_id <> v_me.user_id)
           THEN (SELECT count(*)::integer FROM app.household_members m
                 WHERE m.household_id = v_me.household_id AND m.id <> v_me.id
                   AND m.user_id IS NOT NULL
                   AND NOT EXISTS (SELECT 1 FROM app.ai_plans p
                                   WHERE p.owner_user_id = m.user_id
                                     AND p.status = 'connected'))
           ELSE 0 END,
      (SELECT count(*)::integer FROM app.week_items i
       WHERE i.household_id = v_me.household_id AND i.source_user_id = v_me.user_id
         AND i.removed_at IS NULL),
      (SELECT count(*)::integer FROM app.week_items i
       WHERE i.household_id = v_me.household_id AND i.owner_member_id = v_me.id
         AND i.source_user_id <> v_me.user_id AND i.removed_at IS NULL);
  END
  $$;
--> statement-breakpoint

-- The current user leaves their family. Outcomes:
--  * `left`: done (a co-admin or child; or the admin, handing the admin role to the co-admin
--    named by `p_new_admin`, who is told in their chat);
--  * `closed`: the admin was the only member with an account: the family closes (child profiles
--    deleted, open invites revoked, `closed_at` set; the household row and its box stay);
--  * `needs_new_admin`: the admin, with others and a co-admin, named nobody (or not the co-admin);
--  * `remove_members_first`: the admin, with others and no co-admin;
--  * `not_member`.
-- The leaver is told in their own chat, and so is the admin when someone else leaves.
CREATE FUNCTION app_private.leave_my_family(p_new_admin uuid)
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

-- Remove someone from the family (as 0043, now through the shared core): admin or co-admin; never
-- yourself or the admin; the co-admin is the admin's to remove. The removed person is told in
-- their chat; the admin too when the co-admin removed someone. Returns the household box whose
-- sign-in removal was queued.
DROP FUNCTION app_private.remove_household_member(uuid);
--> statement-breakpoint
CREATE FUNCTION app_private.remove_household_member(p_id uuid)
  RETURNS TABLE (ok boolean, box_id uuid)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  #variable_conflict use_column
  DECLARE
    v_me app.household_members%ROWTYPE := app_private.my_managing_membership();
    v_target app.household_members%ROWTYPE;
    v_admin uuid;
    v_family text;
    v_name text;
    v_box uuid;
  BEGIN
    PERFORM pg_advisory_xact_lock(hashtextextended('rift.family:' || v_me.household_id::text, 0));
    SELECT * INTO v_target FROM app.household_members m
    WHERE m.id = p_id AND m.household_id = v_me.household_id FOR UPDATE;
    IF NOT FOUND OR v_target.id = v_me.id OR v_target.role = 'admin'
       OR (v_target.role = 'co_admin' AND v_me.role <> 'admin') THEN
      RETURN QUERY SELECT false, NULL::uuid;
      RETURN;
    END IF;
    SELECT coalesce(nullif(btrim(h.name), ''), 'your family') INTO v_family
    FROM app.households h WHERE h.id = v_me.household_id;
    v_name := app_private.member_name(v_target.id);
    v_box := app_private.end_household_membership(v_target.id, v_me.user_id, 'removed');
    IF v_target.user_id IS NOT NULL THEN
      PERFORM app_private.family_tell(v_target.user_id, 'family-removed:' || v_target.id::text,
        app_private.member_name(v_me.id) || ' removed you from ' || v_family || ' on Otie. '
        || 'Your own accounts and connections stay yours. Next time you sign in to Otie, '
        || 'you''ll start a family of your own.');
      IF v_me.role <> 'admin' THEN
        SELECT m.user_id INTO v_admin FROM app.household_members m
        WHERE m.household_id = v_me.household_id AND m.role = 'admin';
        IF v_admin IS NOT NULL THEN
          PERFORM app_private.family_tell(v_admin, 'family-removed-admin:' || v_target.id::text,
            app_private.member_name(v_me.id) || ' removed ' || v_name || ' from ' || v_family
            || ' on Otie.');
        END IF;
      END IF;
    END IF;
    RETURN QUERY SELECT true, v_box;
  END
  $$;
--> statement-breakpoint

-- Box manager: the sign-ins to remove from this box. Anyone back in the box's family since is
-- dropped from the queue (`rejoined`), so a returning member's new sign-in is never deleted.
CREATE FUNCTION app_private.box_account_removals_due(p_box uuid) RETURNS SETOF uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  BEGIN
    UPDATE app.box_account_removals r SET done_at = now(), outcome = 'rejoined'
    FROM app.boxes b
    WHERE r.box_id = p_box AND r.done_at IS NULL AND b.id = r.box_id
      AND EXISTS (SELECT 1 FROM app.household_members m
                  WHERE m.household_id = b.household_id AND m.user_id = r.user_id);
    RETURN QUERY SELECT r.user_id FROM app.box_account_removals r
      WHERE r.box_id = p_box AND r.done_at IS NULL ORDER BY r.requested_at LIMIT 20;
  END
  $$;
--> statement-breakpoint

-- Box manager: the box agent removed (or failed to remove) a sign-in.
CREATE FUNCTION app_private.box_account_removed(p_box uuid, p_user uuid, p_ok boolean)
  RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  BEGIN
    UPDATE app.box_account_removals
    SET attempts = attempts + 1, last_attempt_at = now(),
        done_at = CASE WHEN p_ok THEN now() END,
        outcome = CASE WHEN p_ok THEN 'removed' END
    WHERE box_id = p_box AND user_id = p_user AND done_at IS NULL;
    IF p_ok AND FOUND THEN
      INSERT INTO app.audit_events (id, user_id, actor, type, data)
      VALUES (uuidv7(), (SELECT u.id FROM app.users u WHERE u.id = p_user), 'system',
              'box.account_removed', jsonb_build_object('box', p_box));
    END IF;
  END
  $$;
--> statement-breakpoint

-- Box manager (sweep): running boxes with sign-ins waiting to be removed.
CREATE FUNCTION app_private.boxes_with_removals() RETURNS SETOF app.boxes
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  BEGIN
    RETURN QUERY SELECT b.* FROM app.boxes b
      WHERE b.status = 'running'
        AND EXISTS (SELECT 1 FROM app.box_account_removals r
                    WHERE r.box_id = b.id AND r.done_at IS NULL)
      ORDER BY b.last_used_at LIMIT 20;
  END
  $$;
--> statement-breakpoint

REVOKE ALL ON FUNCTION
  app_private.family_tell(uuid, text, text),
  app_private.member_name(uuid),
  app_private.end_household_membership(uuid, uuid, text),
  app_private.leave_family_preview(),
  app_private.leave_my_family(uuid),
  app_private.remove_household_member(uuid),
  app_private.box_account_removals_due(uuid),
  app_private.box_account_removed(uuid, uuid, boolean),
  app_private.boxes_with_removals()
  FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION
  app_private.leave_family_preview(),
  app_private.leave_my_family(uuid),
  app_private.remove_household_member(uuid),
  app_private.box_account_removals_due(uuid),
  app_private.box_account_removed(uuid, uuid, boolean),
  app_private.boxes_with_removals()
  TO rift_app;
