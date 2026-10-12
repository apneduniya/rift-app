-- Setup reminder emails (24 h, then 72 h after the last setup activity, then stop) and bounce /
-- complaint suppression (Resend webhook).
ALTER TABLE app.email_sends FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE app.email_suppressions FORCE ROW LEVEL SECURITY;
--> statement-breakpoint

-- Worker: who is due a setup reminder now, across users, and which one (1 or 2). Only accounts
-- still onboarding, with reminders on, a verified address that has not bounced or complained,
-- and setup activity between 24 hours and 30 days ago. Reminder 2 needs 72 hours of quiet and
-- reminder 1 sent at least 48 hours earlier; after it, nothing more. A claimed but unsent
-- reminder (sent_at NULL) is due again, so a failed send is retried.
CREATE FUNCTION app_private.due_setup_reminders(p_limit integer)
  RETURNS TABLE (user_id uuid, email text, display_name text, seq integer)
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  #variable_conflict use_column
  BEGIN
    RETURN QUERY
      WITH c AS (
        SELECT u.id, u.display_name, u.onboarding_activity_at AS active_at,
          (SELECT ue.email FROM app.user_emails ue
            WHERE ue.user_id = u.id ORDER BY ue.verified_at LIMIT 1) AS email,
          (SELECT es.sent_at FROM app.email_sends es
            WHERE es.user_id = u.id AND es.kind = 'setup_reminder_1') AS first_sent,
          EXISTS (SELECT 1 FROM app.email_sends es
            WHERE es.user_id = u.id AND es.kind = 'setup_reminder_2'
              AND es.sent_at IS NOT NULL) AS second_sent
        FROM app.users u
        WHERE u.status = 'onboarding' AND u.setup_reminders_off_at IS NULL
          AND u.onboarding_activity_at <= now() - interval '24 hours'
          AND u.onboarding_activity_at > now() - interval '30 days'
      )
      SELECT c.id, c.email, c.display_name, CASE WHEN c.first_sent IS NULL THEN 1 ELSE 2 END
      FROM c
      WHERE c.email IS NOT NULL
        AND NOT EXISTS (SELECT 1 FROM app.email_suppressions s WHERE s.email = c.email)
        AND (c.first_sent IS NULL
             OR (NOT c.second_sent AND c.active_at <= now() - interval '72 hours'
                 AND c.first_sent <= now() - interval '48 hours'))
      ORDER BY c.active_at
      LIMIT p_limit;
  END
  $$;
--> statement-breakpoint

-- "Stop reminders" (one-click unsubscribe). The caller has verified the signed link for this
-- user; this only turns reminders off and records it.
CREATE FUNCTION app_private.stop_setup_reminders(p_user_id uuid) RETURNS boolean
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  BEGIN
    UPDATE app.users SET setup_reminders_off_at = now()
    WHERE id = p_user_id AND setup_reminders_off_at IS NULL;
    IF FOUND THEN
      INSERT INTO app.audit_events (id, user_id, actor, type, data)
      VALUES (uuidv7(), p_user_id, 'user', 'email.reminders_off', '{}'::jsonb);
    END IF;
    RETURN EXISTS (SELECT 1 FROM app.users WHERE id = p_user_id);
  END
  $$;
--> statement-breakpoint

-- Resend webhook (signature verified by the caller): an address bounced hard, complained or is
-- suppressed. Reminders skip it from now on; a complaint also turns reminders off.
CREATE FUNCTION app_private.suppress_email(p_email text, p_reason text) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  DECLARE v_email text := lower(btrim(p_email));
  BEGIN
    IF p_reason NOT IN ('bounce', 'complaint', 'suppressed') THEN
      RAISE EXCEPTION 'suppress_email: unknown reason';
    END IF;
    INSERT INTO app.email_suppressions (email, reason) VALUES (v_email, p_reason)
    ON CONFLICT (email) DO UPDATE SET reason = excluded.reason;
    IF p_reason = 'complaint' THEN
      UPDATE app.users SET setup_reminders_off_at = coalesce(setup_reminders_off_at, now())
      WHERE id IN (SELECT ue.user_id FROM app.user_emails ue WHERE ue.email = v_email);
    END IF;
  END
  $$;
--> statement-breakpoint

REVOKE ALL ON FUNCTION
  app_private.due_setup_reminders(integer),
  app_private.stop_setup_reminders(uuid),
  app_private.suppress_email(text, text)
  FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION
  app_private.due_setup_reminders(integer),
  app_private.stop_setup_reminders(uuid),
  app_private.suppress_email(text, text)
  TO rift_app;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON app.email_sends TO rift_app;
