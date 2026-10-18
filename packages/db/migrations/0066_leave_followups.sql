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
