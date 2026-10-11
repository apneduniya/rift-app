-- Permissions: RLS for owners too, and code-decided consent (ADR-0010 §2, §4).
ALTER TABLE app.grants FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE app.approval_requests FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE app.action_executions FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE TRIGGER grants_touch BEFORE UPDATE ON app.grants
  FOR EACH ROW EXECUTE FUNCTION app_private.touch_updated_at();
--> statement-breakpoint
CREATE TRIGGER approval_requests_touch BEFORE UPDATE ON app.approval_requests
  FOR EACH ROW EXECUTE FUNCTION app_private.touch_updated_at();
--> statement-breakpoint
CREATE TRIGGER action_executions_touch BEFORE UPDATE ON app.action_executions
  FOR EACH ROW EXECUTE FUNCTION app_private.touch_updated_at();
--> statement-breakpoint
-- A YES or NO settles one pending, unexpired card of the current user, and only if the action
-- hash still matches what the card showed. Anything else returns false.
CREATE FUNCTION app_private.settle_approval(
  p_id uuid, p_action_hash text, p_approve boolean, p_via app.grant_via
) RETURNS boolean
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  DECLARE v_user uuid := app_private.current_user_id();
  BEGIN
    IF v_user IS NULL THEN
      RETURN false;
    END IF;
    UPDATE app.approval_requests
    SET state = CASE WHEN p_approve THEN 'approved'::app.approval_state ELSE 'declined'::app.approval_state END,
        decided_at = now(), decided_via = p_via
    WHERE id = p_id AND user_id = v_user AND state = 'pending'
      AND action_hash = p_action_hash AND expires_at > now();
    IF NOT FOUND THEN
      RETURN false;
    END IF;
    INSERT INTO app.audit_events (id, user_id, actor, type, data)
    VALUES (gen_random_uuid(), v_user, 'user',
      CASE WHEN p_approve THEN 'approval.approved' ELSE 'approval.declined' END,
      jsonb_build_object('approval_id', p_id, 'via', p_via));
    RETURN true;
  END
  $$;
--> statement-breakpoint
-- Records the outcome of an approved action exactly once.
CREATE FUNCTION app_private.finish_approval(p_id uuid, p_succeeded boolean) RETURNS boolean
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  BEGIN
    UPDATE app.approval_requests
    SET state = CASE WHEN p_succeeded THEN 'executed'::app.approval_state ELSE 'failed'::app.approval_state END
    WHERE id = p_id AND user_id = app_private.current_user_id() AND state = 'approved';
    RETURN FOUND;
  END
  $$;
--> statement-breakpoint
-- Uses a standing grant once: only if it belongs to the current user, isn't revoked or expired,
-- and has uses left. Atomic, so concurrent runs can't exceed max_uses.
CREATE FUNCTION app_private.use_grant(p_id uuid) RETURNS boolean
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  BEGIN
    UPDATE app.grants SET uses = uses + 1, last_used_at = now()
    WHERE id = p_id AND user_id = app_private.current_user_id() AND revoked_at IS NULL
      AND (expires_at IS NULL OR expires_at > now())
      AND (max_uses IS NULL OR uses < max_uses);
    RETURN FOUND;
  END
  $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION
  app_private.settle_approval(uuid, text, boolean, app.grant_via),
  app_private.finish_approval(uuid, boolean),
  app_private.use_grant(uuid)
  FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION
  app_private.settle_approval(uuid, text, boolean, app.grant_via),
  app_private.finish_approval(uuid, boolean),
  app_private.use_grant(uuid)
  TO rift_app;
--> statement-breakpoint
-- Grants: create and revoke (update revoked_at); uses only through use_grant.
GRANT SELECT, INSERT ON app.grants TO rift_app;
--> statement-breakpoint
GRANT UPDATE (revoked_at) ON app.grants TO rift_app;
--> statement-breakpoint
-- Approval cards: create; settle only through the functions above.
GRANT SELECT, INSERT ON app.approval_requests TO rift_app;
--> statement-breakpoint
GRANT SELECT, INSERT ON app.action_executions TO rift_app;
--> statement-breakpoint
GRANT UPDATE (status, evidence) ON app.action_executions TO rift_app;
