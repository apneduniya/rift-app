-- A parent's own WhatsApp (ADR-0030) ends when they stop being a parent of a family (Adarsh,
-- 2026-10-22): leaving or closing it (`left_household`), being removed (`removed`), or leaving a
-- family of their own to join another as a child. Each runs `own_wa_end`, the same internals as
-- an unlink, in the same transaction: keys wiped, picked chats disconnected with a gap from now,
-- stored messages and cursors kept (retention still deletes them at 60 days), and an
-- `own_wa.unlinked` audit event with the reason. No function demotes a parent today; a future
-- one must do the same. Bodies copied from 0072 (end_household_membership) and 0043
-- (redeem_household_invite).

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
      -- A parent's own WhatsApp (ADR-0030) is linked as a parent of this family: it ends with the
      -- membership, exactly as an unlink (keys wiped, chats disconnected, messages and cursors
      -- kept). The gateway logs the device out when the session drops off `gw_own_wa_sessions`.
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
      UPDATE app.ai_plans SET shared_with_household = false, household_id = NULL
      WHERE owner_user_id = v_user AND household_id = v_mine.household_id;
      DELETE FROM app.household_members WHERE id = v_mine.id;
    END IF;

    IF v_inv.role = 'co_admin' AND EXISTS (
      SELECT 1 FROM app.household_members m
      WHERE m.household_id = v_inv.household_id AND m.role = 'co_admin'
    ) THEN
      RETURN QUERY SELECT 'role_taken'::text, NULL::uuid;
      RETURN;
    END IF;

    IF v_inv.member_id IS NOT NULL THEN
      UPDATE app.household_members SET user_id = v_user, role = 'child', display_name = NULL
      WHERE id = v_inv.member_id AND household_id = v_inv.household_id AND role = 'child_profile';
      IF NOT FOUND THEN
        RETURN QUERY SELECT 'unknown'::text, NULL::uuid;
        RETURN;
      END IF;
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
