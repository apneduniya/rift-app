-- Vault item drawer (Otie UI WP7, /vault?item=<id>): the activity log also says which login each
-- row is about, so the drawer can show one login's history. Same checks as before (parents only,
-- private rows only for their parent); `item_id` is appended last and stays set after the login
-- is removed (the log outlives it, trigger `vault_items_gone`).
DROP FUNCTION app_private.vault_activity_mine(integer);
--> statement-breakpoint
CREATE FUNCTION app_private.vault_activity_mine(p_limit integer)
  RETURNS TABLE (id uuid, at timestamptz, action text, result text, item_label text,
                 member_name text, actor_is_me boolean, actor_name text, item_id uuid)
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  #variable_conflict use_column
  DECLARE v_me app.household_members%ROWTYPE := app_private.vault_parent();
  BEGIN
    RETURN QUERY
      SELECT a.id, a.at, a.action, a.result, a.item_label,
             CASE WHEN a.member_id IS NULL THEN NULL
                  ELSE app_private.vault_member_name(a.member_id) END,
             a.actor_user_id IS NOT DISTINCT FROM v_me.user_id, u.display_name, a.item_id
      FROM app.vault_activity a LEFT JOIN app.users u ON u.id = a.actor_user_id
      WHERE a.household_id = v_me.household_id
        AND (a.private_to IS NULL OR a.private_to = v_me.user_id)
      ORDER BY a.at DESC, a.id DESC
      LIMIT least(greatest(p_limit, 1), 200);
  END
  $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_private.vault_activity_mine(integer) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_private.vault_activity_mine(integer) TO rift_app;
