-- The family Vault and agent-browser tasks (ADR-0017, ADR-0018 as built for the Otie MVP). Every
-- table is system-only: RLS forced, no policies, no table grants. Each caller reaches them only
-- through these functions:
--   portal (current user):  vault_items_mine, vault_state_mine, vault_set_paused, vault_set_use_by,
--                           vault_remove_item, vault_activity_mine, vault_check_view,
--                           school_portal_state, school_portal_items_for
--   vault service:          vault_store_item (current user, from its signed form token),
--                           vault_fill (system, from a runner's signed task token)
--   toolhost (current user): vault_logins_for_model, vault_read_target, vault_request_read,
--                           browser_task_view
--   worker (system):        browser_claim_tasks, browser_task_lease, browser_task_open_check,
--                           browser_task_check_passed, browser_task_finish, browser_tasks_lost,
--                           browser_task_box_gone
-- Only a parent (admin or co-admin) manages or uses logins; children never do (ADR-0021). No
-- function returns a secret except `vault_fill`, which returns the envelope that only the vault
-- service can open.
ALTER TABLE app.vault_items FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE app.vault_households FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE app.vault_activity FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE app.vault_form_uses FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE app.browser_tasks FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE app.vault_checks FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE app.school_portal_items FORCE ROW LEVEL SECURITY;
--> statement-breakpoint

-- The current user as a parent of their family, or `vault: not_allowed`.
CREATE FUNCTION app_private.vault_parent() RETURNS app.household_members
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  DECLARE v_me app.household_members%ROWTYPE;
  BEGIN
    SELECT * INTO v_me FROM app.household_members m
    WHERE m.user_id = app_private.current_user_id() AND m.role IN ('admin', 'co_admin');
    IF NOT FOUND THEN
      RAISE EXCEPTION 'vault: not_allowed' USING ERRCODE = 'insufficient_privilege';
    END IF;
    RETURN v_me;
  END
  $$;
--> statement-breakpoint

-- Whether `p_user` may see and have Otie use this login: a parent of its family, and either the
-- login is for both parents or they added it.
CREATE FUNCTION app_private.vault_may_use(p_item app.vault_items, p_user uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
    SELECT EXISTS (
      SELECT 1 FROM app.household_members m
      WHERE m.user_id = p_user AND m.household_id = p_item.household_id
        AND m.role IN ('admin', 'co_admin'))
      AND (p_item.use_by = 'parents' OR p_item.added_by = p_user)
  $$;
--> statement-breakpoint

CREATE FUNCTION app_private.vault_member_name(p_member uuid) RETURNS text
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
    SELECT coalesce(m.display_name, u.display_name, '')
    FROM app.household_members m LEFT JOIN app.users u ON u.id = m.user_id
    WHERE m.id = p_member
  $$;
--> statement-breakpoint

CREATE FUNCTION app_private.vault_log(
  p_item app.vault_items, p_actor uuid, p_action text, p_result text, p_task uuid
) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  BEGIN
    INSERT INTO app.vault_activity (id, household_id, item_id, item_label, member_id,
                                    actor_user_id, private_to, action, result, task_id)
    VALUES (uuidv7(), p_item.household_id, p_item.id, p_item.label, p_item.member_id, p_actor,
            CASE WHEN p_item.use_by = 'me' THEN p_item.added_by END, p_action, p_result, p_task)
    ON CONFLICT (task_id) DO NOTHING;
  END
  $$;
--> statement-breakpoint

-- The private WhatsApp chat of a user (where Otie may write: they have messaged Otie, ADR-0002).
CREATE FUNCTION app_private.vault_private_chat(p_user uuid) RETURNS uuid
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
    SELECT c.id FROM app.conversations c
    WHERE c.user_id = p_user AND c.group_id IS NULL AND c.channel = 'whatsapp'
    ORDER BY c.last_message_at DESC NULLS LAST LIMIT 1
  $$;
--> statement-breakpoint

-- Portal: the logins the current parent may see, with whose they are and their state. An open
-- login check is linked only for the parent who must do it.
CREATE FUNCTION app_private.vault_items_mine()
  RETURNS TABLE (id uuid, member_id uuid, member_name text, member_role app.member_role,
                 platform text, origin text, label text, username_hint text, has_secret boolean,
                 use_by text, may_do text[], check_state text, open_check_id uuid,
                 added_by_me boolean, last_used_at timestamptz, last_read_ok_at timestamptz,
                 created_at timestamptz)
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  #variable_conflict use_column
  DECLARE v_me app.household_members%ROWTYPE := app_private.vault_parent();
  BEGIN
    RETURN QUERY
      SELECT i.id, i.member_id, app_private.vault_member_name(i.member_id), m.role, i.platform,
             i.origin, i.label, i.username_hint, i.secret_envelope IS NOT NULL, i.use_by,
             i.may_do, i.check_state,
             (SELECT c.id FROM app.vault_checks c
               WHERE c.item_id = i.id AND c.state = 'waiting' AND c.expires_at > now()
                 AND c.user_id = v_me.user_id
               ORDER BY c.created_at DESC LIMIT 1),
             i.added_by IS NOT DISTINCT FROM v_me.user_id, i.last_used_at, i.last_read_ok_at,
             i.created_at
      FROM app.vault_items i JOIN app.household_members m ON m.id = i.member_id
      WHERE i.household_id = v_me.household_id AND app_private.vault_may_use(i, v_me.user_id)
      ORDER BY m.joined_at, i.created_at;
  END
  $$;
--> statement-breakpoint

-- Portal: whether the family's Vault is paused.
CREATE FUNCTION app_private.vault_state_mine()
  RETURNS TABLE (paused_at timestamptz, paused_by_me boolean)
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  DECLARE
    v_me app.household_members%ROWTYPE := app_private.vault_parent();
    v_row app.vault_households%ROWTYPE;
  BEGIN
    SELECT * INTO v_row FROM app.vault_households h WHERE h.household_id = v_me.household_id;
    RETURN QUERY SELECT v_row.paused_at, v_row.paused_by IS NOT DISTINCT FROM v_me.user_id
                        AND v_row.paused_at IS NOT NULL;
  END
  $$;
--> statement-breakpoint

-- Portal: "Pause all" (or resume). While paused every fill fails closed (`vault_fill`).
CREATE FUNCTION app_private.vault_set_paused(p_paused boolean) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  DECLARE v_me app.household_members%ROWTYPE := app_private.vault_parent();
  BEGIN
    INSERT INTO app.vault_households (household_id, paused_at, paused_by)
    VALUES (v_me.household_id, CASE WHEN p_paused THEN now() END,
            CASE WHEN p_paused THEN v_me.user_id END)
    ON CONFLICT (household_id) DO UPDATE SET
      paused_at = CASE WHEN p_paused THEN coalesce(app.vault_households.paused_at, now()) END,
      paused_by = CASE WHEN p_paused THEN coalesce(app.vault_households.paused_by, v_me.user_id) END;
    INSERT INTO app.vault_activity (id, household_id, actor_user_id, action, result)
    VALUES (uuidv7(), v_me.household_id, v_me.user_id,
            CASE WHEN p_paused THEN 'paused' ELSE 'resumed' END, 'ok');
  END
  $$;
--> statement-breakpoint

-- Portal: who may have Otie use a login. Only the parent who added it changes this.
CREATE FUNCTION app_private.vault_set_use_by(p_item uuid, p_use_by text) RETURNS boolean
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  DECLARE
    v_me app.household_members%ROWTYPE := app_private.vault_parent();
    v_item app.vault_items%ROWTYPE;
  BEGIN
    IF p_use_by NOT IN ('parents', 'me') THEN
      RAISE EXCEPTION 'vault: bad_use_by' USING ERRCODE = 'check_violation';
    END IF;
    UPDATE app.vault_items i SET use_by = p_use_by, updated_at = now()
    WHERE i.id = p_item AND i.household_id = v_me.household_id AND i.added_by = v_me.user_id
    RETURNING * INTO v_item;
    IF NOT FOUND THEN
      RETURN false;
    END IF;
    PERFORM app_private.vault_log(v_item, v_me.user_id, 'use_by_changed', 'ok', NULL);
    RETURN true;
  END
  $$;
--> statement-breakpoint

-- Portal: remove a login for good (the envelope is deleted; its tasks, checks and read data go
-- with it). The activity log keeps the removal.
CREATE FUNCTION app_private.vault_remove_item(p_item uuid) RETURNS boolean
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  DECLARE
    v_me app.household_members%ROWTYPE := app_private.vault_parent();
    v_item app.vault_items%ROWTYPE;
  BEGIN
    SELECT * INTO v_item FROM app.vault_items i
    WHERE i.id = p_item AND i.household_id = v_me.household_id FOR UPDATE;
    IF NOT FOUND OR NOT app_private.vault_may_use(v_item, v_me.user_id) THEN
      RETURN false;
    END IF;
    PERFORM app_private.vault_log(v_item, v_me.user_id, 'removed', 'ok', NULL);
    DELETE FROM app.vault_items WHERE id = v_item.id;
    RETURN true;
  END
  $$;
--> statement-breakpoint

-- Portal: the activity log, newest first.
CREATE FUNCTION app_private.vault_activity_mine(p_limit integer)
  RETURNS TABLE (id uuid, at timestamptz, action text, result text, item_label text,
                 member_name text, actor_is_me boolean, actor_name text)
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  #variable_conflict use_column
  DECLARE v_me app.household_members%ROWTYPE := app_private.vault_parent();
  BEGIN
    RETURN QUERY
      SELECT a.id, a.at, a.action, a.result, a.item_label,
             CASE WHEN a.member_id IS NULL THEN NULL
                  ELSE app_private.vault_member_name(a.member_id) END,
             a.actor_user_id IS NOT DISTINCT FROM v_me.user_id, u.display_name
      FROM app.vault_activity a LEFT JOIN app.users u ON u.id = a.actor_user_id
      WHERE a.household_id = v_me.household_id
        AND (a.private_to IS NULL OR a.private_to = v_me.user_id)
      ORDER BY a.at DESC, a.id DESC
      LIMIT least(greatest(p_limit, 1), 200);
  END
  $$;
--> statement-breakpoint

-- Portal: a login check (/vault/check/:id), only for the parent who must do it.
CREATE FUNCTION app_private.vault_check_view(p_check uuid)
  RETURNS TABLE (id uuid, kind text, state text, origin text, label text, platform text,
                 member_name text, task_state text, created_at timestamptz,
                 expires_at timestamptz, done_at timestamptz, task_id uuid)
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  #variable_conflict use_column
  BEGIN
    RETURN QUERY
      SELECT c.id, c.kind,
             CASE WHEN c.state = 'waiting' AND c.expires_at <= now() THEN 'expired'
                  ELSE c.state END,
             i.origin, i.label, i.platform, app_private.vault_member_name(i.member_id), t.state,
             c.created_at, c.expires_at, c.done_at, c.task_id
      FROM app.vault_checks c
      JOIN app.vault_items i ON i.id = c.item_id
      JOIN app.browser_tasks t ON t.id = c.task_id
      WHERE c.id = p_check AND c.user_id = app_private.current_user_id();
  END
  $$;
--> statement-breakpoint

-- Whether the current user may see a child's School page: a parent of the family, or the child.
CREATE FUNCTION app_private.school_portal_may_see(p_child uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
    SELECT EXISTS (
      SELECT 1 FROM app.household_members c
      JOIN app.household_members me ON me.household_id = c.household_id
      WHERE c.id = p_child AND me.user_id = app_private.current_user_id()
        AND (me.role IN ('admin', 'co_admin') OR me.id = c.id))
  $$;
--> statement-breakpoint

-- School page: the portal logins behind a child's page and their state ("needs a login check"
-- keeps the last data). The check link only for the parent who must do it.
CREATE FUNCTION app_private.school_portal_state(p_child uuid)
  RETURNS TABLE (item_id uuid, platform text, label text, check_state text,
                 last_read_ok_at timestamptz, open_check_id uuid)
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  #variable_conflict use_column
  BEGIN
    IF NOT app_private.school_portal_may_see(p_child) THEN
      RETURN;
    END IF;
    RETURN QUERY
      SELECT i.id, i.platform, i.label, i.check_state, i.last_read_ok_at,
             (SELECT c.id FROM app.vault_checks c
               WHERE c.item_id = i.id AND c.state = 'waiting' AND c.expires_at > now()
                 AND c.user_id = app_private.current_user_id()
               ORDER BY c.created_at DESC LIMIT 1)
      FROM app.vault_items i
      WHERE i.member_id = p_child
      ORDER BY i.created_at;
  END
  $$;
--> statement-breakpoint

-- School page: the last items read from the child's portals.
CREATE FUNCTION app_private.school_portal_items_for(p_child uuid)
  RETURNS TABLE (id uuid, kind text, title text, subject text, due_at timestamptz, status text,
                 grade text, source_label text, seen_at timestamptz)
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  #variable_conflict use_column
  BEGIN
    IF NOT app_private.school_portal_may_see(p_child) THEN
      RETURN;
    END IF;
    RETURN QUERY
      SELECT s.id, s.kind, s.title, s.subject, s.due_at, s.status, s.grade, s.source_label,
             s.seen_at
      FROM app.school_portal_items s
      WHERE s.child_member_id = p_child AND s.removed_at IS NULL
      ORDER BY s.due_at NULLS LAST, s.title;
  END
  $$;
--> statement-breakpoint

-- Vault service, as the parent who opened the form (its signed token): store a new login or
-- replace one. The token's nonce is single use. Rules: the member is in the parent's family; a
-- school login (MIMS) is a child's; Parents Gateway is the parent's own (Singpass, nothing typed);
-- another portal is a child's or the parent's own. Returns `added` or `replaced`.
CREATE FUNCTION app_private.vault_store_item(
  p_id uuid, p_nonce text, p_household uuid, p_member uuid, p_platform text, p_origin text,
  p_label text, p_hint text, p_envelope text, p_use_by text
) RETURNS text
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  DECLARE
    v_me app.household_members%ROWTYPE := app_private.vault_parent();
    v_member app.household_members%ROWTYPE;
    v_item app.vault_items%ROWTYPE;
  BEGIN
    INSERT INTO app.vault_form_uses (nonce) VALUES (p_nonce) ON CONFLICT DO NOTHING;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'vault: token_used' USING ERRCODE = 'unique_violation';
    END IF;
    IF p_household IS DISTINCT FROM v_me.household_id THEN
      RAISE EXCEPTION 'vault: not_allowed' USING ERRCODE = 'insufficient_privilege';
    END IF;
    SELECT * INTO v_member FROM app.household_members m
    WHERE m.id = p_member AND m.household_id = v_me.household_id;
    IF NOT FOUND
       OR (p_platform = 'mims' AND v_member.role NOT IN ('child', 'child_profile'))
       OR (p_platform = 'parents_gateway' AND v_member.id <> v_me.id)
       OR (p_platform = 'other' AND v_member.role NOT IN ('child', 'child_profile')
           AND v_member.id <> v_me.id) THEN
      RAISE EXCEPTION 'vault: bad_member' USING ERRCODE = 'check_violation';
    END IF;
    IF (p_platform = 'parents_gateway') <> (p_envelope IS NULL) THEN
      RAISE EXCEPTION 'vault: bad_secret' USING ERRCODE = 'check_violation';
    END IF;
    SELECT * INTO v_item FROM app.vault_items i WHERE i.id = p_id FOR UPDATE;
    IF FOUND THEN
      IF v_item.household_id <> v_me.household_id OR v_item.member_id <> p_member
         OR v_item.platform <> p_platform OR v_item.origin <> p_origin
         OR NOT app_private.vault_may_use(v_item, v_me.user_id) THEN
        RAISE EXCEPTION 'vault: not_allowed' USING ERRCODE = 'insufficient_privilege';
      END IF;
      UPDATE app.vault_items SET secret_envelope = p_envelope, username_hint = p_hint,
        check_state = NULL, updated_at = now()
      WHERE id = v_item.id RETURNING * INTO v_item;
      PERFORM app_private.vault_log(v_item, v_me.user_id, 'replaced', 'ok', NULL);
      RETURN 'replaced';
    END IF;
    BEGIN
      INSERT INTO app.vault_items (id, household_id, member_id, platform, origin, label,
                                   username_hint, secret_envelope, added_by, use_by)
      VALUES (p_id, v_me.household_id, p_member, p_platform, p_origin, p_label, p_hint,
              p_envelope, v_me.user_id, coalesce(p_use_by, 'parents'))
      RETURNING * INTO v_item;
    EXCEPTION WHEN unique_violation THEN
      RAISE EXCEPTION 'vault: duplicate' USING ERRCODE = 'unique_violation';
    END;
    PERFORM app_private.vault_log(v_item, v_me.user_id, 'added', 'ok', NULL);
    RETURN 'added';
  END
  $$;
--> statement-breakpoint

-- Vault service, for a runner's signed task token: the envelope of the task's login, only while
-- the task is live, for exactly the login's origin, while the family's Vault is not paused and
-- the parent who asked may still use it. Anything else is a refusal (no envelope). The first
-- fill of a task is the "use" in the activity log.
CREATE FUNCTION app_private.vault_fill(p_task uuid, p_item uuid, p_origin text)
  RETURNS TABLE (household_id uuid, envelope text, refusal text)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  DECLARE
    v_task app.browser_tasks%ROWTYPE;
    v_item app.vault_items%ROWTYPE;
  BEGIN
    SELECT * INTO v_task FROM app.browser_tasks t WHERE t.id = p_task;
    IF NOT FOUND OR v_task.item_id <> p_item OR v_task.state NOT IN ('running', 'waiting_check')
       OR v_task.lease_until IS NULL OR v_task.lease_until <= now() THEN
      RETURN QUERY SELECT NULL::uuid, NULL::text, 'task'::text;
      RETURN;
    END IF;
    SELECT * INTO v_item FROM app.vault_items i WHERE i.id = p_item;
    IF NOT FOUND OR v_item.origin <> p_origin THEN
      RETURN QUERY SELECT NULL::uuid, NULL::text, 'origin'::text;
      RETURN;
    END IF;
    IF EXISTS (SELECT 1 FROM app.vault_households h
               WHERE h.household_id = v_item.household_id AND h.paused_at IS NOT NULL) THEN
      PERFORM app_private.vault_log(v_item, v_task.requested_by, 'used', 'refused', v_task.id);
      RETURN QUERY SELECT NULL::uuid, NULL::text, 'paused'::text;
      RETURN;
    END IF;
    IF NOT app_private.vault_may_use(v_item, v_task.requested_by)
       OR NOT app_private.household_open(v_item.household_id) THEN
      RETURN QUERY SELECT NULL::uuid, NULL::text, 'not_allowed'::text;
      RETURN;
    END IF;
    IF v_item.secret_envelope IS NULL THEN
      RETURN QUERY SELECT NULL::uuid, NULL::text, 'no_secret'::text;
      RETURN;
    END IF;
    UPDATE app.vault_items SET last_used_at = now() WHERE id = v_item.id;
    PERFORM app_private.vault_log(v_item, v_task.requested_by, 'used', 'started', v_task.id);
    RETURN QUERY SELECT v_item.household_id, v_item.secret_envelope, NULL::text;
  END
  $$;
--> statement-breakpoint

-- Toolhost: what the model may know about the logins (names only, never a username or secret).
CREATE FUNCTION app_private.vault_logins_for_model()
  RETURNS TABLE (member_name text, platform text, label text, check_state text,
                 last_read_ok_at timestamptz)
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  #variable_conflict use_column
  DECLARE v_me app.household_members%ROWTYPE := app_private.vault_parent();
  BEGIN
    RETURN QUERY
      SELECT app_private.vault_member_name(i.member_id), i.platform, i.label, i.check_state,
             i.last_read_ok_at
      FROM app.vault_items i
      WHERE i.household_id = v_me.household_id AND app_private.vault_may_use(i, v_me.user_id)
      ORDER BY i.created_at;
  END
  $$;
--> statement-breakpoint

-- Toolhost (prepare): the login a read would use, by the member's name and the platform.
CREATE FUNCTION app_private.vault_read_target(p_member_name text, p_platform text)
  RETURNS TABLE (item_id uuid, member_id uuid, member_name text, origin text, label text,
                 has_secret boolean)
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  #variable_conflict use_column
  DECLARE v_me app.household_members%ROWTYPE := app_private.vault_parent();
  BEGIN
    RETURN QUERY
      SELECT i.id, i.member_id, app_private.vault_member_name(i.member_id), i.origin, i.label,
             i.secret_envelope IS NOT NULL
      FROM app.vault_items i
      WHERE i.household_id = v_me.household_id AND i.platform = p_platform
        AND app_private.vault_may_use(i, v_me.user_id)
        AND lower(app_private.vault_member_name(i.member_id)) = lower(btrim(p_member_name))
      ORDER BY i.created_at;
  END
  $$;
--> statement-breakpoint

-- Toolhost (after the policy allowed `vault.use`): queue a read with this login. An active task
-- for the same login is reused. Refuses while paused.
CREATE FUNCTION app_private.vault_request_read(p_item uuid, p_task uuid) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  DECLARE
    v_me app.household_members%ROWTYPE := app_private.vault_parent();
    v_item app.vault_items%ROWTYPE;
    v_task uuid;
  BEGIN
    SELECT * INTO v_item FROM app.vault_items i
    WHERE i.id = p_item AND i.household_id = v_me.household_id FOR UPDATE;
    IF NOT FOUND OR NOT app_private.vault_may_use(v_item, v_me.user_id) THEN
      RAISE EXCEPTION 'vault: not_allowed' USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF v_item.secret_envelope IS NULL THEN
      RAISE EXCEPTION 'vault: no_secret' USING ERRCODE = 'check_violation';
    END IF;
    IF EXISTS (SELECT 1 FROM app.vault_households h
               WHERE h.household_id = v_item.household_id AND h.paused_at IS NOT NULL) THEN
      RAISE EXCEPTION 'vault: paused' USING ERRCODE = 'insufficient_privilege';
    END IF;
    -- A closed family is never woken (ADR-0021 as built, `household_open`).
    IF NOT app_private.household_open(v_item.household_id) THEN
      RAISE EXCEPTION 'vault: closed' USING ERRCODE = 'insufficient_privilege';
    END IF;
    -- A read nobody started within 15 minutes (no browser worker) ends, so a new one can start.
    UPDATE app.browser_tasks SET state = 'failed', result = 'not_started', finished_at = now(),
      updated_at = now()
    WHERE item_id = v_item.id AND state = 'queued' AND created_at < now() - interval '15 minutes';
    SELECT t.id INTO v_task FROM app.browser_tasks t
    WHERE t.item_id = v_item.id AND t.state IN ('queued', 'running', 'waiting_check')
    ORDER BY t.created_at DESC LIMIT 1;
    IF v_task IS NOT NULL THEN
      RETURN v_task;
    END IF;
    INSERT INTO app.browser_tasks (id, household_id, item_id, requested_by)
    VALUES (p_task, v_item.household_id, v_item.id, v_me.user_id);
    RETURN p_task;
  END
  $$;
--> statement-breakpoint

-- Toolhost: a task the current user asked for, and its read items once done.
CREATE FUNCTION app_private.browser_task_view(p_task uuid)
  RETURNS TABLE (state text, result text, check_id uuid, member_id uuid)
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  #variable_conflict use_column
  BEGIN
    RETURN QUERY
      SELECT t.state, t.result,
             (SELECT c.id FROM app.vault_checks c WHERE c.task_id = t.id),
             i.member_id
      FROM app.browser_tasks t JOIN app.vault_items i ON i.id = t.item_id
      WHERE t.id = p_task AND t.requested_by = app_private.current_user_id();
  END
  $$;
--> statement-breakpoint

-- Worker: claim queued tasks (with a lease). Live tasks whose lease ran out are failed (`lost`);
-- their browser VMs are cleaned up through `browser_tasks_lost`.
CREATE FUNCTION app_private.browser_claim_tasks(p_limit integer, p_lease interval)
  RETURNS TABLE (task_id uuid, household_id uuid, item_id uuid, platform text, origin text,
                 label text, member_id uuid, member_name text, requested_by uuid)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  #variable_conflict use_column
  BEGIN
    UPDATE app.browser_tasks t SET state = 'failed', result = 'lost', finished_at = now(),
      updated_at = now()
    WHERE t.state IN ('running', 'waiting_check') AND t.lease_until <= now();
    UPDATE app.browser_tasks t SET state = 'failed', result = 'closed', finished_at = now(),
      updated_at = now()
    WHERE t.state = 'queued' AND NOT app_private.household_open(t.household_id);
    RETURN QUERY
      WITH picked AS (
        SELECT t.id FROM app.browser_tasks t
        WHERE t.state = 'queued' AND app_private.household_open(t.household_id)
        ORDER BY t.created_at
        LIMIT least(greatest(p_limit, 1), 20)
        FOR UPDATE SKIP LOCKED
      ), claimed AS (
        UPDATE app.browser_tasks t SET state = 'running', started_at = now(),
          lease_until = now() + p_lease, updated_at = now()
        FROM picked WHERE t.id = picked.id
        RETURNING t.*
      )
      SELECT c.id, c.household_id, c.item_id, i.platform, i.origin, i.label, i.member_id,
             app_private.vault_member_name(i.member_id), c.requested_by
      FROM claimed c JOIN app.vault_items i ON i.id = c.item_id;
  END
  $$;
--> statement-breakpoint

-- Worker: extend a live task's lease and record its browser VM. False once the task is over.
CREATE FUNCTION app_private.browser_task_lease(p_task uuid, p_lease interval, p_box_ref text)
  RETURNS boolean
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  BEGIN
    UPDATE app.browser_tasks SET lease_until = now() + p_lease,
      box_ref = coalesce(p_box_ref, box_ref), updated_at = now()
    WHERE id = p_task AND state IN ('running', 'waiting_check');
    RETURN FOUND;
  END
  $$;
--> statement-breakpoint

-- Worker (Flow E1 step 1): the portal asks for a login check. The parent who saved the login (or,
-- if they left or have no chat with Otie, the one who asked) gets a message in their own chat with the check link; the
-- page shows "needs a login check". The gateway's reply-first rule still decides delivery.
CREATE FUNCTION app_private.browser_task_open_check(
  p_task uuid, p_check uuid, p_kind text, p_ttl interval, p_outbox uuid, p_payload jsonb
) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  DECLARE
    v_task app.browser_tasks%ROWTYPE;
    v_item app.vault_items%ROWTYPE;
    v_to uuid;
    v_chat uuid;
  BEGIN
    SELECT * INTO v_task FROM app.browser_tasks t
    WHERE t.id = p_task AND t.state IN ('running', 'waiting_check') FOR UPDATE;
    IF NOT FOUND THEN
      RETURN NULL;
    END IF;
    SELECT * INTO v_item FROM app.vault_items i WHERE i.id = v_task.item_id;
    v_to := CASE WHEN v_item.added_by IS NOT NULL AND
                      app_private.vault_may_use(v_item, v_item.added_by)
                 THEN v_item.added_by ELSE v_task.requested_by END;
    -- The saver has no chat with Otie yet (it never messages first): the parent who asked does it.
    IF app_private.vault_private_chat(v_to) IS NULL THEN
      v_to := v_task.requested_by;
    END IF;
    INSERT INTO app.vault_checks (id, task_id, item_id, user_id, kind, expires_at)
    VALUES (p_check, v_task.id, v_item.id, v_to, p_kind, now() + p_ttl)
    ON CONFLICT (task_id) DO NOTHING;
    UPDATE app.browser_tasks SET state = 'waiting_check', updated_at = now() WHERE id = v_task.id;
    UPDATE app.vault_items SET check_state = 'needs_check', updated_at = now() WHERE id = v_item.id;
    v_chat := app_private.vault_private_chat(v_to);
    IF v_chat IS NOT NULL THEN
      INSERT INTO app.outbox_messages (id, user_id, conversation_id, idempotency_key, payload)
      VALUES (p_outbox, v_to, v_chat, 'vault-check:' || v_task.id::text, p_payload)
      ON CONFLICT (idempotency_key) DO NOTHING;
    END IF;
    RETURN (SELECT c.id FROM app.vault_checks c WHERE c.task_id = v_task.id);
  END
  $$;
--> statement-breakpoint

-- Worker (Flow E1 step 3): the portal moved on after the check; the run continues.
CREATE FUNCTION app_private.browser_task_check_passed(p_task uuid) RETURNS boolean
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  DECLARE v_item uuid;
  BEGIN
    UPDATE app.vault_checks SET state = 'done', done_at = now()
    WHERE task_id = p_task AND state = 'waiting';
    UPDATE app.browser_tasks SET state = 'running', updated_at = now()
    WHERE id = p_task AND state = 'waiting_check' RETURNING item_id INTO v_item;
    IF v_item IS NULL THEN
      RETURN false;
    END IF;
    UPDATE app.vault_items SET check_state = NULL, updated_at = now() WHERE id = v_item;
    RETURN true;
  END
  $$;
--> statement-breakpoint

-- Worker: a task ended. `done` stores the read (the snapshot replaces the last one: items not
-- seen are marked removed); `needs_check` (the check timed out) keeps the last data and the
-- "needs a login check" state; `failed` keeps everything as it was. The use in the activity log
-- gets its result, and the person who asked gets the code-rendered message in their own chat.
CREATE FUNCTION app_private.browser_task_finish(
  p_task uuid, p_state text, p_result text, p_items jsonb, p_outbox uuid, p_payload jsonb
) RETURNS boolean
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  DECLARE
    v_task app.browser_tasks%ROWTYPE;
    v_item app.vault_items%ROWTYPE;
    v_chat uuid;
    v_now timestamptz := now();
  BEGIN
    IF p_state NOT IN ('done', 'needs_check', 'failed') THEN
      RAISE EXCEPTION 'vault: bad_state' USING ERRCODE = 'check_violation';
    END IF;
    SELECT * INTO v_task FROM app.browser_tasks t
    WHERE t.id = p_task AND t.state IN ('running', 'waiting_check') FOR UPDATE;
    IF NOT FOUND THEN
      RETURN false;
    END IF;
    SELECT * INTO v_item FROM app.vault_items i WHERE i.id = v_task.item_id FOR UPDATE;
    UPDATE app.browser_tasks SET state = p_state, result = p_result, finished_at = v_now,
      lease_until = NULL, updated_at = v_now
    WHERE id = v_task.id;
    IF p_state = 'done' THEN
      INSERT INTO app.school_portal_items AS s (id, household_id, child_member_id, item_id, kind,
        title, subject, due_at, status, grade, source_label, external_id, seen_at)
      SELECT uuidv7(), v_item.household_id, v_item.member_id, v_item.id, x.kind,
             left(x.title, 200), left(x.subject, 80), x.due_at, x.status, left(x.grade, 40),
             left(x.source_label, 60), left(x.external_id, 200), v_now
      FROM jsonb_to_recordset(coalesce(p_items, '[]'::jsonb)) AS x(
        kind text, title text, subject text, due_at timestamptz, status text, grade text,
        source_label text, external_id text)
      ON CONFLICT (item_id, external_id) DO UPDATE SET
        kind = excluded.kind, title = excluded.title, subject = excluded.subject,
        due_at = excluded.due_at, status = excluded.status, grade = excluded.grade,
        source_label = excluded.source_label, seen_at = v_now, removed_at = NULL;
      UPDATE app.school_portal_items SET removed_at = v_now
      WHERE item_id = v_item.id AND seen_at < v_now AND removed_at IS NULL;
      UPDATE app.vault_checks SET state = 'done', done_at = v_now
      WHERE task_id = v_task.id AND state = 'waiting';
      UPDATE app.vault_items SET last_read_ok_at = v_now, check_state = NULL, updated_at = v_now
      WHERE id = v_item.id;
    ELSE
      UPDATE app.vault_checks SET state = 'expired'
      WHERE task_id = v_task.id AND state = 'waiting';
      IF p_state = 'needs_check' THEN
        UPDATE app.vault_items SET check_state = 'needs_check', updated_at = v_now
        WHERE id = v_item.id;
      END IF;
    END IF;
    UPDATE app.vault_activity SET
      result = CASE p_state WHEN 'done' THEN 'ok' WHEN 'needs_check' THEN 'needs_check'
                            ELSE 'failed' END,
      at = v_now
    WHERE task_id = v_task.id AND result = 'started';
    IF p_payload IS NOT NULL THEN
      v_chat := app_private.vault_private_chat(v_task.requested_by);
      IF v_chat IS NOT NULL THEN
        INSERT INTO app.outbox_messages (id, user_id, conversation_id, idempotency_key, payload)
        VALUES (p_outbox, v_task.requested_by, v_chat, 'browser-task:' || v_task.id::text,
                p_payload)
        ON CONFLICT (idempotency_key) DO NOTHING;
      END IF;
    END IF;
    RETURN true;
  END
  $$;
--> statement-breakpoint

-- Worker: browser VMs to destroy: tasks that ended (or lost their lease) but still have a VM.
CREATE FUNCTION app_private.browser_tasks_lost(p_limit integer)
  RETURNS TABLE (task_id uuid, box_ref text)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  #variable_conflict use_column
  BEGIN
    UPDATE app.browser_tasks t SET state = 'failed', result = 'lost', finished_at = now(),
      updated_at = now()
    WHERE t.state IN ('running', 'waiting_check') AND t.lease_until <= now();
    RETURN QUERY
      SELECT t.id, t.box_ref FROM app.browser_tasks t
      WHERE t.box_ref IS NOT NULL AND t.state IN ('done', 'needs_check', 'failed')
        AND t.finished_at < now() - interval '2 minutes'
      ORDER BY t.finished_at
      LIMIT least(greatest(p_limit, 1), 50);
  END
  $$;
--> statement-breakpoint

-- Worker: the task's browser VM is gone.
CREATE FUNCTION app_private.browser_task_box_gone(p_task uuid) RETURNS void
  LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = pg_catalog
  AS $$ UPDATE app.browser_tasks SET box_ref = NULL WHERE id = p_task $$;
--> statement-breakpoint

REVOKE ALL ON FUNCTION
  app_private.vault_parent(),
  app_private.vault_may_use(app.vault_items, uuid),
  app_private.vault_member_name(uuid),
  app_private.vault_log(app.vault_items, uuid, text, text, uuid),
  app_private.vault_private_chat(uuid),
  app_private.school_portal_may_see(uuid),
  app_private.vault_items_mine(),
  app_private.vault_state_mine(),
  app_private.vault_set_paused(boolean),
  app_private.vault_set_use_by(uuid, text),
  app_private.vault_remove_item(uuid),
  app_private.vault_activity_mine(integer),
  app_private.vault_check_view(uuid),
  app_private.school_portal_state(uuid),
  app_private.school_portal_items_for(uuid),
  app_private.vault_store_item(uuid, text, uuid, uuid, text, text, text, text, text, text),
  app_private.vault_fill(uuid, uuid, text),
  app_private.vault_logins_for_model(),
  app_private.vault_read_target(text, text),
  app_private.vault_request_read(uuid, uuid),
  app_private.browser_task_view(uuid),
  app_private.browser_claim_tasks(integer, interval),
  app_private.browser_task_lease(uuid, interval, text),
  app_private.browser_task_open_check(uuid, uuid, text, interval, uuid, jsonb),
  app_private.browser_task_check_passed(uuid),
  app_private.browser_task_finish(uuid, text, text, jsonb, uuid, jsonb),
  app_private.browser_tasks_lost(integer),
  app_private.browser_task_box_gone(uuid)
  FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION
  app_private.vault_items_mine(),
  app_private.vault_state_mine(),
  app_private.vault_set_paused(boolean),
  app_private.vault_set_use_by(uuid, text),
  app_private.vault_remove_item(uuid),
  app_private.vault_activity_mine(integer),
  app_private.vault_check_view(uuid),
  app_private.school_portal_state(uuid),
  app_private.school_portal_items_for(uuid),
  app_private.vault_store_item(uuid, text, uuid, uuid, text, text, text, text, text, text),
  app_private.vault_fill(uuid, uuid, text),
  app_private.vault_logins_for_model(),
  app_private.vault_read_target(text, text),
  app_private.vault_request_read(uuid, uuid),
  app_private.browser_task_view(uuid),
  app_private.browser_claim_tasks(integer, interval),
  app_private.browser_task_lease(uuid, interval, text),
  app_private.browser_task_open_check(uuid, uuid, text, interval, uuid, jsonb),
  app_private.browser_task_check_passed(uuid),
  app_private.browser_task_finish(uuid, text, text, jsonb, uuid, jsonb),
  app_private.browser_tasks_lost(integer),
  app_private.browser_task_box_gone(uuid)
  TO rift_app;
--> statement-breakpoint

-- Leaving or being removed from a family (ADR-0021, migrations 0064-0068): a child's logins go
-- with the child (foreign key, cascade). A login only the leaving parent could use ("only me") can
-- never be used again, so it is deleted rather than kept as an unusable envelope; logins for both
-- parents stay the family's. Their open login checks end.
CREATE FUNCTION app_private.vault_member_gone() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  BEGIN
    IF OLD.user_id IS NOT NULL THEN
      DELETE FROM app.vault_items i
      WHERE i.household_id = OLD.household_id AND i.use_by = 'me' AND i.added_by = OLD.user_id;
      UPDATE app.vault_checks c SET state = 'expired'
      WHERE c.user_id = OLD.user_id AND c.state = 'waiting'
        AND EXISTS (SELECT 1 FROM app.vault_items i
                    WHERE i.id = c.item_id AND i.household_id = OLD.household_id);
    END IF;
    RETURN OLD;
  END
  $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_private.vault_member_gone() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER household_members_vault_gone AFTER DELETE ON app.household_members
  FOR EACH ROW EXECUTE FUNCTION app_private.vault_member_gone();

