-- Owner, many co-admins, adults (ADR-0035). `adult` was added to app.member_role in 0114, in the
-- same transaction as this file, so it is used only inside plpgsql bodies (resolved when they run,
-- after the commit). The database keeps `admin` for the owner; only the portal and chat say
-- "owner". Every "is a parent" check lists ('admin', 'co_admin'), so adults stay out of them.

-- At most this many people with an account in a family (ADR-0035): one box serves them all
-- (ADR-0026), and the cost model plans 2–2.5. Child profiles don't count.
CREATE FUNCTION app_private.family_max_accounts() RETURNS integer
  LANGUAGE sql IMMUTABLE SET search_path = pg_catalog
  AS $$ SELECT 12 $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_private.family_max_accounts() FROM PUBLIC;
--> statement-breakpoint

-- Invite a co-admin, an adult or a child: any parent may invite any of them (ADR-0035), while the
-- family has room (people with an account plus open invites below the cap: `family_full`).
CREATE OR REPLACE FUNCTION app_private.create_household_invite(
  p_id uuid, p_token_hash text, p_role app.member_role, p_invitee_name text, p_member_id uuid,
  p_ttl interval
) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  DECLARE v_me app.household_members%ROWTYPE := app_private.my_managing_membership();
  BEGIN
    IF p_ttl <= interval '0' OR p_ttl > interval '7 days' THEN
      RAISE EXCEPTION 'family: bad_ttl';
    END IF;
    IF p_role::text NOT IN ('co_admin', 'adult', 'child') THEN
      RAISE EXCEPTION 'family: bad_role' USING ERRCODE = 'check_violation';
    END IF;
    IF p_member_id IS NOT NULL AND NOT EXISTS (
      SELECT 1 FROM app.household_members m
      WHERE m.id = p_member_id AND m.household_id = v_me.household_id AND m.role = 'child_profile'
    ) THEN
      RAISE EXCEPTION 'family: bad_member' USING ERRCODE = 'check_violation';
    END IF;
    PERFORM pg_advisory_xact_lock(hashtextextended('rift.family:' || v_me.household_id::text, 0));
    IF (SELECT count(*) FROM app.household_members m
        WHERE m.household_id = v_me.household_id AND m.user_id IS NOT NULL)
       + (SELECT count(*) FROM app.household_invites i
          WHERE i.household_id = v_me.household_id AND i.used_at IS NULL
            AND i.revoked_at IS NULL AND i.expires_at > now())
       >= app_private.family_max_accounts() THEN
      RAISE EXCEPTION 'family: family_full' USING ERRCODE = 'check_violation';
    END IF;
    INSERT INTO app.household_invites
      (id, household_id, token_hash, role, member_id, invitee_name, invited_by, expires_at)
    VALUES (p_id, v_me.household_id, p_token_hash, p_role, p_member_id, btrim(p_invitee_name),
            v_me.user_id, now() + p_ttl);
  END
  $$;
--> statement-breakpoint

-- Redeem: no `role_taken` any more (any number of co-admins); `family_full` at 12 people with an
-- account. Otherwise as 0101.
CREATE OR REPLACE FUNCTION app_private.redeem_household_invite(p_token_hash text)
  RETURNS TABLE (outcome text, household_id uuid)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  #variable_conflict use_column
  DECLARE
    v_user uuid := app_private.current_user_id();
    v_inv app.household_invites%ROWTYPE;
    v_mine app.household_members%ROWTYPE;
  BEGIN
    IF v_user IS NULL THEN
      RAISE EXCEPTION 'redeem_household_invite: no current user';
    END IF;
    SELECT * INTO v_inv FROM app.household_invites i WHERE i.token_hash = p_token_hash FOR UPDATE;
    IF NOT FOUND THEN
      RETURN QUERY SELECT 'unknown'::text, NULL::uuid;
      RETURN;
    END IF;
    IF v_inv.used_at IS NOT NULL THEN
      RETURN QUERY SELECT CASE WHEN v_inv.used_by = v_user THEN 'already_member' ELSE 'used' END,
        CASE WHEN v_inv.used_by = v_user THEN v_inv.household_id END;
      RETURN;
    END IF;
    IF v_inv.revoked_at IS NOT NULL THEN
      RETURN QUERY SELECT 'revoked'::text, NULL::uuid;
      RETURN;
    END IF;
    IF v_inv.expires_at <= now() THEN
      RETURN QUERY SELECT 'expired'::text, NULL::uuid;
      RETURN;
    END IF;

    PERFORM pg_advisory_xact_lock(hashtextextended('rift.family:' || v_inv.household_id::text, 0));
    SELECT * INTO v_mine FROM app.household_members m WHERE m.user_id = v_user FOR UPDATE;
    IF FOUND THEN
      IF v_mine.household_id = v_inv.household_id THEN
        RETURN QUERY SELECT 'already_member'::text, v_inv.household_id;
        RETURN;
      END IF;
      IF EXISTS (SELECT 1 FROM app.household_members m
                 WHERE m.household_id = v_mine.household_id AND m.id <> v_mine.id)
         OR EXISTS (SELECT 1 FROM app.household_invites i
                    WHERE i.household_id = v_mine.household_id AND i.used_at IS NULL
                      AND i.revoked_at IS NULL AND i.expires_at > now()) THEN
        RETURN QUERY SELECT 'in_other_family'::text, NULL::uuid;
        RETURN;
      END IF;
    END IF;

    -- Every remaining refusal comes before any change.
    IF (SELECT count(*) FROM app.household_members m
        WHERE m.household_id = v_inv.household_id AND m.user_id IS NOT NULL)
       >= app_private.family_max_accounts() THEN
      RETURN QUERY SELECT 'family_full'::text, NULL::uuid;
      RETURN;
    END IF;
    IF v_inv.member_id IS NOT NULL THEN
      PERFORM 1 FROM app.household_members m
        WHERE m.id = v_inv.member_id AND m.household_id = v_inv.household_id
          AND m.role = 'child_profile'
        FOR UPDATE;
      IF NOT FOUND THEN
        RETURN QUERY SELECT 'unknown'::text, NULL::uuid;
        RETURN;
      END IF;
    END IF;

    IF v_mine.id IS NOT NULL THEN
      UPDATE app.ai_plans SET shared_with_household = false, household_id = NULL
      WHERE owner_user_id = v_user AND household_id = v_mine.household_id;
      DELETE FROM app.household_members WHERE id = v_mine.id;
    END IF;

    IF v_inv.member_id IS NOT NULL THEN
      UPDATE app.household_members SET user_id = v_user, role = 'child', display_name = NULL
      WHERE id = v_inv.member_id AND household_id = v_inv.household_id AND role = 'child_profile';
    ELSE
      INSERT INTO app.household_members (id, household_id, user_id, role)
      VALUES (uuidv7(), v_inv.household_id, v_user, v_inv.role);
    END IF;
    -- They left a family of their own where they were a parent, and join this one as a child:
    -- their own WhatsApp (ADR-0030, parents only) ends as an unlink.
    IF v_mine.id IS NOT NULL AND v_mine.role IN ('admin', 'co_admin')
       AND (v_inv.member_id IS NOT NULL OR v_inv.role NOT IN ('admin', 'co_admin')) THEN
      PERFORM app_private.own_wa_end(v_user, 'left_household');
    END IF;
    UPDATE app.household_invites SET used_at = now(), used_by = v_user WHERE id = v_inv.id;
    INSERT INTO app.audit_events (id, user_id, actor, type, data)
    VALUES (uuidv7(), v_user, 'user', 'family.joined', jsonb_build_object('role', v_inv.role));
    RETURN QUERY SELECT 'joined'::text, v_inv.household_id;
  END
  $$;
--> statement-breakpoint

-- Remove: any parent removes anyone but the owner and themself, co-admins included (ADR-0035).
CREATE OR REPLACE FUNCTION app_private.remove_household_member(p_id uuid)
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
    IF NOT FOUND OR v_target.id = v_me.id OR v_target.role = 'admin' THEN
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
