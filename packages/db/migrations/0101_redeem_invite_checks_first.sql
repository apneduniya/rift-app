-- Fix: `redeem_household_invite` deleted the person's own (lone) membership, and unshared their
-- AI plan, before its `role_taken` and `unknown` checks. Those paths return early, but the
-- changes still committed, so a lone parent could end up in no family at all, with their own
-- WhatsApp (ADR-0030) still linked. Every check now runs before anything changes; the `unknown`
-- check reads (and locks) the child profile up front, so the claim below can't miss. Body copied
-- from 0098; only the order changed.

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
    IF v_inv.role = 'co_admin' AND EXISTS (
      SELECT 1 FROM app.household_members m
      WHERE m.household_id = v_inv.household_id AND m.role = 'co_admin'
    ) THEN
      RETURN QUERY SELECT 'role_taken'::text, NULL::uuid;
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
