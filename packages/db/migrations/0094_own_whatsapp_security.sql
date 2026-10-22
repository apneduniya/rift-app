-- "Your own WhatsApp" (ADR-0029): a parent's own account as a read-only linked device, the groups
-- they picked and those groups' messages. Every table is system-only: RLS forced, no policies, no
-- table grants. Each caller reaches them only through these functions:
--   portal (current user):   own_wa_request_link, own_wa_state, own_wa_chats_mine,
--                            own_wa_set_picked, own_wa_unlink, own_wa_forget
--   toolhost (current user): own_wa_messages_for_me
--   gateway (system):        gw_own_wa_sessions, gw_own_wa_auth_get/set/delete, gw_own_wa_pairing,
--                            gw_own_wa_linked, gw_own_wa_picked, gw_own_wa_resume,
--                            gw_own_wa_gap_closed, gw_own_wa_chats_sync, gw_own_wa_ingest,
--                            gw_own_wa_revoke, gw_own_wa_edit, gw_own_wa_ended, gw_own_wa_purge
-- Only parents (admin, co-admin) link; anyone may still read, unpick and delete what they own.
-- Unlink wipes the session keys and keeps stored messages; the chats are marked disconnected.
ALTER TABLE app.own_wa_links FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE app.own_wa_auth FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE app.own_wa_chats FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE app.own_wa_messages FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE TRIGGER own_wa_links_touch BEFORE UPDATE ON app.own_wa_links
  FOR EACH ROW EXECUTE FUNCTION app_private.touch_updated_at();
--> statement-breakpoint
CREATE TRIGGER own_wa_auth_touch BEFORE UPDATE ON app.own_wa_auth
  FOR EACH ROW EXECUTE FUNCTION app_private.touch_updated_at();
--> statement-breakpoint

-- The current user, if they are a parent (admin or co-admin) of a family; else `own_wa: not_allowed`.
CREATE FUNCTION app_private.own_wa_parent() RETURNS uuid
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  DECLARE v_me uuid := app_private.current_user_id();
  BEGIN
    IF v_me IS NULL OR NOT EXISTS (
      SELECT 1 FROM app.household_members m
      WHERE m.user_id = v_me AND m.role IN ('admin', 'co_admin')
    ) THEN
      RAISE EXCEPTION 'own_wa: not_allowed' USING ERRCODE = 'insufficient_privilege';
    END IF;
    RETURN v_me;
  END
  $$;
--> statement-breakpoint

-- Ends a person's session (internal): keys wiped at once, pairing cleared, chats still being read
-- become disconnected from now (a possible gap starts here). Stored messages are kept.
CREATE FUNCTION app_private.own_wa_end(p_user uuid, p_reason text) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  DECLARE v_session uuid;
  BEGIN
    UPDATE app.own_wa_links l
      SET status = 'ended', ended_at = now(), end_reason = p_reason,
          pairing_qr = NULL, pairing_code = NULL, pairing_expires_at = NULL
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

-- Portal: start pairing (QR, or a code for the person's own verified number). Ends any session
-- they had first. Returns the new session id.
CREATE FUNCTION app_private.own_wa_request_link(p_method text) RETURNS uuid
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
          pairing_qr = NULL, pairing_code = NULL, pairing_expires_at = NULL;
    RETURN v_session;
  END
  $$;
--> statement-breakpoint

-- Portal: the current user's link. The QR and code only while they are fresh.
CREATE FUNCTION app_private.own_wa_state()
  RETURNS TABLE (status text, method text, pairing_qr text, pairing_code text,
                 pairing_expires_at timestamptz, linked_at timestamptz, ended_at timestamptz,
                 end_reason text)
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  #variable_conflict use_column
  BEGIN
    RETURN QUERY
      SELECT l.status, l.method,
             CASE WHEN l.pairing_expires_at > now() THEN l.pairing_qr END,
             CASE WHEN l.pairing_expires_at > now() THEN l.pairing_code END,
             CASE WHEN l.pairing_expires_at > now() THEN l.pairing_expires_at END,
             l.linked_at, l.ended_at, l.end_reason
      FROM app.own_wa_links l WHERE l.user_id = app_private.current_user_id();
  END
  $$;
--> statement-breakpoint

-- Portal: the current user's groups, picked first, with what is stored from each.
CREATE FUNCTION app_private.own_wa_chats_mine()
  RETURNS TABLE (id uuid, name text, size integer, picked boolean, disconnected_at timestamptz,
                 gap_from timestamptz, gap_to timestamptz, message_count bigint,
                 last_message_at timestamptz)
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  #variable_conflict use_column
  BEGIN
    RETURN QUERY
      SELECT c.id, c.name, c.size, c.picked, c.disconnected_at, c.gap_from, c.gap_to,
             (SELECT count(*) FROM app.own_wa_messages m WHERE m.chat_id = c.id),
             (SELECT max(m.sent_at) FROM app.own_wa_messages m WHERE m.chat_id = c.id)
      FROM app.own_wa_chats c
      WHERE c.user_id = app_private.current_user_id()
      ORDER BY c.picked DESC, lower(c.name), c.id;
  END
  $$;
--> statement-breakpoint

-- Portal: the full set of groups Otie may read (default none). Picking needs a parent; unpicking
-- marks a chat disconnected and keeps what was stored. A chat picked again after a pause records
-- the pause as a possible gap.
CREATE FUNCTION app_private.own_wa_set_picked(p_chat_ids uuid[]) RETURNS integer
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  DECLARE
    v_me uuid := app_private.current_user_id();
    v_linked boolean;
    v_count integer;
  BEGIN
    IF v_me IS NULL THEN
      RAISE EXCEPTION 'own_wa: not_allowed' USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF cardinality(coalesce(p_chat_ids, '{}')) > 0 THEN
      PERFORM app_private.own_wa_parent();
    END IF;
    IF EXISTS (
      SELECT 1 FROM unnest(coalesce(p_chat_ids, '{}')) AS u(cid)
      WHERE NOT EXISTS (SELECT 1 FROM app.own_wa_chats c WHERE c.id = u.cid AND c.user_id = v_me)
    ) THEN
      RAISE EXCEPTION 'own_wa: unknown_chat' USING ERRCODE = 'invalid_parameter_value';
    END IF;
    v_linked := EXISTS (SELECT 1 FROM app.own_wa_links l WHERE l.user_id = v_me AND l.status = 'linked');
    -- Unpicked: no longer read, stored messages kept.
    UPDATE app.own_wa_chats c
      SET picked = false, disconnected_at = coalesce(c.disconnected_at, now()),
          gap_from = coalesce(c.gap_from, now()), gap_to = NULL
      WHERE c.user_id = v_me AND c.picked AND NOT (c.id = ANY (coalesce(p_chat_ids, '{}')));
    -- Picked: read from now while linked; a chat that was paused gets its pause as a gap.
    UPDATE app.own_wa_chats c
      SET picked = true, picked_at = coalesce(c.picked_at, now()),
          disconnected_at = CASE WHEN v_linked THEN NULL ELSE coalesce(c.disconnected_at, now()) END,
          gap_to = CASE WHEN v_linked AND c.gap_from IS NOT NULL AND c.cursor_at IS NOT NULL
                        THEN now() ELSE c.gap_to END,
          gap_from = CASE WHEN v_linked AND c.cursor_at IS NULL THEN NULL ELSE c.gap_from END
      WHERE c.user_id = v_me AND c.id = ANY (coalesce(p_chat_ids, '{}')) AND NOT c.picked;
    SELECT count(*) INTO v_count FROM app.own_wa_chats c WHERE c.user_id = v_me AND c.picked;
    INSERT INTO app.audit_events (id, user_id, actor, type, data)
      VALUES (uuidv7(), v_me, 'user', 'own_wa.picked', jsonb_build_object('picked', v_count));
    RETURN v_count;
  END
  $$;
--> statement-breakpoint

-- Portal: unlink. Keys wiped at once; stored messages and picks kept (chats disconnected). The
-- gateway closes the live socket (logging the device out) when it sees the session gone.
CREATE FUNCTION app_private.own_wa_unlink() RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  DECLARE v_me uuid := app_private.current_user_id();
  BEGIN
    IF v_me IS NULL THEN
      RAISE EXCEPTION 'own_wa: not_allowed' USING ERRCODE = 'insufficient_privilege';
    END IF;
    RETURN app_private.own_wa_end(v_me, 'unlinked');
  END
  $$;
--> statement-breakpoint

-- Portal: erase saved messages, from one chat or (NULL) all. Cursors reset; an unpicked chat's row
-- (its name) goes too. Items already on family pages are the family's data and stay.
CREATE FUNCTION app_private.own_wa_forget(p_chat uuid) RETURNS integer
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  DECLARE
    v_me uuid := app_private.current_user_id();
    v_count integer;
  BEGIN
    IF v_me IS NULL THEN
      RAISE EXCEPTION 'own_wa: not_allowed' USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF p_chat IS NOT NULL AND NOT EXISTS (
      SELECT 1 FROM app.own_wa_chats c WHERE c.id = p_chat AND c.user_id = v_me
    ) THEN
      RAISE EXCEPTION 'own_wa: unknown_chat' USING ERRCODE = 'invalid_parameter_value';
    END IF;
    DELETE FROM app.own_wa_messages m
      WHERE m.user_id = v_me AND (p_chat IS NULL OR m.chat_id = p_chat);
    GET DIAGNOSTICS v_count = ROW_COUNT;
    DELETE FROM app.own_wa_chats c
      WHERE c.user_id = v_me AND (p_chat IS NULL OR c.id = p_chat) AND NOT c.picked;
    UPDATE app.own_wa_chats c
      SET cursor_at = NULL, cursor_id = NULL, gap_from = NULL, gap_to = NULL
      WHERE c.user_id = v_me AND (p_chat IS NULL OR c.id = p_chat);
    INSERT INTO app.audit_events (id, user_id, actor, type, data)
      VALUES (uuidv7(), v_me, 'user', 'own_wa.deleted',
              jsonb_build_object('scope', CASE WHEN p_chat IS NULL THEN 'all' ELSE 'chat' END,
                                 'messages', v_count));
    RETURN v_count;
  END
  $$;
--> statement-breakpoint

-- Toolhost (current user): the newest stored messages of the caller's own chats, picked or
-- disconnected, since a time; one chat or all. Outside content: the tool fences and taints it.
CREATE FUNCTION app_private.own_wa_messages_for_me(p_chat uuid, p_since timestamptz, p_limit integer)
  RETURNS TABLE (chat_id uuid, chat_name text, picked boolean, disconnected_at timestamptz,
                 gap_from timestamptz, gap_to timestamptz, sender text, from_me boolean,
                 text text, sent_at timestamptz)
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  #variable_conflict use_column
  BEGIN
    RETURN QUERY
      SELECT c.id, c.name, c.picked, c.disconnected_at, c.gap_from, c.gap_to, m.sender,
             m.from_me, m.text, m.sent_at
      FROM app.own_wa_messages m JOIN app.own_wa_chats c ON c.id = m.chat_id
      WHERE m.user_id = app_private.current_user_id()
        AND c.user_id = app_private.current_user_id()
        AND (p_chat IS NULL OR c.id = p_chat)
        AND m.sent_at >= p_since
      ORDER BY m.sent_at DESC, m.id DESC
      LIMIT least(greatest(coalesce(p_limit, 0), 0), 500);
  END
  $$;
--> statement-breakpoint

-- Gateway: sessions to run (pairing or linked), with the number the account must have.
CREATE FUNCTION app_private.gw_own_wa_sessions()
  RETURNS TABLE (user_id uuid, session_id uuid, lock_no integer, status text, method text,
                 own_number text, requested_at timestamptz)
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  #variable_conflict use_column
  BEGIN
    RETURN QUERY
      SELECT l.user_id, l.session_id, l.lock_no, l.status, l.method,
             (SELECT i.external_id FROM app.channel_identities i
               WHERE i.user_id = l.user_id AND i.channel = 'whatsapp' AND i.verified_at IS NOT NULL
               ORDER BY i.verified_at DESC LIMIT 1),
             l.requested_at
      FROM app.own_wa_links l WHERE l.status IN ('pairing', 'linked')
      ORDER BY l.lock_no;
  END
  $$;
--> statement-breakpoint

CREATE FUNCTION app_private.gw_own_wa_auth_get(p_session uuid, p_keys text[])
  RETURNS TABLE (key text, value_ct text)
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  #variable_conflict use_column
  BEGIN
    RETURN QUERY SELECT a.key, a.value_ct FROM app.own_wa_auth a
      WHERE a.session_id = p_session AND a.key = ANY (p_keys);
  END
  $$;
--> statement-breakpoint

-- Writes only while the session is pairing or linked: a socket still open after an unlink can't
-- write keys back. Returns false when refused.
CREATE FUNCTION app_private.gw_own_wa_auth_set(p_session uuid, p_keys text[], p_values text[])
  RETURNS boolean
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  BEGIN
    IF cardinality(p_keys) IS DISTINCT FROM cardinality(p_values) THEN
      RAISE EXCEPTION 'gw_own_wa_auth_set: keys and values differ in length';
    END IF;
    -- Lock the link row so an unlink can't interleave with this write.
    PERFORM 1 FROM app.own_wa_links l
      WHERE l.session_id = p_session AND l.status IN ('pairing', 'linked') FOR SHARE;
    IF NOT FOUND THEN
      RETURN false;
    END IF;
    INSERT INTO app.own_wa_auth AS a (session_id, key, value_ct)
      SELECT p_session, k, v FROM unnest(p_keys, p_values) AS u(k, v)
    ON CONFLICT (session_id, key) DO UPDATE SET value_ct = excluded.value_ct;
    RETURN true;
  END
  $$;
--> statement-breakpoint

CREATE FUNCTION app_private.gw_own_wa_auth_delete(p_session uuid, p_keys text[]) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  BEGIN
    DELETE FROM app.own_wa_auth a WHERE a.session_id = p_session AND a.key = ANY (p_keys);
  END
  $$;
--> statement-breakpoint

-- Gateway: the current QR string or pairing code for the owner's portal, for a short time.
CREATE FUNCTION app_private.gw_own_wa_pairing(p_session uuid, p_qr text, p_code text,
                                              p_expires timestamptz) RETURNS boolean
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  BEGIN
    UPDATE app.own_wa_links l
      SET pairing_qr = p_qr, pairing_code = p_code, pairing_expires_at = p_expires
      WHERE l.session_id = p_session AND l.status = 'pairing';
    RETURN FOUND;
  END
  $$;
--> statement-breakpoint

-- Gateway: pairing finished with this account number. Only the person's own verified number may
-- link; another account ends the session (`other_account`). On success, picked chats resume:
-- their pause becomes a possible gap until history fills it.
CREATE FUNCTION app_private.gw_own_wa_linked(p_session uuid, p_number text) RETURNS text
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  DECLARE
    v_user uuid;
    v_was text;
  BEGIN
    SELECT l.user_id, l.status INTO v_user, v_was FROM app.own_wa_links l
      WHERE l.session_id = p_session AND l.status IN ('pairing', 'linked') FOR UPDATE;
    IF v_user IS NULL THEN
      RETURN 'gone';
    END IF;
    IF NOT EXISTS (
      SELECT 1 FROM app.channel_identities i
      WHERE i.user_id = v_user AND i.channel = 'whatsapp' AND i.verified_at IS NOT NULL
        AND i.external_id = p_number
    ) THEN
      PERFORM app_private.own_wa_end(v_user, 'other_account');
      RETURN 'other_account';
    END IF;
    UPDATE app.own_wa_links l
      SET status = 'linked', linked_at = coalesce(l.linked_at, now()),
          pairing_qr = NULL, pairing_code = NULL, pairing_expires_at = NULL
      WHERE l.session_id = p_session;
    UPDATE app.own_wa_chats c
      SET disconnected_at = NULL,
          gap_from = CASE WHEN c.cursor_at IS NULL THEN NULL ELSE coalesce(c.gap_from, c.disconnected_at) END,
          gap_to = CASE WHEN c.cursor_at IS NULL THEN NULL ELSE now() END
      WHERE c.user_id = v_user AND c.picked AND c.disconnected_at IS NOT NULL;
    -- Recorded once, when pairing finishes; a reconnect of a linked session is not a new consent.
    IF v_was = 'pairing' THEN
      INSERT INTO app.audit_events (id, user_id, actor, type, data)
        VALUES (uuidv7(), v_user, 'system', 'own_wa.linked', '{}'::jsonb);
    END IF;
    RETURN 'linked';
  END
  $$;
--> statement-breakpoint

-- Gateway: the groups it may store messages from (picked and not disconnected).
CREATE FUNCTION app_private.gw_own_wa_picked(p_session uuid) RETURNS SETOF text
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  BEGIN
    RETURN QUERY
      SELECT c.jid FROM app.own_wa_chats c JOIN app.own_wa_links l ON l.user_id = c.user_id
      WHERE l.session_id = p_session AND l.status = 'linked' AND c.picked
        AND c.disconnected_at IS NULL;
  END
  $$;
--> statement-breakpoint

-- Gateway: where each resumed chat left off, for the relink's history sync.
CREATE FUNCTION app_private.gw_own_wa_resume(p_session uuid)
  RETURNS TABLE (jid text, cursor_at timestamptz, cursor_id text, gap_to timestamptz)
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  #variable_conflict use_column
  BEGIN
    RETURN QUERY
      SELECT c.jid, c.cursor_at, c.cursor_id, c.gap_to
      FROM app.own_wa_chats c JOIN app.own_wa_links l ON l.user_id = c.user_id
      WHERE l.session_id = p_session AND l.status = 'linked' AND c.picked
        AND c.disconnected_at IS NULL AND c.cursor_at IS NOT NULL;
  END
  $$;
--> statement-breakpoint

-- Gateway: history reached back to the cursor, so nothing is missing for that chat.
CREATE FUNCTION app_private.gw_own_wa_gap_closed(p_session uuid, p_jid text) RETURNS boolean
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  BEGIN
    UPDATE app.own_wa_chats c SET gap_from = NULL, gap_to = NULL
      FROM app.own_wa_links l
      WHERE l.session_id = p_session AND l.status = 'linked' AND c.user_id = l.user_id
        AND c.jid = p_jid;
    RETURN FOUND;
  END
  $$;
--> statement-breakpoint

-- Gateway: the account's groups (name and size only). Groups the Otie number is in are left out:
-- the gateway already reads those (ADR-0002 §7).
CREATE FUNCTION app_private.gw_own_wa_chats_sync(p_session uuid, p_jids text[], p_names text[],
                                                 p_sizes integer[]) RETURNS integer
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  DECLARE
    v_user uuid;
    v_count integer;
  BEGIN
    IF cardinality(p_jids) IS DISTINCT FROM cardinality(p_names)
       OR cardinality(p_jids) IS DISTINCT FROM cardinality(p_sizes) THEN
      RAISE EXCEPTION 'gw_own_wa_chats_sync: arrays differ in length';
    END IF;
    SELECT l.user_id INTO v_user FROM app.own_wa_links l
      WHERE l.session_id = p_session AND l.status = 'linked';
    IF v_user IS NULL THEN
      RETURN 0;
    END IF;
    INSERT INTO app.own_wa_chats AS c (user_id, jid, name, size, listed_at)
      SELECT v_user, u.j, left(coalesce(nullif(btrim(u.n), ''), 'Unnamed group'), 120), u.s, now()
      FROM unnest(p_jids, p_names, p_sizes) AS u(j, n, s)
      WHERE u.j LIKE '%@g.us'
        AND NOT EXISTS (SELECT 1 FROM app.chat_groups g WHERE g.external_id = u.j AND g.left_at IS NULL)
    ON CONFLICT (user_id, jid) DO UPDATE
      SET name = excluded.name, size = excluded.size, listed_at = now();
    GET DIAGNOSTICS v_count = ROW_COUNT;
    RETURN v_count;
  END
  $$;
--> statement-breakpoint

-- Gateway: store one message. Refused (false) unless the session is linked and the chat is picked
-- and not disconnected: the allowlist holds here even if the gateway is wrong. Duplicates (same
-- WhatsApp id in the chat) are ignored. The cursor moves to the newest stored message.
CREATE FUNCTION app_private.gw_own_wa_ingest(p_session uuid, p_jid text, p_wa_id text,
                                             p_sender text, p_from_me boolean, p_text text,
                                             p_sent_at timestamptz) RETURNS boolean
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  DECLARE
    v_chat app.own_wa_chats%ROWTYPE;
    v_id uuid;
  BEGIN
    SELECT c.* INTO v_chat FROM app.own_wa_chats c JOIN app.own_wa_links l ON l.user_id = c.user_id
      WHERE l.session_id = p_session AND l.status = 'linked' AND c.jid = p_jid AND c.picked
        AND c.disconnected_at IS NULL
      FOR UPDATE OF c;
    IF v_chat.id IS NULL THEN
      RETURN false;
    END IF;
    INSERT INTO app.own_wa_messages (chat_id, user_id, wa_id, sender, from_me, text, sent_at)
      VALUES (v_chat.id, v_chat.user_id, p_wa_id, left(coalesce(nullif(btrim(p_sender), ''), 'Someone'), 60),
              coalesce(p_from_me, false), left(p_text, 4000), p_sent_at)
    ON CONFLICT (chat_id, wa_id) DO NOTHING
    RETURNING id INTO v_id;
    IF v_id IS NULL THEN
      RETURN false;
    END IF;
    IF v_chat.cursor_at IS NULL OR p_sent_at >= v_chat.cursor_at THEN
      UPDATE app.own_wa_chats c SET cursor_at = p_sent_at, cursor_id = p_wa_id WHERE c.id = v_chat.id;
    END IF;
    RETURN true;
  END
  $$;
--> statement-breakpoint

-- Gateway: "delete for everyone" deletes Otie's stored copy, whatever the chat's state.
CREATE FUNCTION app_private.gw_own_wa_revoke(p_session uuid, p_jid text, p_wa_id text) RETURNS boolean
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  BEGIN
    DELETE FROM app.own_wa_messages m
      USING app.own_wa_chats c, app.own_wa_links l
      WHERE l.session_id = p_session AND c.user_id = l.user_id AND c.jid = p_jid
        AND m.chat_id = c.id AND m.wa_id = p_wa_id;
    RETURN FOUND;
  END
  $$;
--> statement-breakpoint

-- Gateway: an edit replaces the stored text.
CREATE FUNCTION app_private.gw_own_wa_edit(p_session uuid, p_jid text, p_wa_id text, p_text text)
  RETURNS boolean
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  BEGIN
    UPDATE app.own_wa_messages m SET text = left(p_text, 4000), edited_at = now()
      FROM app.own_wa_chats c, app.own_wa_links l
      WHERE l.session_id = p_session AND c.user_id = l.user_id AND c.jid = p_jid
        AND m.chat_id = c.id AND m.wa_id = p_wa_id;
    RETURN FOUND;
  END
  $$;
--> statement-breakpoint

-- Gateway: the session ended on WhatsApp's side (logged out from the phone: 401; forbidden: 403;
-- pairing timed out). Same as an unlink: keys wiped, messages kept.
CREATE FUNCTION app_private.gw_own_wa_ended(p_session uuid, p_reason text) RETURNS boolean
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  DECLARE v_user uuid;
  BEGIN
    IF p_reason NOT IN ('logged_out', 'forbidden', 'pair_expired') THEN
      RAISE EXCEPTION 'gw_own_wa_ended: bad reason';
    END IF;
    SELECT l.user_id INTO v_user FROM app.own_wa_links l WHERE l.session_id = p_session;
    IF v_user IS NULL THEN
      RETURN false;
    END IF;
    RETURN app_private.own_wa_end(v_user, p_reason) IS NOT NULL;
  END
  $$;
--> statement-breakpoint

-- Gateway sweep: messages older than the retention window go (picked or disconnected; the cursor
-- is on the chat row and stays), and pairings nobody finished within 5 minutes end.
CREATE FUNCTION app_private.gw_own_wa_purge(p_days integer) RETURNS integer
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  DECLARE
    v_count integer;
    v_user uuid;
  BEGIN
    IF p_days IS NULL OR p_days < 1 THEN
      RAISE EXCEPTION 'gw_own_wa_purge: retention must be at least a day';
    END IF;
    DELETE FROM app.own_wa_messages m WHERE m.sent_at < now() - make_interval(days => p_days);
    GET DIAGNOSTICS v_count = ROW_COUNT;
    FOR v_user IN
      SELECT l.user_id FROM app.own_wa_links l
      WHERE l.status = 'pairing' AND l.requested_at < now() - interval '5 minutes'
    LOOP
      PERFORM app_private.own_wa_end(v_user, 'pair_expired');
    END LOOP;
    RETURN v_count;
  END
  $$;
--> statement-breakpoint

REVOKE ALL ON FUNCTION
  app_private.own_wa_parent(),
  app_private.own_wa_end(uuid, text),
  app_private.own_wa_request_link(text),
  app_private.own_wa_state(),
  app_private.own_wa_chats_mine(),
  app_private.own_wa_set_picked(uuid[]),
  app_private.own_wa_unlink(),
  app_private.own_wa_forget(uuid),
  app_private.own_wa_messages_for_me(uuid, timestamptz, integer),
  app_private.gw_own_wa_sessions(),
  app_private.gw_own_wa_auth_get(uuid, text[]),
  app_private.gw_own_wa_auth_set(uuid, text[], text[]),
  app_private.gw_own_wa_auth_delete(uuid, text[]),
  app_private.gw_own_wa_pairing(uuid, text, text, timestamptz),
  app_private.gw_own_wa_linked(uuid, text),
  app_private.gw_own_wa_picked(uuid),
  app_private.gw_own_wa_resume(uuid),
  app_private.gw_own_wa_gap_closed(uuid, text),
  app_private.gw_own_wa_chats_sync(uuid, text[], text[], integer[]),
  app_private.gw_own_wa_ingest(uuid, text, text, text, boolean, text, timestamptz),
  app_private.gw_own_wa_revoke(uuid, text, text),
  app_private.gw_own_wa_edit(uuid, text, text, text),
  app_private.gw_own_wa_ended(uuid, text),
  app_private.gw_own_wa_purge(integer)
  FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION
  app_private.own_wa_request_link(text),
  app_private.own_wa_state(),
  app_private.own_wa_chats_mine(),
  app_private.own_wa_set_picked(uuid[]),
  app_private.own_wa_unlink(),
  app_private.own_wa_forget(uuid),
  app_private.own_wa_messages_for_me(uuid, timestamptz, integer),
  app_private.gw_own_wa_sessions(),
  app_private.gw_own_wa_auth_get(uuid, text[]),
  app_private.gw_own_wa_auth_set(uuid, text[], text[]),
  app_private.gw_own_wa_auth_delete(uuid, text[]),
  app_private.gw_own_wa_pairing(uuid, text, text, timestamptz),
  app_private.gw_own_wa_linked(uuid, text),
  app_private.gw_own_wa_picked(uuid),
  app_private.gw_own_wa_resume(uuid),
  app_private.gw_own_wa_gap_closed(uuid, text),
  app_private.gw_own_wa_chats_sync(uuid, text[], text[], integer[]),
  app_private.gw_own_wa_ingest(uuid, text, text, text, boolean, text, timestamptz),
  app_private.gw_own_wa_revoke(uuid, text, text),
  app_private.gw_own_wa_edit(uuid, text, text, text),
  app_private.gw_own_wa_ended(uuid, text),
  app_private.gw_own_wa_purge(integer)
  TO rift_app;
