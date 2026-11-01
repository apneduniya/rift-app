-- Giving a family task to someone else in chat (ADR-0034 follow-up). The tool asks first (a card:
-- `whatsapp.send` to that person); this runs after the yes. The caller must see the task, and a
-- private one must be their own (giving it away makes it a family task). The new person must be
-- in the same family with an account. Code wrote `p_text`; it is queued in their own chat if they
-- have one (reply-first). Returns `told`, `assigned` (to the caller themselves, or the person has
-- no chat with Otie yet), `not_allowed` or `gone`.
CREATE FUNCTION app_private.family_task_assign(p_id uuid, p_user uuid, p_text text) RETURNS text
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  DECLARE
    v_me uuid := app_private.current_user_id();
    v_task app.family_tasks%ROWTYPE;
  BEGIN
    SELECT * INTO v_task FROM app.family_tasks t WHERE t.id = p_id AND t.done_at IS NULL FOR UPDATE;
    IF NOT FOUND OR v_me IS NULL OR NOT app_private.family_task_visible(v_task) THEN
      RETURN 'gone';
    END IF;
    IF v_task.private AND v_task.user_id <> v_me THEN
      RETURN 'not_allowed';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM app.household_members m
                   WHERE m.user_id = p_user AND m.household_id = v_task.household_id) THEN
      RETURN 'not_allowed';
    END IF;
    UPDATE app.family_tasks
    SET assignee_user_id = p_user, private = (private AND p_user = v_me), updated_at = now()
    WHERE id = p_id;
    IF p_user = v_me OR nullif(btrim(p_text), '') IS NULL
       OR NOT EXISTS (SELECT 1 FROM app.conversations c
                      WHERE c.user_id = p_user AND c.group_id IS NULL) THEN
      RETURN 'assigned';
    END IF;
    PERFORM app_private.family_tell(p_user,
      'task-assign:' || p_id::text || ':' || p_user::text || ':' || extract(epoch FROM now())::text,
      left(p_text, 1000));
    RETURN 'told';
  END
  $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_private.family_task_assign(uuid, uuid, text) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_private.family_task_assign(uuid, uuid, text) TO rift_app;
