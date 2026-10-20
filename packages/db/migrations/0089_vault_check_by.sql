-- Vault page: who a waiting login check was sent to (fix/vault-check-recipient). `open_check_id`
-- is unchanged: the parent the check was sent to, or the parent who saved the login (ADR-0025:
-- the saver can do it from /vault), exactly the parents `vault_check_view` lets open it, so a
-- link never lands on "isn't yours". `check_by` is the first name of the parent it was sent to,
-- for every parent who sees the login, and null when it was sent to the viewer.
DROP FUNCTION app_private.vault_items_mine();
--> statement-breakpoint
CREATE FUNCTION app_private.vault_items_mine()
  RETURNS TABLE (id uuid, member_id uuid, member_name text, member_role app.member_role,
                 platform text, origin text, label text, username_hint text, has_secret boolean,
                 use_by text, may_do text[], check_state text, open_check_id uuid,
                 added_by_me boolean, last_used_at timestamptz, last_read_ok_at timestamptz,
                 created_at timestamptz, verify_state text, verified_at timestamptz,
                 check_by text)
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
             v.verify_state, v.verified_at,
             (SELECT CASE WHEN c.user_id = v_me.user_id THEN NULL
                          ELSE nullif(split_part(btrim(coalesce(u.display_name, '')), ' ', 1), '')
                     END
              FROM app.vault_checks c JOIN app.users u ON u.id = c.user_id
              WHERE c.item_id = i.id AND c.state = 'waiting' AND c.expires_at > now()
              ORDER BY c.created_at DESC LIMIT 1)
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
REVOKE ALL ON FUNCTION app_private.vault_items_mine() FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_private.vault_items_mine() TO rift_app;
