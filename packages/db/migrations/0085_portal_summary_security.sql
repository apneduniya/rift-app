-- A school portal read's result as a proper summary (live run 2, scenario 10).

-- gw_finish_outbox: an outbox payload Otie built from outside content (`untrusted`, today only
-- "school portal") is stored with that mark, so later turns fence it and count it as taint.
CREATE OR REPLACE FUNCTION app_private.gw_finish_outbox(
  p_id uuid, p_status app.outbox_status, p_channel_message_id text, p_error text, p_message_id uuid
) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  DECLARE
    v app.outbox_messages%ROWTYPE;
    v_emoji text;
    v_untrusted text;
  BEGIN
    IF p_status NOT IN ('queued', 'sent', 'failed', 'blocked') THEN
      RAISE EXCEPTION 'gw_finish_outbox: bad status %', p_status;
    END IF;
    UPDATE app.outbox_messages SET status = p_status, channel_message_id = p_channel_message_id, error = p_error
    WHERE id = p_id AND status = 'sending'
    RETURNING * INTO v;
    IF FOUND AND p_status = 'sent' THEN
      v_emoji := v.payload->'reaction'->>'emoji';
      -- Any mark at all is kept as outside content; only the known label is stored as is.
      v_untrusted := CASE WHEN v.payload->'untrusted' IS NOT NULL THEN 'school portal' END;
      INSERT INTO app.messages (id, conversation_id, direction, channel_message_id, text, reaction,
        reply_to_channel_message_id, untrusted_source, sent_at)
      VALUES (p_message_id, v.conversation_id, 'outbound', p_channel_message_id,
        CASE WHEN v_emoji IS NULL THEN coalesce(v.payload->>'text', '') ELSE '[reacted ' || v_emoji || ']' END,
        v_emoji, v.payload->'reaction'->>'messageId', v_untrusted, now())
      ON CONFLICT (conversation_id, channel_message_id) DO NOTHING;
    END IF;
  END
  $$;
--> statement-breakpoint

-- The asker's view of a task, plus whether its login check was sent to them: the tool then says
-- "I've sent you the link" instead of pointing at "the parent who saved the login".
DROP FUNCTION app_private.browser_task_view(uuid);
--> statement-breakpoint
CREATE FUNCTION app_private.browser_task_view(p_task uuid)
  RETURNS TABLE (state text, result text, check_id uuid, member_id uuid, check_to_me boolean)
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  #variable_conflict use_column
  BEGIN
    RETURN QUERY
      SELECT t.state, t.result, c.id, i.member_id, coalesce(c.user_id = t.requested_by, false)
      FROM app.browser_tasks t JOIN app.vault_items i ON i.id = t.item_id
      LEFT JOIN app.vault_checks c ON c.task_id = t.id
      WHERE t.id = p_task AND t.requested_by = app_private.current_user_id();
  END
  $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_private.browser_task_view(uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_private.browser_task_view(uuid) TO rift_app;
--> statement-breakpoint

-- Worker (system), before it finishes a read: what the login's last good read had (to mark what's
-- new; nothing is new on a first read) and the asker's time zone (for due dates in the summary).
CREATE FUNCTION app_private.browser_task_known(p_task uuid)
  RETURNS TABLE (read_before boolean, external_ids text[], time_zone text)
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  #variable_conflict use_column
  BEGIN
    IF app_private.current_user_id() IS NOT NULL THEN
      RETURN; -- the worker's system path only
    END IF;
    RETURN QUERY
      SELECT i.last_read_ok_at IS NOT NULL,
             coalesce((SELECT array_agg(s.external_id) FROM app.school_portal_items s
                       WHERE s.item_id = i.id AND s.removed_at IS NULL), '{}'::text[]),
             u.time_zone
      FROM app.browser_tasks t
      JOIN app.vault_items i ON i.id = t.item_id
      JOIN app.users u ON u.id = t.requested_by
      WHERE t.id = p_task;
  END
  $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_private.browser_task_known(uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_private.browser_task_known(uuid) TO rift_app;
