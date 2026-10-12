-- Groups (ADR-0002 §7): the gateway records groups Rift is added to, syncs membership, and
-- confirms a group only when the person who added Rift says yes in their private chat.

-- Rift was added to a group, or its membership changed. Members are E.164 numbers without Rift.
-- New members are recorded with their join time (group memory before that stays hidden from them);
-- people no longer listed get `left_at`. Household adults of the adder are tiered `household_adult`.
CREATE FUNCTION app_private.gw_group_sync(
  p_external_id text, p_name text, p_added_by text, p_members text[], p_at timestamptz, p_group_id uuid
) RETURNS TABLE (group_id uuid, added_by_user uuid, confirmed boolean)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  #variable_conflict use_column
  DECLARE
    v_group uuid;
    v_adder uuid;
    v_member text;
    v_user uuid;
  BEGIN
    SELECT ci.user_id INTO v_adder FROM app.channel_identities ci
    WHERE ci.channel = 'whatsapp' AND ci.external_id = p_added_by AND ci.verified_at IS NOT NULL;

    SELECT g.id INTO v_group FROM app.chat_groups g WHERE g.external_id = p_external_id;
    IF v_group IS NULL THEN
      INSERT INTO app.chat_groups (id, external_id, name, added_by) VALUES (p_group_id, p_external_id, p_name, v_adder)
      RETURNING id INTO v_group;
    ELSE
      UPDATE app.chat_groups SET name = coalesce(p_name, name) WHERE id = v_group;
    END IF;

    FOREACH v_member IN ARRAY p_members LOOP
      SELECT ci.user_id INTO v_user FROM app.channel_identities ci
      WHERE ci.channel = 'whatsapp' AND ci.external_id = v_member AND ci.verified_at IS NOT NULL;
      INSERT INTO app.chat_group_members AS m (group_id, external_id, user_id, tier, joined_at)
      VALUES (v_group, v_member, v_user,
        CASE WHEN v_user IS NOT NULL AND v_adder IS NOT NULL AND EXISTS (
          SELECT 1 FROM app.household_members a JOIN app.household_members b ON a.household_id = b.household_id
          WHERE a.user_id = v_adder AND b.user_id = v_user) THEN 'household_adult'::app.people_tier
        ELSE 'unknown'::app.people_tier END,
        p_at)
      ON CONFLICT (group_id, external_id) DO UPDATE
        SET left_at = NULL,
            joined_at = CASE WHEN m.left_at IS NOT NULL THEN excluded.joined_at ELSE m.joined_at END,
            user_id = coalesce(m.user_id, excluded.user_id);
    END LOOP;
    UPDATE app.chat_group_members SET left_at = p_at
    WHERE group_id = v_group AND left_at IS NULL AND NOT (external_id = ANY (p_members));

    RETURN QUERY SELECT g.id, g.added_by, g.confirmed_at IS NOT NULL FROM app.chat_groups g WHERE g.id = v_group;
  END
  $$;
--> statement-breakpoint
-- The latest unconfirmed group this user added Rift to, if any.
CREATE FUNCTION app_private.gw_pending_group(p_user uuid)
  RETURNS TABLE (group_id uuid, external_id text, name text)
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  #variable_conflict use_column
  BEGIN
    RETURN QUERY SELECT g.id, g.external_id, g.name FROM app.chat_groups g
      WHERE g.added_by = p_user AND g.confirmed_at IS NULL AND g.left_at IS NULL
      ORDER BY g.created_at DESC LIMIT 1;
  END
  $$;
--> statement-breakpoint
-- The adder says yes: the group is confirmed. Only the person who added Rift can confirm.
CREATE FUNCTION app_private.gw_group_confirm(p_group uuid, p_user uuid) RETURNS boolean
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  BEGIN
    UPDATE app.chat_groups SET confirmed_at = now()
    WHERE id = p_group AND added_by = p_user AND confirmed_at IS NULL AND left_at IS NULL;
    RETURN FOUND;
  END
  $$;
--> statement-breakpoint
-- Rift left or was removed: nothing more is stored or sent for this group.
CREATE FUNCTION app_private.gw_group_left(p_external_id text) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  BEGIN
    UPDATE app.chat_groups SET left_at = now() WHERE external_id = p_external_id AND left_at IS NULL;
  END
  $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION
  app_private.gw_group_sync(text, text, text, text[], timestamptz, uuid),
  app_private.gw_pending_group(uuid),
  app_private.gw_group_confirm(uuid, uuid),
  app_private.gw_group_left(text)
  FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION
  app_private.gw_group_sync(text, text, text, text[], timestamptz, uuid),
  app_private.gw_pending_group(uuid),
  app_private.gw_group_confirm(uuid, uuid),
  app_private.gw_group_left(text)
  TO rift_app;
