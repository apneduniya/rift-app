-- "Make private" tells the previous owner (Adarsh, 2026-10-22; ADR-0022 amendment). When the
-- calendar's owner makes a family item private, the person who had it before the last handover
-- (`previous_owner_member_id`) gets one line in their own chat, through the outbox, so it doesn't
-- quietly turn into "busy" on their page. Only if they are a chat member (not a child profile),
-- not the person making it private, still in the family, and have messaged Otie first
-- (`week_member_reachable`, the reply-first rule of ADR-0002 and ADR-0015). The line is written
-- only as part of the change itself (the item going from family item to private), once per
-- handover (keyed on the item and its owner change), so this is no general way to message someone.
--
-- `week_private_notice` is the read the caller words the line from (title, times, the maker's
-- first name and the previous owner's time zone); `week_make_private` checks everything again.
-- Events Otie adds are never family items (`week_store_account` unchanged), and owner colours are
-- still written only to calendars shared as family items (`week_colours_due` unchanged).

-- Current user, the calendar's owner: what the line to the previous owner would say, or no row
-- when nobody would be told (not their calendar, not a family item, or no one to tell).
CREATE FUNCTION app_private.week_private_notice(p_item uuid)
  RETURNS TABLE (title text, starts_at timestamptz, ends_at timestamptz, all_day boolean,
                 maker_name text, time_zone text)
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  #variable_conflict use_column
  DECLARE
    v_me app.household_members%ROWTYPE := app_private.week_me();
  BEGIN
    RETURN QUERY
      SELECT i.title, i.starts_at, i.ends_at, i.all_day,
             split_part(btrim(coalesce(v_me.display_name, mu.display_name, '')), ' ', 1),
             pu.time_zone
      FROM app.week_items i
      JOIN app.household_members p
        ON p.id = i.previous_owner_member_id AND p.household_id = i.household_id
      JOIN app.users pu ON pu.id = p.user_id
      JOIN app.users mu ON mu.id = v_me.user_id
      WHERE i.id = p_item AND i.household_id = v_me.household_id
        AND i.source_user_id = v_me.user_id AND i.family_item AND i.removed_at IS NULL
        AND p.id <> v_me.id
        AND app_private.week_member_reachable(p.id);
  END
  $$;
--> statement-breakpoint

DROP FUNCTION app_private.week_make_private(uuid);
--> statement-breakpoint

-- As 0092, plus the line to the previous owner (`p_payload`, worded by the caller from
-- `week_private_notice`; null tells nobody).
CREATE FUNCTION app_private.week_make_private(p_item uuid, p_outbox_id uuid, p_payload jsonb)
  RETURNS text
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  DECLARE
    v_me app.household_members%ROWTYPE := app_private.week_me();
    v_item app.week_items%ROWTYPE;
    v_prev app.household_members%ROWTYPE;
    v_conversation uuid;
  BEGIN
    SELECT * INTO v_item FROM app.week_items i
    WHERE i.id = p_item AND i.household_id = v_me.household_id
      AND i.source_user_id = v_me.user_id
    FOR UPDATE;
    IF NOT FOUND THEN
      RETURN 'not_found';
    END IF;
    IF NOT v_item.family_item THEN
      RETURN 'not_family';
    END IF;
    UPDATE app.week_items SET family_item = false, changed_at = now() WHERE id = v_item.id;
    UPDATE app.week_handovers SET status = 'expired', answered_at = now()
    WHERE item_id = v_item.id AND status = 'asked';
    PERFORM app_private.week_bump(v_item.household_id);
    IF p_payload IS NOT NULL AND p_outbox_id IS NOT NULL THEN
      SELECT * INTO v_prev FROM app.household_members m
      WHERE m.id = v_item.previous_owner_member_id AND m.household_id = v_item.household_id
        AND m.user_id IS NOT NULL AND m.id <> v_me.id;
      IF v_prev.id IS NOT NULL AND app_private.week_member_reachable(v_prev.id) THEN
        SELECT c.id INTO v_conversation FROM app.conversations c
        WHERE c.user_id = v_prev.user_id AND c.group_id IS NULL AND c.channel = 'whatsapp'
        ORDER BY c.last_message_at DESC NULLS LAST LIMIT 1;
        IF v_conversation IS NOT NULL THEN
          INSERT INTO app.outbox_messages (id, user_id, conversation_id, idempotency_key, payload)
          VALUES (p_outbox_id, v_prev.user_id, v_conversation,
                  'week-private:' || v_item.id::text || ':'
                    || coalesce(extract(epoch FROM v_item.owner_changed_at)::text, '0'),
                  p_payload)
          ON CONFLICT (idempotency_key) DO NOTHING;
        END IF;
      END IF;
    END IF;
    RETURN 'private';
  END
  $$;
--> statement-breakpoint

REVOKE ALL ON FUNCTION
  app_private.week_private_notice(uuid),
  app_private.week_make_private(uuid, uuid, jsonb)
  FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION
  app_private.week_private_notice(uuid),
  app_private.week_make_private(uuid, uuid, jsonb)
  TO rift_app;
