-- School page: who has a login check's link, so each viewer is told the right thing (live run 2
-- follow-up). The check link itself stays only for the parent who must do it (`open_check_id`);
-- `check_by` is the first name of whoever has the waiting check, and only a parent sees it (a
-- child sees only "needs a login check").
DROP FUNCTION app_private.school_portal_state(uuid);
--> statement-breakpoint
CREATE FUNCTION app_private.school_portal_state(p_child uuid)
  RETURNS TABLE (item_id uuid, platform text, label text, check_state text,
                 last_read_ok_at timestamptz, open_check_id uuid, check_by text)
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  #variable_conflict use_column
  DECLARE
    v_me uuid := app_private.current_user_id();
    v_parent boolean;
  BEGIN
    IF NOT app_private.school_portal_may_see(p_child) THEN
      RETURN;
    END IF;
    SELECT EXISTS (
      SELECT 1 FROM app.household_members me JOIN app.household_members ch
        ON ch.household_id = me.household_id
      WHERE me.user_id = v_me AND ch.id = p_child AND me.role IN ('admin', 'co_admin')
    ) INTO v_parent;
    RETURN QUERY
      SELECT i.id, i.platform, i.label, i.check_state, i.last_read_ok_at,
             (SELECT c.id FROM app.vault_checks c
               WHERE c.item_id = i.id AND c.state = 'waiting' AND c.expires_at > now()
                 AND c.user_id = v_me
               ORDER BY c.created_at DESC LIMIT 1),
             CASE WHEN v_parent THEN
               (SELECT split_part(btrim(coalesce(u.display_name, '')), ' ', 1)
                FROM app.vault_checks c JOIN app.users u ON u.id = c.user_id
                WHERE c.item_id = i.id AND c.state = 'waiting' AND c.expires_at > now()
                ORDER BY c.created_at DESC LIMIT 1)
             END
      FROM app.vault_items i
      WHERE i.member_id = p_child
      ORDER BY i.created_at;
  END
  $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_private.school_portal_state(uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_private.school_portal_state(uuid) TO rift_app;
