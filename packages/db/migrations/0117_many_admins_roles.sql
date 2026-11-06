-- Role changes (ADR-0035). `adult` was added to app.member_role in 0114; it is used only inside
-- plpgsql bodies here too.
-- Change someone's role (ADR-0035; Shaurya, 2026-11-04: "existing admin and owner can promote
-- anyone like how whatsapp or discord does", and a co-admin may demote another co-admin). Any
-- parent may move a member with an account between co-admin, adult and child; never the owner,
-- and a child becomes an adult before a co-admin (`adult_first`). What only parents have ends on
-- the way out of being one: plan sharing (whoever relied on it is told) and every WhatsApp they
-- linked (ADR-0030, `role_changed`). A child's phone links end when they stop being a child, and
-- a child holds no duty in "who handles what". The person is told in their own chat.
CREATE FUNCTION app_private.set_member_role(p_member uuid, p_role app.member_role)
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
    IF v_target.role = 'child' AND p_role::text = 'co_admin' THEN
      RAISE EXCEPTION 'family: adult_first' USING ERRCODE = 'check_violation';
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

-- Who handles what: adults too, not only parents (ADR-0035; Shaurya, 2026-11-04).
CREATE OR REPLACE FUNCTION app_private.family_duty_set(p_area text, p_user uuid) RETURNS text
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  DECLARE
    v_user uuid := app_private.current_user_id();
    v_household uuid;
  BEGIN
    -- Under the family lock set_member_role holds, so a role change can't overtake the checks
    -- below (review bot on #38): a child never ends up holding an area.
    SELECT m.household_id INTO v_household FROM app.household_members m WHERE m.user_id = v_user;
    IF v_household IS NOT NULL THEN
      PERFORM pg_advisory_xact_lock(hashtextextended('rift.family:' || v_household::text, 0));
    END IF;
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
                     AND m.role IN ('admin', 'co_admin', 'adult')) THEN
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

CREATE OR REPLACE FUNCTION app_private.mail_alert_file(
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
        AND m.role IN ('admin', 'co_admin', 'adult');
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

-- Take the parent's family lock (the one set_member_role holds) and check, under it, that they
-- are still a parent. Linking WhatsApp then can't race a role change (review bot on #38).
CREATE FUNCTION app_private.own_wa_lock_parent(p_user uuid) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  DECLARE v_household uuid;
  BEGIN
    SELECT m.household_id INTO v_household FROM app.household_members m WHERE m.user_id = p_user;
    IF v_household IS NOT NULL THEN
      PERFORM pg_advisory_xact_lock(hashtextextended('rift.family:' || v_household::text, 0));
    END IF;
    SELECT m.household_id INTO v_household FROM app.household_members m
    WHERE m.user_id = p_user AND m.role IN ('admin', 'co_admin');
    IF NOT FOUND THEN
      RAISE EXCEPTION 'own_wa: not_allowed' USING ERRCODE = 'insufficient_privilege';
    END IF;
    RETURN v_household;
  END
  $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_private.own_wa_lock_parent(uuid) FROM PUBLIC;
--> statement-breakpoint

-- A new link, under the same lock: the parent and (for a child's phone) the child are checked
-- where a role change can't overtake them. Otherwise as 0103.
CREATE OR REPLACE FUNCTION app_private.own_wa_request_link(p_method text, p_whose text, p_child uuid,
                                                           p_label text, p_number text) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  DECLARE
    v_me uuid := app_private.own_wa_parent();
    v_household uuid;
    v_label text := nullif(btrim(p_label), '');
    v_number text;
    v_link uuid := uuidv7();
  BEGIN
    IF p_method IS NULL OR p_method NOT IN ('qr', 'code') THEN
      RAISE EXCEPTION 'own_wa: bad_method' USING ERRCODE = 'invalid_parameter_value';
    END IF;
    IF p_whose IS NULL OR p_whose NOT IN ('mine', 'child', 'other') THEN
      RAISE EXCEPTION 'own_wa: bad_whose' USING ERRCODE = 'invalid_parameter_value';
    END IF;
    IF char_length(v_label) > 40 THEN
      RAISE EXCEPTION 'own_wa: bad_label' USING ERRCODE = 'invalid_parameter_value';
    END IF;
    v_number := app_private.own_wa_pairing_number(p_method, p_number);
    v_household := app_private.own_wa_lock_parent(v_me);
    IF (p_whose = 'child') IS DISTINCT FROM (p_child IS NOT NULL) OR (p_child IS NOT NULL AND NOT EXISTS (
      SELECT 1 FROM app.household_members m
      WHERE m.id = p_child AND m.household_id = v_household AND m.role IN ('child', 'child_profile')
    )) THEN
      RAISE EXCEPTION 'own_wa: unknown_child' USING ERRCODE = 'invalid_parameter_value';
    END IF;
    INSERT INTO app.own_wa_links (id, user_id, whose, child_member_id, household_id, label,
                                  session_id, status, method, pairing_number, requested_at)
      VALUES (v_link, v_me, p_whose, p_child, v_household, v_label, uuidv7(), 'pairing',
              p_method, v_number, now());
    RETURN v_link;
  END
  $$;
--> statement-breakpoint

-- Relinking a child's phone needs them to still be a child (review bot on #38): a child who
-- grew up had their phone's links end as `role_changed`, and linking it again would show their
-- groups to every parent. Otherwise as 0103.
CREATE OR REPLACE FUNCTION app_private.own_wa_relink(p_link uuid, p_method text, p_number text) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  DECLARE
    v_me uuid := app_private.own_wa_parent();
    v_l app.own_wa_links%ROWTYPE;
    v_number text;
  BEGIN
    IF p_method IS NULL OR p_method NOT IN ('qr', 'code') THEN
      RAISE EXCEPTION 'own_wa: bad_method' USING ERRCODE = 'invalid_parameter_value';
    END IF;
    v_number := app_private.own_wa_pairing_number(p_method, p_number);
    -- Under the family lock set_member_role takes, so a role change can't slip in between the
    -- checks below and the link going live (review bot on #38). Family, then links: its order.
    PERFORM app_private.own_wa_lock_parent(v_me);
    SELECT * INTO v_l FROM app.own_wa_links l WHERE l.id = p_link AND l.user_id = v_me FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'own_wa: unknown_link' USING ERRCODE = 'invalid_parameter_value';
    END IF;
    IF v_l.whose = 'child' AND NOT EXISTS (
      SELECT 1 FROM app.household_members c JOIN app.household_members me
        ON me.household_id = c.household_id AND me.user_id = v_me
      WHERE c.id = v_l.child_member_id AND c.household_id = v_l.household_id
        AND c.role IN ('child', 'child_profile')
    ) THEN
      RAISE EXCEPTION 'own_wa: unknown_child' USING ERRCODE = 'invalid_parameter_value';
    END IF;
    PERFORM app_private.own_wa_end_link(p_link, 'unlinked');
    UPDATE app.own_wa_links l
      SET session_id = uuidv7(), status = 'pairing', method = p_method, pairing_number = v_number,
          requested_at = now(), linked_at = NULL, ended_at = NULL, end_reason = NULL,
          pairing_qr = NULL, pairing_code = NULL, pairing_expires_at = NULL, auth_key = NULL,
          account_hash = NULL
      WHERE l.id = p_link;
    RETURN p_link;
  END
  $$;
--> statement-breakpoint

-- Plan sharing turned on, under the family lock (review bot on #38): a demotion and a share
-- landing together can't leave a non-parent's plan shared. The UPDATE already holds the plan's
-- row here, and set_member_role takes the family lock before plan rows, so this only tries the
-- lock: while a role change runs, the share fails (`family: busy`, try again) instead of
-- deadlocking. Only when sharing starts or moves: the trigger fires on every update, and a plan
-- that stays shared (a turn marking it signed out or rate-limited) mustn't fail on a busy family
-- (review bot on #38). Otherwise as 0043.
CREATE OR REPLACE FUNCTION app_private.check_plan_sharing() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  BEGIN
    IF NEW.shared_with_household AND NEW.household_id IS NOT NULL THEN
      IF (TG_OP = 'INSERT' OR NOT OLD.shared_with_household
          OR OLD.owner_user_id IS DISTINCT FROM NEW.owner_user_id
          OR OLD.household_id IS DISTINCT FROM NEW.household_id)
        AND NOT pg_try_advisory_xact_lock(hashtextextended('rift.family:' || NEW.household_id::text, 0)) THEN
        RAISE EXCEPTION 'family: busy' USING ERRCODE = 'lock_not_available';
      END IF;
      IF NOT EXISTS (
        SELECT 1 FROM app.household_members m
        WHERE m.user_id = NEW.owner_user_id AND m.household_id = NEW.household_id
          AND m.role IN ('admin', 'co_admin')
      ) THEN
        RAISE EXCEPTION 'plan sharing: only a parent who runs the family can share a plan'
          USING ERRCODE = 'check_violation';
      END IF;
    END IF;
    RETURN NEW;
  END
  $$;
--> statement-breakpoint

-- Toolhost, before each booking-browser step (ADR-0033): this person may still browse, i.e. is
-- still a parent of an open family. A parent demoted mid-session loses the browser at their next
-- step (review bot on #38), not at the 30-minute cap.
CREATE FUNCTION app_private.browse_session_allowed(p_user uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
    SELECT EXISTS (
      SELECT 1 FROM app.household_members m
      WHERE m.user_id = p_user AND m.role IN ('admin', 'co_admin')
        AND app_private.household_open(m.household_id))
  $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_private.browse_session_allowed(uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_private.browse_session_allowed(uuid) TO rift_app;
--> statement-breakpoint

REVOKE ALL ON FUNCTION
  app_private.set_member_role(uuid, app.member_role)
  FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION
  app_private.set_member_role(uuid, app.member_role)
  TO rift_app;
