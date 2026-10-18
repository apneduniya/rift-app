-- Sign in once after saving (ADR-0017 scope, ADR-0025 as built 2026-10-18), and the saver sees a
-- pending login check (Flow E1) on their Vault page even when it was sent to the parent who asked.

-- Vault service, as the parent who just saved a login on the portal: one read to check it signs
-- in. Saving it is the parent's own act on the portal, so no card. Skipped (null) while paused,
-- for a closed family, without a secret, or while another read of this login is under way.
CREATE FUNCTION app_private.vault_verify_item(p_item uuid, p_task uuid) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  DECLARE
    v_me app.household_members%ROWTYPE := app_private.vault_parent();
    v_item app.vault_items%ROWTYPE;
  BEGIN
    SELECT * INTO v_item FROM app.vault_items i
    WHERE i.id = p_item AND i.household_id = v_me.household_id FOR UPDATE;
    IF NOT FOUND OR NOT app_private.vault_may_use(v_item, v_me.user_id) THEN
      RAISE EXCEPTION 'vault: not_allowed' USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF v_item.secret_envelope IS NULL
       OR NOT app_private.household_open(v_item.household_id)
       OR EXISTS (SELECT 1 FROM app.vault_households h
                  WHERE h.household_id = v_item.household_id AND h.paused_at IS NOT NULL)
       OR EXISTS (SELECT 1 FROM app.browser_tasks t
                  WHERE t.item_id = v_item.id AND t.state IN ('queued', 'running', 'waiting_check'))
    THEN
      RETURN NULL;
    END IF;
    INSERT INTO app.browser_tasks (id, household_id, item_id, requested_by, purpose)
    VALUES (p_task, v_item.household_id, v_item.id, v_me.user_id, 'verify');
    RETURN p_task;
  END
  $$;
--> statement-breakpoint

-- Portal: the logins, now with the last sign-in check (`verify_state`: checking, ok, needs_check,
-- or why it failed) and a pending login check for the parent it was sent to or who saved it.
DROP FUNCTION app_private.vault_items_mine();
--> statement-breakpoint
CREATE FUNCTION app_private.vault_items_mine()
  RETURNS TABLE (id uuid, member_id uuid, member_name text, member_role app.member_role,
                 platform text, origin text, label text, username_hint text, has_secret boolean,
                 use_by text, may_do text[], check_state text, open_check_id uuid,
                 added_by_me boolean, last_used_at timestamptz, last_read_ok_at timestamptz,
                 created_at timestamptz, verify_state text, verified_at timestamptz)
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
                 AND (c.user_id = v_me.user_id OR i.added_by = v_me.user_id)
               ORDER BY c.created_at DESC LIMIT 1),
             i.added_by IS NOT DISTINCT FROM v_me.user_id, i.last_used_at, i.last_read_ok_at,
             i.created_at,
             v.verify_state, v.verified_at
      FROM app.vault_items i JOIN app.household_members m ON m.id = i.member_id
      LEFT JOIN LATERAL (
        SELECT CASE t.state
                 WHEN 'queued' THEN 'checking' WHEN 'running' THEN 'checking'
                 WHEN 'waiting_check' THEN 'needs_check' WHEN 'done' THEN 'ok'
                 WHEN 'needs_check' THEN 'needs_check'
                 ELSE coalesce(t.result, 'error') END AS verify_state,
               coalesce(t.finished_at, t.created_at) AS verified_at
        FROM app.browser_tasks t
        WHERE t.item_id = i.id AND t.purpose = 'verify'
        ORDER BY t.created_at DESC LIMIT 1
      ) v ON true
      WHERE i.household_id = v_me.household_id AND app_private.vault_may_use(i, v_me.user_id)
      ORDER BY m.joined_at, i.created_at;
  END
  $$;
--> statement-breakpoint

-- Portal: a login check (/vault/check/:id), for the parent it was sent to, or the parent who
-- saved the login (while they may still use it).
CREATE OR REPLACE FUNCTION app_private.vault_check_view(p_check uuid)
  RETURNS TABLE (id uuid, kind text, state text, origin text, label text, platform text,
                 member_name text, task_state text, created_at timestamptz,
                 expires_at timestamptz, done_at timestamptz, task_id uuid)
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  #variable_conflict use_column
  DECLARE v_user uuid := app_private.current_user_id();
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
      WHERE c.id = p_check
        AND (c.user_id = v_user
             OR (i.added_by = v_user AND app_private.vault_may_use(i, v_user)));
  END
  $$;
--> statement-breakpoint

-- Worker: claim queued tasks (now with their purpose). Unchanged otherwise (migration 0070).
DROP FUNCTION app_private.browser_claim_tasks(integer, interval);
--> statement-breakpoint
CREATE FUNCTION app_private.browser_claim_tasks(p_limit integer, p_lease interval)
  RETURNS TABLE (task_id uuid, household_id uuid, item_id uuid, platform text, origin text,
                 label text, member_id uuid, member_name text, requested_by uuid, purpose text)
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
             app_private.vault_member_name(i.member_id), c.requested_by, c.purpose
      FROM claimed c JOIN app.vault_items i ON i.id = c.item_id;
  END
  $$;
--> statement-breakpoint

REVOKE ALL ON FUNCTION
  app_private.vault_verify_item(uuid, uuid),
  app_private.vault_items_mine(),
  app_private.browser_claim_tasks(integer, interval)
  FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION
  app_private.vault_verify_item(uuid, uuid),
  app_private.vault_items_mine(),
  app_private.browser_claim_tasks(integer, interval)
  TO rift_app;
--> statement-breakpoint

-- The activity log is the Vault's audit record (ADR-0025): it has no foreign key to the login
-- or its reads, so it outlives them. A login deleted any other way than "Remove" (its child
-- profile removed, the parent who alone could use it left) gets its "removed" entry here, with no
-- actor; the member reference is dropped if the member is gone. Codes and pseudonymous ids only,
-- never a secret.
CREATE FUNCTION app_private.vault_item_gone() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  BEGIN
    IF NOT EXISTS (SELECT 1 FROM app.households h WHERE h.id = OLD.household_id) THEN
      RETURN OLD; -- the family itself is being deleted: so is its log
    END IF;
    IF NOT EXISTS (SELECT 1 FROM app.vault_activity a
                   WHERE a.item_id = OLD.id AND a.action = 'removed') THEN
      INSERT INTO app.vault_activity (id, household_id, item_id, item_label, member_id,
                                      actor_user_id, private_to, action, result)
      VALUES (uuidv7(), OLD.household_id, OLD.id, OLD.label,
              (SELECT m.id FROM app.household_members m WHERE m.id = OLD.member_id),
              NULL,
              CASE WHEN OLD.use_by = 'me'
                        AND EXISTS (SELECT 1 FROM app.users u WHERE u.id = OLD.added_by)
                   THEN OLD.added_by END,
              'removed', 'ok');
    END IF;
    RETURN OLD;
  END
  $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_private.vault_item_gone() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER vault_items_gone AFTER DELETE ON app.vault_items
  FOR EACH ROW EXECUTE FUNCTION app_private.vault_item_gone();
