-- Closing a family deletes its household box (ADR-0021 as built 2026-10-18; ADR-0016 §4 as built).
-- The close queues it (`boxes.destroy_requested_at`, same transaction); the box manager's sweep
-- deletes it through the provider without waking it, waiting while a turn runs in a running box,
-- retried with backoff (1, 2, 4 … minutes, at most an hour) for as long as it fails, attempts
-- and the last error code kept on the row. Then `box_destroyed` marks the row `destroyed`, clears
-- its endpoint, closes its sign-in removals and writes the audit event `box.destroyed`.
-- Its portal reads end too (queued, running or waiting on a login check), so their browser VMs
-- are destroyed, even when the task row goes with a deleted child profile (`browser_vm_leftovers`). Nothing brings the box back: `box_for_turn` and `boxes_stale` are gated on the closed family (0068),
-- `box_ensure_mine` refuses a closed family, and `box_save` never revives a row being destroyed.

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

CREATE OR REPLACE FUNCTION app_private.box_save(
  p_id uuid, p_status app.box_status, p_external_id text, p_endpoint text,
  p_workspace_root text, p_secret text
) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  BEGIN
    UPDATE app.boxes SET
      status = coalesce(p_status, status),
      external_id = coalesce(p_external_id, external_id),
      endpoint = coalesce(p_endpoint, endpoint),
      workspace_root = coalesce(p_workspace_root, workspace_root),
      secret_envelope = coalesce(p_secret, secret_envelope)
    WHERE id = p_id AND status <> 'destroyed'
      AND NOT (destroy_requested_at IS NOT NULL AND p_status IS DISTINCT FROM 'stopped');
  END
  $$;
--> statement-breakpoint

CREATE OR REPLACE FUNCTION app_private.box_ensure_mine(p_id uuid, p_driver text, p_secret text)
  RETURNS SETOF app.boxes
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  DECLARE v_household uuid := app_private.ensure_my_household();
  BEGIN
    IF NOT app_private.household_open(v_household) THEN
      RAISE EXCEPTION 'box_ensure_mine: family closed';
    END IF;
    INSERT INTO app.boxes (id, household_id, driver, secret_envelope)
      VALUES (p_id, v_household, p_driver, p_secret)
      ON CONFLICT (household_id) WHERE status <> 'destroyed' DO NOTHING;
    RETURN QUERY SELECT * FROM app.boxes b
      WHERE b.household_id = v_household AND b.status <> 'destroyed';
  END
  $$;
--> statement-breakpoint

-- Box manager (sweep): boxes waiting to be deleted whose backoff has passed.
CREATE FUNCTION app_private.boxes_to_destroy(p_limit integer) RETURNS SETOF app.boxes
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  BEGIN
    RETURN QUERY SELECT * FROM app.boxes b
      WHERE b.destroy_requested_at IS NOT NULL AND b.status <> 'destroyed'
        AND (b.destroy_last_attempt_at IS NULL
             OR b.destroy_last_attempt_at < now() - least(
                  interval '1 hour',
                  interval '1 minute' * power(2, least(b.destroy_attempts - 1, 6))))
      ORDER BY b.destroy_requested_at LIMIT p_limit;
  END
  $$;
--> statement-breakpoint

-- Box manager: the provider deleted it. The row stays (start history) but holds no endpoint.
CREATE FUNCTION app_private.box_destroyed(p_box uuid) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  DECLARE v_b app.boxes%ROWTYPE;
  BEGIN
    UPDATE app.boxes SET status = 'destroyed', endpoint = NULL, workspace_root = NULL,
        destroy_attempts = destroy_attempts + 1, destroy_last_attempt_at = now(),
        destroy_error = NULL
    WHERE id = p_box AND status <> 'destroyed'
    RETURNING * INTO v_b;
    IF NOT FOUND THEN
      RETURN;
    END IF;
    UPDATE app.box_account_removals SET done_at = now(), outcome = 'removed'
    WHERE box_id = p_box AND done_at IS NULL;
    INSERT INTO app.audit_events (id, user_id, actor, type, data)
    VALUES (uuidv7(), NULL, 'system', 'box.destroyed',
            jsonb_build_object('box', p_box, 'household', v_b.household_id,
                               'driver', v_b.driver, 'attempts', v_b.destroy_attempts,
                               'reason', CASE WHEN v_b.destroy_requested_at IS NOT NULL
                                              THEN 'family_closed' ELSE 'runbook' END));
  END
  $$;
--> statement-breakpoint

-- Box manager: the provider's delete failed; retried after the backoff. `p_error` is a short
-- code (error name and HTTP status), never a message that could carry a URL.
CREATE FUNCTION app_private.box_destroy_failed(p_box uuid, p_error text) RETURNS integer
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  DECLARE v_attempts integer;
  BEGIN
    UPDATE app.boxes SET destroy_attempts = destroy_attempts + 1,
        destroy_last_attempt_at = now(), destroy_error = left(p_error, 120)
    WHERE id = p_box AND status <> 'destroyed'
    RETURNING destroy_attempts INTO v_attempts;
    RETURN coalesce(v_attempts, 0);
  END
  $$;
--> statement-breakpoint

REVOKE ALL ON FUNCTION
  app_private.boxes_to_destroy(integer),
  app_private.box_destroyed(uuid),
  app_private.box_destroy_failed(uuid, text)
  FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION
  app_private.boxes_to_destroy(integer),
  app_private.box_destroyed(uuid),
  app_private.box_destroy_failed(uuid, text)
  TO rift_app;
--> statement-breakpoint

-- Browser VMs outlive a deleted task row (a closing family deletes its child profiles, whose
-- logins and reads go with them): the VM reference is kept, and the worker's lost-task sweep
-- destroys it once a live runner has had its chance (2 minutes). Worker code is unchanged.
ALTER TABLE app.browser_vm_leftovers FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE FUNCTION app_private.browser_task_keep_vm() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  BEGIN
    INSERT INTO app.browser_vm_leftovers (task_id, box_ref)
    VALUES (OLD.id, OLD.box_ref)
    ON CONFLICT (task_id) DO NOTHING;
    RETURN OLD;
  END
  $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_private.browser_task_keep_vm() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER browser_tasks_keep_vm BEFORE DELETE ON app.browser_tasks
  FOR EACH ROW WHEN (OLD.box_ref IS NOT NULL) EXECUTE FUNCTION app_private.browser_task_keep_vm();
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app_private.browser_tasks_lost(p_limit integer)
  RETURNS TABLE (task_id uuid, box_ref text)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  #variable_conflict use_column
  BEGIN
    UPDATE app.browser_tasks t SET state = 'failed', result = 'lost', finished_at = now(),
      updated_at = now()
    WHERE t.state IN ('running', 'waiting_check') AND t.lease_until <= now();
    RETURN QUERY
      (SELECT t.id, t.box_ref FROM app.browser_tasks t
       WHERE t.box_ref IS NOT NULL AND t.state IN ('done', 'needs_check', 'failed')
         AND t.finished_at < now() - interval '2 minutes'
       ORDER BY t.finished_at
       LIMIT least(greatest(p_limit, 1), 50))
      UNION ALL
      (SELECT l.task_id, l.box_ref FROM app.browser_vm_leftovers l
       WHERE l.created_at < now() - interval '2 minutes'
       ORDER BY l.created_at
       LIMIT least(greatest(p_limit, 1), 50));
  END
  $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app_private.browser_task_box_gone(p_task uuid) RETURNS void
  LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
    UPDATE app.browser_tasks SET box_ref = NULL WHERE id = p_task;
    DELETE FROM app.browser_vm_leftovers WHERE task_id = p_task;
  $$;
