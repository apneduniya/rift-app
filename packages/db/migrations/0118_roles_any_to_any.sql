-- Any role to any role (ADR-0035 as amended; Adarsh, 2026-11-07: "make it simple"): a parent
-- moves someone with an account between co-admin, adult and child in one step, so a child can be
-- made a co-admin directly (no `adult_first`). Never the owner. Otherwise as 0117.
CREATE OR REPLACE FUNCTION app_private.set_member_role(p_member uuid, p_role app.member_role)
  RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  DECLARE
    v_me app.household_members%ROWTYPE := app_private.my_managing_membership();
    v_target app.household_members%ROWTYPE;
    v_was_parent boolean;
    v_family text;
    v_relying uuid;
    v_link uuid;
  BEGIN
    IF p_role::text NOT IN ('co_admin', 'adult', 'child') THEN
      RAISE EXCEPTION 'family: bad_role' USING ERRCODE = 'check_violation';
    END IF;
    PERFORM pg_advisory_xact_lock(hashtextextended('rift.family:' || v_me.household_id::text, 0));
    -- Re-read the caller under the lock: a parent demoted meanwhile can't act.
    SELECT * INTO v_me FROM app.household_members m
    WHERE m.id = v_me.id AND m.role IN ('admin', 'co_admin');
    IF NOT FOUND THEN
      RAISE EXCEPTION 'family: not_allowed' USING ERRCODE = 'insufficient_privilege';
    END IF;
    SELECT * INTO v_target FROM app.household_members m
    WHERE m.id = p_member AND m.household_id = v_me.household_id FOR UPDATE;
    IF NOT FOUND OR v_target.user_id IS NULL THEN
      RAISE EXCEPTION 'family: bad_member' USING ERRCODE = 'check_violation';
    END IF;
    IF v_target.role = 'admin' THEN
      RAISE EXCEPTION 'family: not_allowed' USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF v_target.role = p_role THEN
      RETURN;
    END IF;
    v_was_parent := v_target.role IN ('admin', 'co_admin');
    SELECT coalesce(nullif(btrim(h.name), ''), 'your family') INTO v_family
    FROM app.households h WHERE h.id = v_me.household_id;

    IF v_was_parent THEN
      FOR v_relying IN SELECT app_private.plan_relying_users(v_target.id) LOOP
        PERFORM app_private.family_tell(v_relying,
          'family-plan-unshared:' || v_target.id::text || ':' || v_relying::text || ':'
            || uuidv7()::text,
          app_private.member_name(v_target.id) || ' isn''t a parent in ' || v_family
          || ' any more, so their AI plan isn''t shared with you. Connect a plan of your own in '
          || 'Otie''s settings to keep using Otie.');
      END LOOP;
      UPDATE app.ai_plans SET shared_with_household = false
      WHERE owner_user_id = v_target.user_id AND household_id = v_me.household_id
        AND shared_with_household;
      FOR v_link IN
        SELECT l.id FROM app.own_wa_links l
        WHERE l.user_id = v_target.user_id AND l.status <> 'ended' ORDER BY l.lock_no FOR UPDATE
      LOOP
        PERFORM app_private.own_wa_end_link(v_link, 'role_changed');
      END LOOP;
      -- School-portal reads they started (Vault, ADR-0025) end too, so a summary or a login check
      -- never reaches someone who is no longer a parent (review bot on #38), as on close.
      UPDATE app.browser_tasks SET state = 'failed', result = 'role_changed', finished_at = now(),
        lease_until = NULL, updated_at = now()
      WHERE household_id = v_me.household_id AND requested_by = v_target.user_id
        AND state IN ('queued', 'running', 'waiting_check');
      -- Another parent's read waiting on their login check (they saved the login) fails too,
      -- or it stays in waiting_check until the runner times out (review bot on #38).
      UPDATE app.browser_tasks t SET state = 'failed', result = 'role_changed', finished_at = now(),
        lease_until = NULL, updated_at = now()
      WHERE t.household_id = v_me.household_id AND t.state = 'waiting_check'
        AND t.id IN (SELECT c.task_id FROM app.vault_checks c
                     WHERE c.user_id = v_target.user_id AND c.state = 'waiting');
      UPDATE app.vault_checks c SET state = 'expired'
      WHERE c.state = 'waiting' AND c.user_id = v_target.user_id;
      -- A login only they could use ("only me") can't be used, removed or saved again by anyone
      -- now (only a parent who added it may), so it goes, as when they leave (vault_member_gone,
      -- review bot on #38). Logins for both parents stay the family's.
      DELETE FROM app.vault_items i
      WHERE i.household_id = v_me.household_id AND i.use_by = 'me'
        AND i.added_by = v_target.user_id;
    END IF;
    IF v_target.role = 'child' THEN
      FOR v_link IN
        SELECT l.id FROM app.own_wa_links l
        WHERE l.child_member_id = v_target.id AND l.status <> 'ended' ORDER BY l.lock_no
        FOR UPDATE
      LOOP
        PERFORM app_private.own_wa_end_link(v_link, 'role_changed');
      END LOOP;
    END IF;
    IF p_role::text = 'child' THEN
      DELETE FROM app.family_duties d
      WHERE d.household_id = v_me.household_id AND d.user_id = v_target.user_id;
    END IF;

    UPDATE app.household_members m
    SET role = p_role,
        style = CASE WHEN m.style = 'study_buddy' AND p_role::text <> 'child' THEN NULL
                     ELSE m.style END
    WHERE m.id = v_target.id;
    INSERT INTO app.audit_events (id, user_id, actor, type, data)
    VALUES (uuidv7(), v_me.user_id, 'user', 'family.role_changed',
            jsonb_build_object('member', v_target.id, 'from', v_target.role, 'to', p_role));
    PERFORM app_private.family_tell(v_target.user_id,
      'family-role:' || v_target.id::text || ':' || uuidv7()::text,
      app_private.member_name(v_me.id) || ' made you '
      || CASE p_role::text WHEN 'co_admin' THEN 'a co-admin' WHEN 'adult' THEN 'an adult'
                           ELSE 'a child' END
      || ' in ' || v_family || ' on Otie.'
      || CASE WHEN p_role::text = 'co_admin'
              THEN ' You can now invite people and run the family''s pages.'
              WHEN v_was_parent
              THEN ' Your own chat and accounts stay yours; the parents'' pages don''t.'
              ELSE '' END);
  END
  $$;
--> statement-breakpoint
