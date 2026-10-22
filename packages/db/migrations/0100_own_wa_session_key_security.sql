-- One data key per own-WhatsApp session (ADR-0030 §3, Adarsh 2026-10-22). The gateway makes it at
-- the session's first start (one KMS GenerateDataKey), keeps it wrapped in `own_wa_links.auth_key`
-- and unwraps it once per start; every `own_wa_auth` value is then sealed locally with it, so a
-- busy account no longer calls KMS per Signal key write. One key for the session's whole life: a
-- new pairing is a new session id with no key, and unlink (and every other end) clears it with
-- the session keys. `own_wa_end` and `own_wa_request_link` copied from 0096.

CREATE OR REPLACE FUNCTION app_private.own_wa_end(p_user uuid, p_reason text) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  DECLARE v_session uuid;
  BEGIN
    UPDATE app.own_wa_links l
      SET status = 'ended', ended_at = now(), end_reason = p_reason,
          pairing_qr = NULL, pairing_code = NULL, pairing_expires_at = NULL, auth_key = NULL
      WHERE l.user_id = p_user AND l.status <> 'ended'
      RETURNING l.session_id INTO v_session;
    IF v_session IS NULL THEN
      RETURN NULL;
    END IF;
    DELETE FROM app.own_wa_auth a WHERE a.session_id = v_session;
    UPDATE app.own_wa_chats c
      SET disconnected_at = now(), gap_from = coalesce(c.gap_from, now()), gap_to = NULL
      WHERE c.user_id = p_user AND c.picked AND c.disconnected_at IS NULL;
    INSERT INTO app.audit_events (id, user_id, actor, type, data)
      VALUES (uuidv7(), p_user, CASE WHEN p_reason = 'unlinked' THEN 'user' ELSE 'system' END,
              'own_wa.unlinked', jsonb_build_object('reason', p_reason));
    RETURN v_session;
  END
  $$;
--> statement-breakpoint

CREATE OR REPLACE FUNCTION app_private.own_wa_request_link(p_method text) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  DECLARE
    v_me uuid := app_private.own_wa_parent();
    v_session uuid := uuidv7();
  BEGIN
    IF p_method IS NULL OR p_method NOT IN ('qr', 'code') THEN
      RAISE EXCEPTION 'own_wa: bad_method' USING ERRCODE = 'invalid_parameter_value';
    END IF;
    IF NOT EXISTS (
      SELECT 1 FROM app.channel_identities i
      WHERE i.user_id = v_me AND i.channel = 'whatsapp' AND i.verified_at IS NOT NULL
    ) THEN
      RAISE EXCEPTION 'own_wa: no_number' USING ERRCODE = 'invalid_parameter_value';
    END IF;
    PERFORM app_private.own_wa_end(v_me, 'unlinked');
    INSERT INTO app.own_wa_links AS l (user_id, session_id, status, method, requested_at)
      VALUES (v_me, v_session, 'pairing', p_method, now())
    ON CONFLICT (user_id) DO UPDATE
      SET session_id = excluded.session_id, status = 'pairing', method = excluded.method,
          requested_at = now(), linked_at = NULL, ended_at = NULL, end_reason = NULL,
          pairing_qr = NULL, pairing_code = NULL, pairing_expires_at = NULL, auth_key = NULL;
    RETURN v_session;
  END
  $$;
--> statement-breakpoint

-- Gateway: the session's wrapped data key, while the session is pairing or linked.
CREATE FUNCTION app_private.gw_own_wa_auth_key_get(p_session uuid) RETURNS text
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  BEGIN
    RETURN (SELECT l.auth_key FROM app.own_wa_links l
            WHERE l.session_id = p_session AND l.status IN ('pairing', 'linked'));
  END
  $$;
--> statement-breakpoint

-- Gateway: keep a newly made wrapped key, unless the session already has one (never replaced:
-- no rotation). Returns the session's key, which may be another gateway's, or NULL when the
-- session is no longer pairing or linked.
CREATE FUNCTION app_private.gw_own_wa_auth_key_set(p_session uuid, p_key text) RETURNS text
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  DECLARE v_key text;
  BEGIN
    IF p_key IS NULL OR btrim(p_key) = '' THEN
      RAISE EXCEPTION 'gw_own_wa_auth_key_set: no key';
    END IF;
    UPDATE app.own_wa_links l SET auth_key = coalesce(l.auth_key, p_key)
      WHERE l.session_id = p_session AND l.status IN ('pairing', 'linked')
      RETURNING l.auth_key INTO v_key;
    RETURN v_key;
  END
  $$;
--> statement-breakpoint

REVOKE ALL ON FUNCTION
  app_private.gw_own_wa_auth_key_get(uuid),
  app_private.gw_own_wa_auth_key_set(uuid, text)
  FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION
  app_private.gw_own_wa_auth_key_get(uuid),
  app_private.gw_own_wa_auth_key_set(uuid, text)
  TO rift_app;
