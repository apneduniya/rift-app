-- Many linked phones per parent (ADR-0030 as amended by Adarsh, 2026-10-22). A parent may link
-- any WhatsApp they have in hand, as many as they like, and says whose phone it is: theirs
-- (`mine`), a child's in this family (`child`), or someone else's (`other`), with an optional
-- label. Everything that was per person is now per link: chats, cursors, gaps, keys (by session)
-- and the session's data key. A relink re-pairs one of the parent's links (new session id, new
-- data key) and its picked groups resume from their cursors.
--
-- Who may do what (`own_wa_visible_links`):
--   * the linker: everything on their links (the pairing QR and code are theirs alone);
--   * a child's phone: every parent (admin, co-admin) of the family it was linked in may also see
--     it, read it, pick its groups, unlink it and delete what it saved (not relink it);
--   * children never read any of it. Reading needs a parent; a former parent keeps seeing their
--     own links so they can unlink and delete them.
--
-- Refused at pairing: an account already linked and live anywhere in Otie (`already_linked`,
-- found by a SHA-256 of its number, kept only while linked). Otie's own number is refused by the
-- gateway (`otie_number`). There is no number check any more (`other_account` stays readable for
-- old rows), and no need for a verified number of one's own (`no_number` is gone).
--
-- Leaving or removal ends every link the person made, child phones included (`own_wa_end`); a
-- child who leaves or is removed ends their phone's links (`child_left`).
--
-- Bodies copied from 0096, 0098 (end_household_membership) and 0100.

DROP FUNCTION app_private.own_wa_request_link(text);
--> statement-breakpoint
DROP FUNCTION app_private.own_wa_state();
--> statement-breakpoint
DROP FUNCTION app_private.own_wa_chats_mine();
--> statement-breakpoint
DROP FUNCTION app_private.own_wa_set_picked(uuid[]);
--> statement-breakpoint
DROP FUNCTION app_private.own_wa_unlink();
--> statement-breakpoint
DROP FUNCTION app_private.own_wa_forget(uuid);
--> statement-breakpoint
DROP FUNCTION app_private.own_wa_messages_for_me(uuid, timestamptz, integer);
--> statement-breakpoint
DROP FUNCTION app_private.gw_own_wa_sessions();
--> statement-breakpoint

-- Whether this person is a parent (admin or co-admin) of a family.
CREATE FUNCTION app_private.own_wa_is_parent(p_user uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
    SELECT p_user IS NOT NULL AND EXISTS (
      SELECT 1 FROM app.household_members m
      WHERE m.user_id = p_user AND m.role IN ('admin', 'co_admin'))
  $$;
--> statement-breakpoint

-- Portal and toolhost: whether the current user may read (a parent). Children never read.
CREATE FUNCTION app_private.own_wa_can_read() RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog
  AS $$ SELECT app_private.own_wa_is_parent(app_private.current_user_id()) $$;
--> statement-breakpoint

-- The links a person may see and manage: the ones they made, and the child-phone links of the
-- family they are a parent of.
CREATE FUNCTION app_private.own_wa_visible_links(p_user uuid) RETURNS SETOF uuid
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
    SELECT l.id FROM app.own_wa_links l WHERE l.user_id = p_user
    UNION
    SELECT l.id FROM app.own_wa_links l
      JOIN app.household_members m ON m.household_id = l.household_id
      WHERE l.whose = 'child' AND m.user_id = p_user AND m.role IN ('admin', 'co_admin')
  $$;
--> statement-breakpoint

-- The pairing-code number, checked: E.164 for a code, nothing for a QR. `own_wa: bad_number`.
CREATE FUNCTION app_private.own_wa_pairing_number(p_method text, p_number text) RETURNS text
  LANGUAGE plpgsql IMMUTABLE SET search_path = pg_catalog
  AS $$
  BEGIN
    IF p_method = 'qr' THEN
      RETURN NULL;
    END IF;
    IF p_number IS NULL OR p_number !~ '^\+[1-9][0-9]{6,14}$' THEN
      RAISE EXCEPTION 'own_wa: bad_number' USING ERRCODE = 'invalid_parameter_value';
    END IF;
    RETURN p_number;
  END
  $$;
--> statement-breakpoint

-- Ends one link (internal): keys and data key wiped at once, pairing and the typed number
-- cleared, chats still being read become disconnected from now (a possible gap starts here).
-- Stored messages are kept. Returns the ended session id, or NULL if it had already ended.
CREATE FUNCTION app_private.own_wa_end_link(p_link uuid, p_reason text) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  DECLARE
    v_session uuid;
    v_user uuid;
  BEGIN
    UPDATE app.own_wa_links l
      SET status = 'ended', ended_at = now(), end_reason = p_reason,
          pairing_qr = NULL, pairing_code = NULL, pairing_expires_at = NULL,
          pairing_number = NULL, auth_key = NULL, account_hash = NULL
      WHERE l.id = p_link AND l.status <> 'ended'
      RETURNING l.session_id, l.user_id INTO v_session, v_user;
    IF v_session IS NULL THEN
      RETURN NULL;
    END IF;
    DELETE FROM app.own_wa_auth a WHERE a.session_id = v_session;
    UPDATE app.own_wa_chats c
      SET disconnected_at = now(), gap_from = coalesce(c.gap_from, now()), gap_to = NULL
      WHERE c.link_id = p_link AND c.picked AND c.disconnected_at IS NULL;
    INSERT INTO app.audit_events (id, user_id, actor, type, data)
      VALUES (uuidv7(), v_user, CASE WHEN p_reason = 'unlinked' THEN 'user' ELSE 'system' END,
              'own_wa.unlinked', jsonb_build_object('reason', p_reason, 'link', p_link));
    RETURN v_session;
  END
  $$;
--> statement-breakpoint

-- Ends every live link a person made (internal; leaving, removal): child phones too, since their
-- session keys go with them. Returns the last ended session id, or NULL.
CREATE OR REPLACE FUNCTION app_private.own_wa_end(p_user uuid, p_reason text) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  DECLARE
    v_link uuid;
    v_session uuid;
    v_last uuid;
  BEGIN
    FOR v_link IN
      SELECT l.id FROM app.own_wa_links l
      WHERE l.user_id = p_user AND l.status <> 'ended' ORDER BY l.lock_no FOR UPDATE
    LOOP
      v_session := app_private.own_wa_end_link(v_link, p_reason);
      v_last := coalesce(v_session, v_last);
    END LOOP;
    RETURN v_last;
  END
  $$;
--> statement-breakpoint

-- Ends the live links of a child's phone when that child leaves the family or is removed
-- (internal). Returns how many ended.
CREATE FUNCTION app_private.own_wa_end_child(p_member uuid) RETURNS integer
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  DECLARE
    v_link uuid;
    v_count integer := 0;
  BEGIN
    FOR v_link IN
      SELECT l.id FROM app.own_wa_links l
      WHERE l.child_member_id = p_member AND l.status <> 'ended' ORDER BY l.lock_no FOR UPDATE
    LOOP
      IF app_private.own_wa_end_link(v_link, 'child_left') IS NOT NULL THEN
        v_count := v_count + 1;
      END IF;
    END LOOP;
    RETURN v_count;
  END
  $$;
--> statement-breakpoint

-- Portal: link another phone (any WhatsApp the parent has in hand; no limit). `p_whose`: `mine`,
-- `child` (with `p_child`, a child or child profile of their family) or `other`; `p_label` is
-- optional (up to 40 characters). A pairing code needs the account's number (E.164), kept only
-- until the link is made or ends. Returns the new link's id.
CREATE FUNCTION app_private.own_wa_request_link(p_method text, p_whose text, p_child uuid,
                                                p_label text, p_number text) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  DECLARE
    v_me uuid := app_private.own_wa_parent();
    v_household uuid;
    v_label text := nullif(btrim(p_label), '');
    v_number text;
    v_link uuid := uuidv7();
  BEGIN
    IF p_method IS NULL OR p_method NOT IN ('qr', 'code') THEN
      RAISE EXCEPTION 'own_wa: bad_method' USING ERRCODE = 'invalid_parameter_value';
    END IF;
    IF p_whose IS NULL OR p_whose NOT IN ('mine', 'child', 'other') THEN
      RAISE EXCEPTION 'own_wa: bad_whose' USING ERRCODE = 'invalid_parameter_value';
    END IF;
    IF char_length(v_label) > 40 THEN
      RAISE EXCEPTION 'own_wa: bad_label' USING ERRCODE = 'invalid_parameter_value';
    END IF;
    v_number := app_private.own_wa_pairing_number(p_method, p_number);
    SELECT m.household_id INTO v_household FROM app.household_members m
      WHERE m.user_id = v_me AND m.role IN ('admin', 'co_admin') LIMIT 1;
    IF (p_whose = 'child') IS DISTINCT FROM (p_child IS NOT NULL) OR (p_child IS NOT NULL AND NOT EXISTS (
      SELECT 1 FROM app.household_members m
      WHERE m.id = p_child AND m.household_id = v_household AND m.role IN ('child', 'child_profile')
    )) THEN
      RAISE EXCEPTION 'own_wa: unknown_child' USING ERRCODE = 'invalid_parameter_value';
    END IF;
    INSERT INTO app.own_wa_links (id, user_id, whose, child_member_id, household_id, label,
                                  session_id, status, method, pairing_number, requested_at)
      VALUES (v_link, v_me, p_whose, p_child, v_household, v_label, uuidv7(), 'pairing',
              p_method, v_number, now());
    RETURN v_link;
  END
  $$;
--> statement-breakpoint

-- Portal: re-pair one of the parent's own links (a new session id and data key; picked groups
-- resume from their cursors once linked). A live or pairing link is ended first. Only the linker
-- may relink; a child's phone only while that child is still in the linker's family.
CREATE FUNCTION app_private.own_wa_relink(p_link uuid, p_method text, p_number text) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  DECLARE
    v_me uuid := app_private.own_wa_parent();
    v_l app.own_wa_links%ROWTYPE;
    v_number text;
  BEGIN
    IF p_method IS NULL OR p_method NOT IN ('qr', 'code') THEN
      RAISE EXCEPTION 'own_wa: bad_method' USING ERRCODE = 'invalid_parameter_value';
    END IF;
    v_number := app_private.own_wa_pairing_number(p_method, p_number);
    SELECT * INTO v_l FROM app.own_wa_links l WHERE l.id = p_link AND l.user_id = v_me FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'own_wa: unknown_link' USING ERRCODE = 'invalid_parameter_value';
    END IF;
    IF v_l.whose = 'child' AND NOT EXISTS (
      SELECT 1 FROM app.household_members c JOIN app.household_members me
        ON me.household_id = c.household_id AND me.user_id = v_me
      WHERE c.id = v_l.child_member_id AND c.household_id = v_l.household_id
    ) THEN
      RAISE EXCEPTION 'own_wa: unknown_child' USING ERRCODE = 'invalid_parameter_value';
    END IF;
    PERFORM app_private.own_wa_end_link(p_link, 'unlinked');
    UPDATE app.own_wa_links l
      SET session_id = uuidv7(), status = 'pairing', method = p_method, pairing_number = v_number,
          requested_at = now(), linked_at = NULL, ended_at = NULL, end_reason = NULL,
          pairing_qr = NULL, pairing_code = NULL, pairing_expires_at = NULL, auth_key = NULL,
          account_hash = NULL
      WHERE l.id = p_link;
    RETURN p_link;
  END
  $$;
--> statement-breakpoint

-- Portal: the links the current user may see, theirs first. The QR and code only to the linker,
-- and only while fresh.
CREATE FUNCTION app_private.own_wa_links_mine()
  RETURNS TABLE (id uuid, whose text, child_member_id uuid, child_name text, label text,
                 mine boolean, linked_by text, status text, method text, pairing_qr text,
                 pairing_code text, pairing_expires_at timestamptz, linked_at timestamptz,
                 ended_at timestamptz, end_reason text)
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  #variable_conflict use_column
  DECLARE v_me uuid := app_private.current_user_id();
  BEGIN
    RETURN QUERY
      SELECT l.id, l.whose, l.child_member_id,
             CASE WHEN l.child_member_id IS NOT NULL
                  THEN app_private.member_name(l.child_member_id) END,
             l.label, l.user_id = v_me, coalesce(nullif(btrim(u.display_name), ''), 'Someone'),
             l.status, l.method,
             CASE WHEN l.user_id = v_me AND l.pairing_expires_at > now() THEN l.pairing_qr END,
             CASE WHEN l.user_id = v_me AND l.pairing_expires_at > now() THEN l.pairing_code END,
             CASE WHEN l.user_id = v_me AND l.pairing_expires_at > now()
                  THEN l.pairing_expires_at END,
             l.linked_at, l.ended_at, l.end_reason
      FROM app.own_wa_links l JOIN app.users u ON u.id = l.user_id
      WHERE l.id IN (SELECT app_private.own_wa_visible_links(v_me))
      ORDER BY l.user_id = v_me DESC, l.lock_no;
  END
  $$;
--> statement-breakpoint

-- Portal: the children of the parent's family a phone can belong to (members and profiles).
CREATE FUNCTION app_private.own_wa_children()
  RETURNS TABLE (member_id uuid, name text)
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  #variable_conflict use_column
  DECLARE v_me uuid := app_private.current_user_id();
  BEGIN
    RETURN QUERY
      SELECT c.id, app_private.member_name(c.id)
      FROM app.household_members me
      JOIN app.household_members c ON c.household_id = me.household_id
      WHERE me.user_id = v_me AND me.role IN ('admin', 'co_admin')
        AND c.role IN ('child', 'child_profile')
      ORDER BY c.joined_at, c.id;
  END
  $$;
--> statement-breakpoint

-- Portal: the groups of every link the current user may see, picked first, with what is stored.
CREATE FUNCTION app_private.own_wa_chats_mine()
  RETURNS TABLE (id uuid, link_id uuid, name text, size integer, picked boolean,
                 disconnected_at timestamptz, gap_from timestamptz, gap_to timestamptz,
                 message_count bigint, last_message_at timestamptz)
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  #variable_conflict use_column
  BEGIN
    RETURN QUERY
      SELECT c.id, c.link_id, c.name, c.size, c.picked, c.disconnected_at, c.gap_from, c.gap_to,
             (SELECT count(*) FROM app.own_wa_messages m WHERE m.chat_id = c.id),
             (SELECT max(m.sent_at) FROM app.own_wa_messages m WHERE m.chat_id = c.id)
      FROM app.own_wa_chats c
      WHERE c.link_id IN (SELECT app_private.own_wa_visible_links(app_private.current_user_id()))
      ORDER BY c.picked DESC, lower(c.name), c.id;
  END
  $$;
--> statement-breakpoint

-- Portal: the full set of one link's groups Otie may read (default none). Picking needs a
-- parent; unpicking marks a chat disconnected and keeps what was stored. A chat picked again
-- after a pause records the pause as a possible gap.
CREATE FUNCTION app_private.own_wa_set_picked(p_link uuid, p_chat_ids uuid[]) RETURNS integer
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
    IF p_link IS NULL OR p_link NOT IN (SELECT app_private.own_wa_visible_links(v_me)) THEN
      RAISE EXCEPTION 'own_wa: unknown_link' USING ERRCODE = 'invalid_parameter_value';
    END IF;
    IF EXISTS (
      SELECT 1 FROM unnest(coalesce(p_chat_ids, '{}')) AS u(cid)
      WHERE NOT EXISTS (SELECT 1 FROM app.own_wa_chats c WHERE c.id = u.cid AND c.link_id = p_link)
    ) THEN
      RAISE EXCEPTION 'own_wa: unknown_chat' USING ERRCODE = 'invalid_parameter_value';
    END IF;
    v_linked := EXISTS (SELECT 1 FROM app.own_wa_links l WHERE l.id = p_link AND l.status = 'linked');
    -- Unpicked: no longer read, stored messages kept.
    UPDATE app.own_wa_chats c
      SET picked = false, disconnected_at = coalesce(c.disconnected_at, now()),
          gap_from = coalesce(c.gap_from, now()), gap_to = NULL
      WHERE c.link_id = p_link AND c.picked AND NOT (c.id = ANY (coalesce(p_chat_ids, '{}')));
    -- Picked: read from now while linked; a chat that was paused gets its pause as a gap.
    UPDATE app.own_wa_chats c
      SET picked = true, picked_at = coalesce(c.picked_at, now()),
          disconnected_at = CASE WHEN v_linked THEN NULL ELSE coalesce(c.disconnected_at, now()) END,
          gap_to = CASE WHEN v_linked AND c.gap_from IS NOT NULL AND c.cursor_at IS NOT NULL
                        THEN now() ELSE c.gap_to END,
          gap_from = CASE WHEN v_linked AND c.cursor_at IS NULL THEN NULL ELSE c.gap_from END
      WHERE c.link_id = p_link AND c.id = ANY (coalesce(p_chat_ids, '{}')) AND NOT c.picked;
    SELECT count(*) INTO v_count FROM app.own_wa_chats c WHERE c.link_id = p_link AND c.picked;
    INSERT INTO app.audit_events (id, user_id, actor, type, data)
      VALUES (uuidv7(), v_me, 'user', 'own_wa.picked',
              jsonb_build_object('picked', v_count, 'link', p_link));
    RETURN v_count;
  END
  $$;
--> statement-breakpoint

-- Portal: unlink one phone. Keys wiped at once; stored messages and picks kept (chats
-- disconnected). The gateway closes the live socket (logging the device out) when it sees the
-- session gone. Returns the ended session id, if it was live.
CREATE FUNCTION app_private.own_wa_unlink(p_link uuid) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  DECLARE v_me uuid := app_private.current_user_id();
  BEGIN
    IF v_me IS NULL THEN
      RAISE EXCEPTION 'own_wa: not_allowed' USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF p_link IS NULL OR p_link NOT IN (SELECT app_private.own_wa_visible_links(v_me)) THEN
      RAISE EXCEPTION 'own_wa: unknown_link' USING ERRCODE = 'invalid_parameter_value';
    END IF;
    RETURN app_private.own_wa_end_link(p_link, 'unlinked');
  END
  $$;
--> statement-breakpoint

-- Portal: erase one phone's saved messages, from one chat or (NULL) all. Cursors reset; an
-- unpicked chat's row (its name) goes too. Deleting everything from an ended link removes the
-- link itself. Items already on family pages are the family's data and stay.
CREATE FUNCTION app_private.own_wa_forget(p_link uuid, p_chat uuid) RETURNS integer
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  DECLARE
    v_me uuid := app_private.current_user_id();
    v_count integer;
  BEGIN
    IF v_me IS NULL THEN
      RAISE EXCEPTION 'own_wa: not_allowed' USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF p_link IS NULL OR p_link NOT IN (SELECT app_private.own_wa_visible_links(v_me)) THEN
      RAISE EXCEPTION 'own_wa: unknown_link' USING ERRCODE = 'invalid_parameter_value';
    END IF;
    IF p_chat IS NOT NULL AND NOT EXISTS (
      SELECT 1 FROM app.own_wa_chats c WHERE c.id = p_chat AND c.link_id = p_link
    ) THEN
      RAISE EXCEPTION 'own_wa: unknown_chat' USING ERRCODE = 'invalid_parameter_value';
    END IF;
    DELETE FROM app.own_wa_messages m USING app.own_wa_chats c
      WHERE m.chat_id = c.id AND c.link_id = p_link AND (p_chat IS NULL OR c.id = p_chat);
    GET DIAGNOSTICS v_count = ROW_COUNT;
    DELETE FROM app.own_wa_chats c
      WHERE c.link_id = p_link AND (p_chat IS NULL OR c.id = p_chat) AND NOT c.picked;
    UPDATE app.own_wa_chats c
      SET cursor_at = NULL, cursor_id = NULL, gap_from = NULL, gap_to = NULL
      WHERE c.link_id = p_link AND (p_chat IS NULL OR c.id = p_chat);
    IF p_chat IS NULL THEN
      DELETE FROM app.own_wa_links l WHERE l.id = p_link AND l.status = 'ended';
    END IF;
    INSERT INTO app.audit_events (id, user_id, actor, type, data)
      VALUES (uuidv7(), v_me, 'user', 'own_wa.deleted',
              jsonb_build_object('scope', CASE WHEN p_chat IS NULL THEN 'all' ELSE 'chat' END,
                                 'messages', v_count, 'link', p_link));
    RETURN v_count;
  END
  $$;
--> statement-breakpoint

-- Toolhost (current user): the newest stored messages of the chats they may read, picked or
-- disconnected, since a time; some chats or (NULL) all. Parents only: children never read.
-- Outside content: the tool fences and taints it.
CREATE FUNCTION app_private.own_wa_messages_for_me(p_chats uuid[], p_since timestamptz,
                                                   p_limit integer)
  RETURNS TABLE (chat_id uuid, link_id uuid, chat_name text, picked boolean,
                 disconnected_at timestamptz, gap_from timestamptz, gap_to timestamptz,
                 sender text, from_me boolean, text text, sent_at timestamptz)
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  #variable_conflict use_column
  DECLARE v_me uuid := app_private.current_user_id();
  BEGIN
    IF NOT app_private.own_wa_is_parent(v_me) THEN
      RETURN;
    END IF;
    RETURN QUERY
      SELECT c.id, c.link_id, c.name, c.picked, c.disconnected_at, c.gap_from, c.gap_to, m.sender,
             m.from_me, m.text, m.sent_at
      FROM app.own_wa_messages m JOIN app.own_wa_chats c ON c.id = m.chat_id
      WHERE c.link_id IN (SELECT app_private.own_wa_visible_links(v_me))
        AND (p_chats IS NULL OR c.id = ANY (p_chats))
        AND m.sent_at >= p_since
      ORDER BY m.sent_at DESC, m.id DESC
      LIMIT least(greatest(coalesce(p_limit, 0), 0), 500);
  END
  $$;
--> statement-breakpoint

-- Gateway: sessions to run (pairing or linked), with the number typed for a pairing code while
-- that code is still being paired.
CREATE FUNCTION app_private.gw_own_wa_sessions()
  RETURNS TABLE (link_id uuid, user_id uuid, session_id uuid, lock_no integer, status text,
                 method text, pairing_number text, requested_at timestamptz)
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  #variable_conflict use_column
  BEGIN
    RETURN QUERY
      SELECT l.id, l.user_id, l.session_id, l.lock_no, l.status, l.method,
             CASE WHEN l.status = 'pairing' AND l.method = 'code' THEN l.pairing_number END,
             l.requested_at
      FROM app.own_wa_links l WHERE l.status IN ('pairing', 'linked')
      ORDER BY l.lock_no;
  END
  $$;
--> statement-breakpoint

-- Gateway: pairing finished with this account number (E.164). Any account may link, except one
-- already linked and live in Otie (`already_linked`: this link ends, keys wiped). On success the
-- typed number is cleared, the account's hash kept while linked, and picked chats resume: their
-- pause becomes a possible gap until history fills it.
CREATE OR REPLACE FUNCTION app_private.gw_own_wa_linked(p_session uuid, p_number text) RETURNS text
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  DECLARE
    v_link uuid;
    v_user uuid;
    v_was text;
    v_whose text;
    v_hash text;
  BEGIN
    SELECT l.id, l.user_id, l.status, l.whose INTO v_link, v_user, v_was, v_whose
      FROM app.own_wa_links l
      WHERE l.session_id = p_session AND l.status IN ('pairing', 'linked') FOR UPDATE;
    IF v_link IS NULL THEN
      RETURN 'gone';
    END IF;
    v_hash := encode(sha256(convert_to('own_wa:' || coalesce(p_number, ''), 'UTF8')), 'hex');
    IF EXISTS (
      SELECT 1 FROM app.own_wa_links o
      WHERE o.account_hash = v_hash AND o.status = 'linked' AND o.id <> v_link
    ) THEN
      PERFORM app_private.own_wa_end_link(v_link, 'already_linked');
      RETURN 'already_linked';
    END IF;
    BEGIN
      UPDATE app.own_wa_links l
        SET status = 'linked', linked_at = coalesce(l.linked_at, now()), account_hash = v_hash,
            pairing_qr = NULL, pairing_code = NULL, pairing_expires_at = NULL,
            pairing_number = NULL
        WHERE l.id = v_link;
    EXCEPTION WHEN unique_violation THEN
      -- Another gateway linked the same account a moment ago.
      PERFORM app_private.own_wa_end_link(v_link, 'already_linked');
      RETURN 'already_linked';
    END;
    UPDATE app.own_wa_chats c
      SET disconnected_at = NULL,
          gap_from = CASE WHEN c.cursor_at IS NULL THEN NULL ELSE coalesce(c.gap_from, c.disconnected_at) END,
          gap_to = CASE WHEN c.cursor_at IS NULL THEN NULL ELSE now() END
      WHERE c.link_id = v_link AND c.picked AND c.disconnected_at IS NOT NULL;
    -- Recorded once, when pairing finishes; a reconnect of a linked session is not a new link.
    IF v_was = 'pairing' THEN
      INSERT INTO app.audit_events (id, user_id, actor, type, data)
        VALUES (uuidv7(), v_user, 'system', 'own_wa.linked',
                jsonb_build_object('link', v_link, 'whose', v_whose));
    END IF;
    RETURN 'linked';
  END
  $$;
--> statement-breakpoint

-- Gateway: the groups it may store messages from (picked and not disconnected).
CREATE OR REPLACE FUNCTION app_private.gw_own_wa_picked(p_session uuid) RETURNS SETOF text
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  BEGIN
    RETURN QUERY
      SELECT c.jid FROM app.own_wa_chats c JOIN app.own_wa_links l ON l.id = c.link_id
      WHERE l.session_id = p_session AND l.status = 'linked' AND c.picked
        AND c.disconnected_at IS NULL;
  END
  $$;
--> statement-breakpoint

-- Gateway: where each resumed chat left off, for the relink's history sync.
CREATE OR REPLACE FUNCTION app_private.gw_own_wa_resume(p_session uuid)
  RETURNS TABLE (jid text, cursor_at timestamptz, cursor_id text, gap_to timestamptz)
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  #variable_conflict use_column
  BEGIN
    RETURN QUERY
      SELECT c.jid, c.cursor_at, c.cursor_id, c.gap_to
      FROM app.own_wa_chats c JOIN app.own_wa_links l ON l.id = c.link_id
      WHERE l.session_id = p_session AND l.status = 'linked' AND c.picked
        AND c.disconnected_at IS NULL AND c.cursor_at IS NOT NULL;
  END
  $$;
--> statement-breakpoint

-- Gateway: history reached back to the cursor, so nothing is missing for that chat.
CREATE OR REPLACE FUNCTION app_private.gw_own_wa_gap_closed(p_session uuid, p_jid text) RETURNS boolean
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  BEGIN
    UPDATE app.own_wa_chats c SET gap_from = NULL, gap_to = NULL
      FROM app.own_wa_links l
      WHERE l.session_id = p_session AND l.status = 'linked' AND c.link_id = l.id
        AND c.jid = p_jid;
    RETURN FOUND;
  END
  $$;
--> statement-breakpoint

-- Gateway: the account's groups (name and size only). Groups the Otie number is in are left out:
-- the gateway already reads those (ADR-0002 §7).
CREATE OR REPLACE FUNCTION app_private.gw_own_wa_chats_sync(p_session uuid, p_jids text[],
                                                            p_names text[], p_sizes integer[])
  RETURNS integer
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  DECLARE
    v_link uuid;
    v_user uuid;
    v_count integer;
  BEGIN
    IF cardinality(p_jids) IS DISTINCT FROM cardinality(p_names)
       OR cardinality(p_jids) IS DISTINCT FROM cardinality(p_sizes) THEN
      RAISE EXCEPTION 'gw_own_wa_chats_sync: arrays differ in length';
    END IF;
    SELECT l.id, l.user_id INTO v_link, v_user FROM app.own_wa_links l
      WHERE l.session_id = p_session AND l.status = 'linked';
    IF v_link IS NULL THEN
      RETURN 0;
    END IF;
    INSERT INTO app.own_wa_chats AS c (user_id, link_id, jid, name, size, listed_at)
      SELECT v_user, v_link, u.j, left(coalesce(nullif(btrim(u.n), ''), 'Unnamed group'), 120),
             u.s, now()
      FROM unnest(p_jids, p_names, p_sizes) AS u(j, n, s)
      WHERE u.j LIKE '%@g.us'
        AND NOT EXISTS (SELECT 1 FROM app.chat_groups g WHERE g.external_id = u.j AND g.left_at IS NULL)
    ON CONFLICT (link_id, jid) DO UPDATE
      SET name = excluded.name, size = excluded.size, listed_at = now();
    GET DIAGNOSTICS v_count = ROW_COUNT;
    RETURN v_count;
  END
  $$;
--> statement-breakpoint

-- Gateway: store one message. Refused (false) unless the session is linked and the chat is picked
-- and not disconnected: the allowlist holds here even if the gateway is wrong. Duplicates (same
-- WhatsApp id in the chat) are ignored. The cursor moves to the newest stored message.
CREATE OR REPLACE FUNCTION app_private.gw_own_wa_ingest(p_session uuid, p_jid text, p_wa_id text,
                                                        p_sender text, p_from_me boolean,
                                                        p_text text, p_sent_at timestamptz)
  RETURNS boolean
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  DECLARE
    v_chat app.own_wa_chats%ROWTYPE;
    v_id uuid;
  BEGIN
    SELECT c.* INTO v_chat FROM app.own_wa_chats c JOIN app.own_wa_links l ON l.id = c.link_id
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
CREATE OR REPLACE FUNCTION app_private.gw_own_wa_revoke(p_session uuid, p_jid text, p_wa_id text)
  RETURNS boolean
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  BEGIN
    DELETE FROM app.own_wa_messages m
      USING app.own_wa_chats c, app.own_wa_links l
      WHERE l.session_id = p_session AND c.link_id = l.id AND c.jid = p_jid
        AND m.chat_id = c.id AND m.wa_id = p_wa_id;
    RETURN FOUND;
  END
  $$;
--> statement-breakpoint

-- Gateway: an edit replaces the stored text.
CREATE OR REPLACE FUNCTION app_private.gw_own_wa_edit(p_session uuid, p_jid text, p_wa_id text,
                                                      p_text text)
  RETURNS boolean
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  BEGIN
    UPDATE app.own_wa_messages m SET text = left(p_text, 4000), edited_at = now()
      FROM app.own_wa_chats c, app.own_wa_links l
      WHERE l.session_id = p_session AND c.link_id = l.id AND c.jid = p_jid
        AND m.chat_id = c.id AND m.wa_id = p_wa_id;
    RETURN FOUND;
  END
  $$;
--> statement-breakpoint

-- Gateway: the session ended on WhatsApp's side (logged out from the phone: 401; forbidden: 403;
-- pairing timed out) or was refused (`otie_number`: Otie's own number). Same as an unlink: keys
-- wiped, messages kept.
CREATE OR REPLACE FUNCTION app_private.gw_own_wa_ended(p_session uuid, p_reason text)
  RETURNS boolean
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  DECLARE v_link uuid;
  BEGIN
    IF p_reason NOT IN ('logged_out', 'forbidden', 'pair_expired', 'otie_number') THEN
      RAISE EXCEPTION 'gw_own_wa_ended: bad reason';
    END IF;
    SELECT l.id INTO v_link FROM app.own_wa_links l WHERE l.session_id = p_session;
    IF v_link IS NULL THEN
      RETURN false;
    END IF;
    RETURN app_private.own_wa_end_link(v_link, p_reason) IS NOT NULL;
  END
  $$;
--> statement-breakpoint

-- Gateway sweep: messages older than the retention window go (picked or disconnected; the cursor
-- is on the chat row and stays), and pairings nobody finished within 5 minutes end.
CREATE OR REPLACE FUNCTION app_private.gw_own_wa_purge(p_days integer) RETURNS integer
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  DECLARE
    v_count integer;
    v_link uuid;
  BEGIN
    IF p_days IS NULL OR p_days < 1 THEN
      RAISE EXCEPTION 'gw_own_wa_purge: retention must be at least a day';
    END IF;
    DELETE FROM app.own_wa_messages m WHERE m.sent_at < now() - make_interval(days => p_days);
    GET DIAGNOSTICS v_count = ROW_COUNT;
    FOR v_link IN
      SELECT l.id FROM app.own_wa_links l
      WHERE l.status = 'pairing' AND l.requested_at < now() - interval '5 minutes'
    LOOP
      PERFORM app_private.own_wa_end_link(v_link, 'pair_expired');
    END LOOP;
    RETURN v_count;
  END
  $$;
--> statement-breakpoint

-- Leaving or removal (copied from 0098): a parent's links all end (`own_wa_end`), child phones
-- included, and now also a child's phone links when that child (a member or a profile) leaves or
-- is removed. Ended before the member row goes, while the link still names the child.
CREATE OR REPLACE FUNCTION app_private.end_household_membership(p_member uuid, p_by uuid, p_how text)
  RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  DECLARE
    v_m app.household_members%ROWTYPE;
    v_box uuid;
    v_family text;
    v_name text;
    v_relying uuid;
  BEGIN
    IF p_how NOT IN ('left', 'removed', 'closed') THEN
      RAISE EXCEPTION 'end_household_membership: bad reason';
    END IF;
    SELECT * INTO v_m FROM app.household_members WHERE id = p_member FOR UPDATE;
    IF NOT FOUND THEN
      RETURN NULL;
    END IF;
    UPDATE app.week_items
    SET owner_member_id = NULL, previous_owner_member_id = NULL, owner_changed_at = now(),
        changed_at = now()
    WHERE household_id = v_m.household_id AND owner_member_id = v_m.id;
    UPDATE app.week_items SET previous_owner_member_id = NULL
    WHERE household_id = v_m.household_id AND previous_owner_member_id = v_m.id;
    IF v_m.user_id IS NOT NULL THEN
      -- Members who relied on their shared plan are told in their own chat, whoever did this
      -- (a parent removing the person whose plan they used loses it too).
      FOR v_relying IN SELECT app_private.plan_relying_users(v_m.id) LOOP
        IF v_family IS NULL THEN
          SELECT coalesce(nullif(btrim(h.name), ''), 'your family') INTO v_family
          FROM app.households h WHERE h.id = v_m.household_id;
          v_name := app_private.member_name(v_m.id);
        END IF;
        PERFORM app_private.family_tell(v_relying,
          'family-plan-unshared:' || v_m.id::text || ':' || v_relying::text,
          v_name || ' is no longer in ' || v_family || ', so their AI plan isn''t shared with '
          || 'you any more. Connect a plan of your own in Otie''s settings to keep using Otie.');
      END LOOP;
      UPDATE app.ai_plans
      SET shared_with_household = false, household_id = NULL,
          status = CASE WHEN status IN ('connected', 'connecting')
                        THEN 'signed_out'::app.ai_plan_status ELSE status END
      WHERE owner_user_id = v_m.user_id AND status <> 'removed';
      DELETE FROM app.week_items
      WHERE household_id = v_m.household_id AND source_user_id = v_m.user_id;
      DELETE FROM app.week_sources
      WHERE household_id = v_m.household_id AND user_id = v_m.user_id;
      DELETE FROM app.week_suppressed
      WHERE household_id = v_m.household_id AND source_user_id = v_m.user_id;
      DELETE FROM app.week_views WHERE user_id = v_m.user_id;
      -- School items read from their mailbox leave the School page too (ADR-0024); items
      -- they filed from chat, and calendar links, stay the family's.
      DELETE FROM app.school_items
      WHERE household_id = v_m.household_id AND source_user_id = v_m.user_id
        AND source_kind = 'mail';
      IF FOUND THEN
        PERFORM app_private.school_bump(v_m.household_id);
      END IF;
      DELETE FROM app.school_mail_seen
      WHERE household_id = v_m.household_id AND user_id = v_m.user_id;
      UPDATE app.web_sessions SET revoked_at = now()
      WHERE user_id = v_m.user_id AND revoked_at IS NULL;
      -- Every WhatsApp a parent linked (ADR-0030), child phones included, ends with the
      -- membership, exactly as an unlink (keys wiped, chats disconnected, messages and cursors
      -- kept). The gateway logs each device out when its session drops off `gw_own_wa_sessions`.
      IF v_m.role IN ('admin', 'co_admin') THEN
        PERFORM app_private.own_wa_end(v_m.user_id,
          CASE p_how WHEN 'removed' THEN 'removed' ELSE 'left_household' END);
      END IF;
      -- Their daily summary is the family's: it pauses until they're in a family again (the
      -- summary sync turns it back on there from their new membership's setting).
      UPDATE app.routines SET status = 'paused', next_run_at = NULL
      WHERE user_id = v_m.user_id AND template_slug = 'daily-summary' AND status = 'active';
      SELECT b.id INTO v_box FROM app.boxes b
      WHERE b.household_id = v_m.household_id AND b.status <> 'destroyed';
      IF v_box IS NOT NULL THEN
        INSERT INTO app.box_account_removals (id, box_id, user_id)
        VALUES (uuidv7(), v_box, v_m.user_id)
        ON CONFLICT (box_id, user_id) WHERE done_at IS NULL DO NOTHING;
        -- The family closes: its box is deleted through the provider (never woken for it).
        IF p_how = 'closed' THEN
          UPDATE app.boxes SET destroy_requested_at = now()
          WHERE id = v_box AND destroy_requested_at IS NULL;
        END IF;
      END IF;
    END IF;
    -- A child (with an account, or a profile) leaving or removed: their phone's links end
    -- (ADR-0030, `child_left`), whoever linked them.
    IF v_m.role IN ('child', 'child_profile') THEN
      PERFORM app_private.own_wa_end_child(v_m.id);
    END IF;
    -- The family closes: its portal reads (Vault, ADR-0017/0018) end now. A running one sees its
    -- lease refused within 30 s and its runner destroys the browser VM; a VM whose runner is
    -- gone is destroyed by the worker's lost-task sweep (`browser_tasks_lost`, box_ref kept).
    IF p_how = 'closed' THEN
      UPDATE app.browser_tasks SET state = 'failed', result = 'closed', finished_at = now(),
        lease_until = NULL, updated_at = now()
      WHERE household_id = v_m.household_id AND state IN ('queued', 'running', 'waiting_check');
      UPDATE app.vault_checks c SET state = 'expired'
      WHERE c.state = 'waiting'
        AND EXISTS (SELECT 1 FROM app.vault_items i
                    WHERE i.id = c.item_id AND i.household_id = v_m.household_id);
    END IF;
    DELETE FROM app.household_members WHERE id = v_m.id;
    PERFORM app_private.week_bump(v_m.household_id);
    INSERT INTO app.audit_events (id, user_id, actor, type, data)
    VALUES (uuidv7(), p_by, 'user',
            CASE p_how WHEN 'removed' THEN 'family.member_removed' ELSE 'family.left' END,
            jsonb_build_object('role', v_m.role, 'member', v_m.id, 'household', v_m.household_id,
                               'self', v_m.user_id IS NOT DISTINCT FROM p_by,
                               'box_queued', v_box IS NOT NULL));
    RETURN v_box;
  END
  $$;
--> statement-breakpoint

REVOKE ALL ON FUNCTION
  app_private.own_wa_is_parent(uuid),
  app_private.own_wa_can_read(),
  app_private.own_wa_visible_links(uuid),
  app_private.own_wa_pairing_number(text, text),
  app_private.own_wa_end_link(uuid, text),
  app_private.own_wa_end_child(uuid),
  app_private.own_wa_request_link(text, text, uuid, text, text),
  app_private.own_wa_relink(uuid, text, text),
  app_private.own_wa_links_mine(),
  app_private.own_wa_children(),
  app_private.own_wa_chats_mine(),
  app_private.own_wa_set_picked(uuid, uuid[]),
  app_private.own_wa_unlink(uuid),
  app_private.own_wa_forget(uuid, uuid),
  app_private.own_wa_messages_for_me(uuid[], timestamptz, integer),
  app_private.gw_own_wa_sessions()
  FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION
  app_private.own_wa_can_read(),
  app_private.own_wa_request_link(text, text, uuid, text, text),
  app_private.own_wa_relink(uuid, text, text),
  app_private.own_wa_links_mine(),
  app_private.own_wa_children(),
  app_private.own_wa_chats_mine(),
  app_private.own_wa_set_picked(uuid, uuid[]),
  app_private.own_wa_unlink(uuid),
  app_private.own_wa_forget(uuid, uuid),
  app_private.own_wa_messages_for_me(uuid[], timestamptz, integer),
  app_private.gw_own_wa_sessions()
  TO rift_app;
