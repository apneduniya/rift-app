-- Leaving and the owner (ADR-0035): with any number of co-admins, the owner names the one who
-- becomes owner, sees all of them on the confirm screen, and can hand the family over at any time.
-- The database keeps `admin` for the owner; Otie's messages say "owner".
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
      IF NOT EXISTS (SELECT 1 FROM app.household_members m
                     WHERE m.household_id = v_me.household_id AND m.role = 'co_admin') THEN
        RETURN QUERY SELECT 'remove_members_first'::text, NULL::uuid;
        RETURN;
      END IF;
      SELECT * INTO v_co FROM app.household_members m
      WHERE m.household_id = v_me.household_id AND m.role = 'co_admin' AND m.id = p_new_admin
      FOR UPDATE;
      IF NOT FOUND THEN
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
        v_name || ' left ' || v_family || ' on Otie and made you its owner.');
      -- Everyone else with an account learns who runs the family now.
      FOR v_other IN
        SELECT m.user_id FROM app.household_members m
        WHERE m.household_id = v_me.household_id AND m.id <> v_co.id AND m.user_id IS NOT NULL
      LOOP
        PERFORM app_private.family_tell(v_other,
          'family-new-admin:' || v_me.id::text || ':' || v_other::text,
          v_name || ' left ' || v_family || ' on Otie. '
          || app_private.member_name(v_co.id) || ' is its owner now.');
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

-- Invites of any role are any parent's to revoke, resend and renew (ADR-0035).
CREATE OR REPLACE FUNCTION app_private.revoke_household_invite(p_id uuid) RETURNS boolean
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  DECLARE v_me app.household_members%ROWTYPE := app_private.my_managing_membership();
  BEGIN
    UPDATE app.household_invites i SET revoked_at = now()
    WHERE i.id = p_id AND i.household_id = v_me.household_id AND i.used_at IS NULL
      AND i.revoked_at IS NULL;
    RETURN FOUND;
  END
  $$;
--> statement-breakpoint

CREATE OR REPLACE FUNCTION app_private.resend_household_invite(
  p_id uuid, p_new_id uuid, p_new_token_hash text, p_ttl interval
) RETURNS boolean
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  DECLARE v_me app.household_members%ROWTYPE := app_private.my_managing_membership();
  BEGIN
    IF NOT EXISTS (SELECT 1 FROM app.household_invites i
                   WHERE i.id = p_id AND i.household_id = v_me.household_id) THEN
      RETURN false;
    END IF;
    RETURN app_private.replace_household_invite(p_id, p_new_id, p_new_token_hash, p_ttl,
                                                v_me.user_id);
  END
  $$;
--> statement-breakpoint

CREATE OR REPLACE FUNCTION app_private.ask_invite_renewal(
  p_token_hash text, p_outbox_id uuid, p_payload jsonb
) RETURNS boolean
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  DECLARE
    v_inv app.household_invites%ROWTYPE;
    v_to uuid;
    v_conversation uuid;
  BEGIN
    SELECT * INTO v_inv FROM app.household_invites i
    WHERE i.token_hash = p_token_hash AND i.used_at IS NULL AND i.replaced_by IS NULL
      AND i.renewal_requested_at IS NULL AND (i.expires_at <= now() OR i.revoked_at IS NOT NULL)
    FOR UPDATE;
    IF NOT FOUND THEN
      RETURN false;
    END IF;
    SELECT m.user_id INTO v_to FROM app.household_members m
    WHERE m.household_id = v_inv.household_id
      AND (m.user_id = v_inv.invited_by OR m.role = 'admin')
      AND m.role IN ('admin', 'co_admin')
    ORDER BY (m.user_id = v_inv.invited_by) DESC
    LIMIT 1;
    IF v_to IS NULL THEN
      RETURN false;
    END IF;
    SELECT c.id INTO v_conversation FROM app.conversations c
    WHERE c.user_id = v_to AND c.group_id IS NULL AND c.channel = 'whatsapp'
    ORDER BY c.last_message_at DESC NULLS LAST LIMIT 1;
    IF v_conversation IS NULL THEN
      RETURN false;
    END IF;
    UPDATE app.household_invites SET renewal_requested_at = now() WHERE id = v_inv.id;
    INSERT INTO app.outbox_messages (id, user_id, conversation_id, idempotency_key, payload)
    VALUES (p_outbox_id, v_to, v_conversation, 'invite-renewal:' || v_inv.id::text, p_payload)
    ON CONFLICT (idempotency_key) DO NOTHING;
    RETURN true;
  END
  $$;
--> statement-breakpoint

CREATE OR REPLACE FUNCTION app_private.answer_invite_renewal(
  p_user uuid, p_yes boolean, p_new_id uuid, p_new_token_hash text, p_ttl interval
) RETURNS TABLE (invitee_name text, renewed boolean, full_family boolean)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  #variable_conflict use_column
  DECLARE v_inv app.household_invites%ROWTYPE;
  BEGIN
    SELECT i.* INTO v_inv FROM app.household_invites i
    JOIN app.household_members m ON m.household_id = i.household_id
    WHERE m.user_id = p_user AND m.role IN ('admin', 'co_admin')
      AND i.renewal_requested_at > now() - interval '7 days' AND i.renewal_answered_at IS NULL
      AND i.used_at IS NULL AND i.replaced_by IS NULL
    ORDER BY i.renewal_requested_at DESC LIMIT 1
    FOR UPDATE OF i;
    IF NOT FOUND THEN
      RETURN;
    END IF;
    IF p_yes THEN
      BEGIN
        RETURN QUERY SELECT v_inv.invitee_name,
          app_private.replace_household_invite(v_inv.id, p_new_id, p_new_token_hash, p_ttl,
                                               p_user),
          false;
      EXCEPTION WHEN check_violation THEN
        RETURN QUERY SELECT v_inv.invitee_name, false, true;
      END;
      RETURN;
    END IF;
    UPDATE app.household_invites SET renewal_answered_at = now() WHERE id = v_inv.id;
    RETURN QUERY SELECT v_inv.invitee_name, false, false;
  END
  $$;
--> statement-breakpoint

-- The owner hands the family to a co-admin and stays on as a co-admin (ADR-0035). One owner at a
-- time (a unique index that can't be deferred): the old owner steps down first.
CREATE FUNCTION app_private.hand_over_family(p_member uuid) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  DECLARE
    v_me app.household_members%ROWTYPE := app_private.my_managing_membership();
    v_to app.household_members%ROWTYPE;
    v_family text;
  BEGIN
    PERFORM pg_advisory_xact_lock(hashtextextended('rift.family:' || v_me.household_id::text, 0));
    SELECT * INTO v_me FROM app.household_members m WHERE m.id = v_me.id FOR UPDATE;
    IF v_me.role <> 'admin' THEN
      RAISE EXCEPTION 'family: not_allowed' USING ERRCODE = 'insufficient_privilege';
    END IF;
    SELECT * INTO v_to FROM app.household_members m
    WHERE m.id = p_member AND m.household_id = v_me.household_id AND m.role = 'co_admin'
    FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'family: bad_member' USING ERRCODE = 'check_violation';
    END IF;
    UPDATE app.household_members SET role = 'co_admin' WHERE id = v_me.id;
    UPDATE app.household_members SET role = 'admin' WHERE id = v_to.id;
    SELECT coalesce(nullif(btrim(h.name), ''), 'your family') INTO v_family
    FROM app.households h WHERE h.id = v_me.household_id;
    INSERT INTO app.audit_events (id, user_id, actor, type, data)
    VALUES (uuidv7(), v_me.user_id, 'user', 'family.admin_handed_over',
            jsonb_build_object('household', v_me.household_id, 'to_member', v_to.id,
                               'stays', true));
    PERFORM app_private.family_tell(v_to.user_id,
      'family-owner:' || v_to.id::text || ':' || uuidv7()::text,
      app_private.member_name(v_me.id) || ' made you the owner of ' || v_family
      || ' on Otie. They stay on as a co-admin.');
  END
  $$;
--> statement-breakpoint

-- What leaving would do (as 0068), plus every co-admin the owner may hand the family to
-- (`co_admins`, oldest first; `co_admin_member_id` is the first of them).
DROP FUNCTION app_private.leave_family_preview();
--> statement-breakpoint
CREATE FUNCTION app_private.leave_family_preview()
  RETURNS TABLE (role app.member_role, family_name text, can_leave text, closes boolean,
                 others integer, child_profiles integer, co_admin_member_id uuid,
                 co_admin_name text, shares_plan boolean, relying integer,
                 my_calendar_items integer, items_i_own integer,
                 my_school_items integer, co_admins jsonb)
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  #variable_conflict use_column
  DECLARE
    v_me app.household_members%ROWTYPE;
    v_others integer;
    v_co uuid;
    v_cos jsonb;
    v_shares boolean;
  BEGIN
    SELECT * INTO v_me FROM app.household_members m
    WHERE m.user_id = app_private.current_user_id();
    IF NOT FOUND THEN
      RETURN;
    END IF;
    SELECT count(*) INTO v_others FROM app.household_members m
    WHERE m.household_id = v_me.household_id AND m.id <> v_me.id AND m.user_id IS NOT NULL;
    SELECT coalesce(jsonb_agg(jsonb_build_object('id', m.id,
                                                 'name', app_private.member_name(m.id))
                              ORDER BY m.joined_at, m.id), '[]'::jsonb)
    INTO v_cos FROM app.household_members m
    WHERE m.household_id = v_me.household_id AND m.role = 'co_admin' AND m.id <> v_me.id;
    v_co := (v_cos -> 0 ->> 'id')::uuid;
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
      (SELECT count(*)::integer FROM app.school_items s
       WHERE s.household_id = v_me.household_id AND s.source_user_id = v_me.user_id
         AND s.source_kind = 'mail' AND s.removed_at IS NULL),
      v_cos;
  END
  $$;
--> statement-breakpoint

REVOKE ALL ON FUNCTION
  app_private.hand_over_family(uuid),
  app_private.leave_family_preview()
  FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION
  app_private.hand_over_family(uuid),
  app_private.leave_family_preview()
  TO rift_app;
