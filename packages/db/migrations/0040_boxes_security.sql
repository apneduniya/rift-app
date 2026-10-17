-- Agent boxes (ADR-0016 §1a, §6a; one box per household, decided 2026-10-17). System-only: RLS
-- forced with no policies and no table grants. The portal and the worker reach it only through these
-- functions: `box_ensure_mine` and `box_for_turn` act for the current user (app.user_id); the rest
-- are the box manager's system paths (status, last use, idle sweep).
ALTER TABLE app.boxes FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE TRIGGER boxes_touch BEFORE UPDATE ON app.boxes
  FOR EACH ROW EXECUTE FUNCTION app_private.touch_updated_at();
--> statement-breakpoint
-- The current user's household box, created (status `new`) if the household has none. A user
-- without a household gets one, as on the plan step. `p_id` and `p_secret` are used only when the
-- row is created; the secret envelope is bound to `p_id` by the caller.
CREATE FUNCTION app_private.box_ensure_mine(p_id uuid, p_driver text, p_secret text)
  RETURNS SETOF app.boxes
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  DECLARE v_household uuid := app_private.ensure_my_household();
  BEGIN
    INSERT INTO app.boxes (id, household_id, driver, secret_envelope)
      VALUES (p_id, v_household, p_driver, p_secret)
      ON CONFLICT (household_id) WHERE status <> 'destroyed' DO NOTHING;
    RETURN QUERY SELECT * FROM app.boxes b
      WHERE b.household_id = v_household AND b.status <> 'destroyed';
  END
  $$;
--> statement-breakpoint
-- Which sign-in a turn of the current user runs on and in which box (ADR-0005 plan scope): the
-- user's own connected plan of that provider first, else one shared with a household they belong
-- to. Own plan: the user's own household box (where they signed in). Shared plan: the box of the
-- household it is shared with. `box_id` is null when that household has no live box yet.
CREATE FUNCTION app_private.box_for_turn(p_provider app.ai_provider)
  RETURNS TABLE (account_user_id uuid, box_id uuid)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  DECLARE
    v_user uuid := app_private.current_user_id();
    v_owner uuid;
    v_household uuid;
  BEGIN
    IF v_user IS NULL THEN
      RAISE EXCEPTION 'box_for_turn: no current user';
    END IF;
    SELECT p.owner_user_id,
           CASE WHEN p.owner_user_id = v_user THEN NULL ELSE p.household_id END
      INTO v_owner, v_household
      FROM app.ai_plans p
      WHERE p.status = 'connected' AND p.provider = p_provider
        AND (p.owner_user_id = v_user
             OR (p.shared_with_household
                 AND p.household_id IN (SELECT app_private.my_household_ids())))
      ORDER BY (p.owner_user_id = v_user) DESC, p.signed_in_at DESC NULLS LAST
      LIMIT 1;
    IF v_owner IS NULL THEN
      RETURN;
    END IF;
    IF v_household IS NULL THEN
      v_household := app_private.ensure_my_household();
    END IF;
    RETURN QUERY SELECT v_owner, (SELECT b.id FROM app.boxes b
      WHERE b.household_id = v_household AND b.status <> 'destroyed');
  END
  $$;
--> statement-breakpoint
CREATE FUNCTION app_private.box_get(p_id uuid) RETURNS SETOF app.boxes
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  BEGIN
    RETURN QUERY SELECT * FROM app.boxes b WHERE b.id = p_id;
  END
  $$;
--> statement-breakpoint
-- Records what the provider reported. Null arguments keep the stored value.
CREATE FUNCTION app_private.box_save(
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
    WHERE id = p_id;
  END
  $$;
--> statement-breakpoint
CREATE FUNCTION app_private.box_touch(p_id uuid) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  BEGIN
    UPDATE app.boxes SET last_used_at = now() WHERE id = p_id;
  END
  $$;
--> statement-breakpoint
-- Idle sweep: running boxes unused since `p_before`.
CREATE FUNCTION app_private.boxes_idle(p_before timestamptz) RETURNS SETOF app.boxes
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  BEGIN
    RETURN QUERY SELECT * FROM app.boxes b
      WHERE b.status = 'running' AND b.last_used_at < p_before
      ORDER BY b.last_used_at LIMIT 100;
  END
  $$;
--> statement-breakpoint
-- Stopped boxes unused since `p_before` that hold a connected plan of a household member: the
-- manager wakes them before the substrate drops a stopped machine's disk (Boat: 14 days).
CREATE FUNCTION app_private.boxes_stale(p_before timestamptz) RETURNS SETOF app.boxes
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  BEGIN
    RETURN QUERY SELECT * FROM app.boxes b
      WHERE b.status = 'stopped' AND b.last_used_at < p_before
        AND app_private.box_signed_in(b.id)
      ORDER BY b.last_used_at LIMIT 20;
  END
  $$;
--> statement-breakpoint
CREATE FUNCTION app_private.box_signed_in(p_id uuid) RETURNS boolean
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  BEGIN
    RETURN EXISTS (
      SELECT 1 FROM app.boxes b
        JOIN app.household_members m ON m.household_id = b.household_id
        JOIN app.ai_plans p ON p.owner_user_id = m.user_id
      WHERE b.id = p_id AND p.status IN ('connected', 'signed_out'));
  END
  $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION
  app_private.box_ensure_mine(uuid, text, text),
  app_private.box_for_turn(app.ai_provider),
  app_private.box_get(uuid),
  app_private.box_save(uuid, app.box_status, text, text, text, text),
  app_private.box_touch(uuid),
  app_private.boxes_idle(timestamptz),
  app_private.boxes_stale(timestamptz),
  app_private.box_signed_in(uuid)
  FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION
  app_private.box_ensure_mine(uuid, text, text),
  app_private.box_for_turn(app.ai_provider),
  app_private.box_get(uuid),
  app_private.box_save(uuid, app.box_status, text, text, text, text),
  app_private.box_touch(uuid),
  app_private.boxes_idle(timestamptz),
  app_private.boxes_stale(timestamptz),
  app_private.box_signed_in(uuid)
  TO rift_app;
