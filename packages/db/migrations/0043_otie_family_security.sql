-- Otie families (ADR-0021): RLS, grants and the only ways to change a family. Invites are random
-- tokens stored as SHA-256 hex; every check that crosses users happens here, never in the app.
ALTER TABLE app.household_invites FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
GRANT SELECT ON app.household_invites TO rift_app;
--> statement-breakpoint
-- A member may change only their own colour, chat style and 6pm summary choice (policy
-- household_members_self_update); everything else goes through the functions below.
GRANT UPDATE (colour, style, daily_summary) ON app.household_members TO rift_app;
--> statement-breakpoint

-- The current user's family, created with them as its admin if they have none. Called when the
-- parent who starts a family signs up (and by the box manager); people who join through an invite
-- are members before they reach anything that calls it.
CREATE OR REPLACE FUNCTION app_private.ensure_my_household() RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  DECLARE
    v_user uuid := app_private.current_user_id();
    v_household uuid;
  BEGIN
    IF v_user IS NULL THEN
      RAISE EXCEPTION 'ensure_my_household: no current user';
    END IF;
    SELECT hm.household_id INTO v_household FROM app.household_members hm
    WHERE hm.user_id = v_user;
    IF v_household IS NULL THEN
      v_household := uuidv7();
      INSERT INTO app.households (id) VALUES (v_household);
      INSERT INTO app.household_members (id, household_id, user_id, role)
      VALUES (uuidv7(), v_household, v_user, 'admin');
    END IF;
    RETURN v_household;
  END
  $$;
--> statement-breakpoint

-- Only the admin or co-admin may share their AI plan with the family (ADR-0005, 2026-10-17).
CREATE FUNCTION app_private.check_plan_sharing() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  BEGIN
    IF NEW.shared_with_household AND NEW.household_id IS NOT NULL AND NOT EXISTS (
      SELECT 1 FROM app.household_members m
      WHERE m.user_id = NEW.owner_user_id AND m.household_id = NEW.household_id
        AND m.role IN ('admin', 'co_admin')
    ) THEN
      RAISE EXCEPTION 'plan sharing: only a parent who runs the family can share a plan'
        USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END
  $$;
--> statement-breakpoint
CREATE TRIGGER ai_plans_sharing BEFORE INSERT OR UPDATE ON app.ai_plans
  FOR EACH ROW EXECUTE FUNCTION app_private.check_plan_sharing();
--> statement-breakpoint
-- Plans shared by anyone who is not a parent of that family stop being shared.
UPDATE app.ai_plans p SET shared_with_household = false
WHERE p.shared_with_household AND NOT EXISTS (
  SELECT 1 FROM app.household_members m
  WHERE m.user_id = p.owner_user_id AND m.household_id = p.household_id
    AND m.role IN ('admin', 'co_admin'));
--> statement-breakpoint

-- Sign-in with account linking (unchanged from 0029 except new accounts start at the first Otie
-- step, linking WhatsApp).
CREATE OR REPLACE FUNCTION app_private.sign_in_identity(
  p_provider app.auth_provider,
  p_subject text,
  p_email text,
  p_email_verified boolean,
  p_new_user_id uuid,
  p_identity_id uuid,
  p_display_name text
) RETURNS TABLE (user_id uuid, outcome text)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  #variable_conflict use_column
  DECLARE
    v_email text := lower(btrim(p_email));
    v_user uuid;
    v_status app.user_status;
  BEGIN
    IF v_email IS NULL OR v_email = '' OR length(v_email) > 254 THEN
      RAISE EXCEPTION 'sign_in_identity: bad email';
    END IF;
    IF p_subject IS NULL OR p_subject = '' OR length(p_subject) > 255 THEN
      RAISE EXCEPTION 'sign_in_identity: bad subject';
    END IF;
    IF p_provider = 'email' AND (NOT p_email_verified OR p_subject <> v_email) THEN
      RAISE EXCEPTION 'sign_in_identity: an email identity is its verified address';
    END IF;

    PERFORM pg_advisory_xact_lock(hashtextextended('rift.sign_in.email:' || v_email, 0));
    PERFORM pg_advisory_xact_lock(
      hashtextextended('rift.sign_in.identity:' || p_provider::text || ':' || p_subject, 0));

    -- 1. Known identity.
    SELECT ai.user_id, u.status INTO v_user, v_status
    FROM app.auth_identities ai JOIN app.users u ON u.id = ai.user_id
    WHERE ai.provider = p_provider AND ai.subject = p_subject;
    IF FOUND THEN
      IF v_status = 'deleted' THEN
        RETURN;
      END IF;
      UPDATE app.auth_identities SET email = v_email, email_verified = p_email_verified
      WHERE provider = p_provider AND subject = p_subject;
      IF p_email_verified THEN
        INSERT INTO app.user_emails (email, user_id, verified_via)
        VALUES (v_email, v_user, p_provider) ON CONFLICT (email) DO NOTHING;
      END IF;
      UPDATE app.users SET onboarding_activity_at = now()
      WHERE id = v_user AND status = 'onboarding';
      INSERT INTO app.audit_events (id, user_id, actor, type, data)
      VALUES (uuidv7(), v_user, 'user', 'auth.sign_in',
              jsonb_build_object('provider', p_provider, 'outcome', 'existing'));
      RETURN QUERY SELECT v_user, 'existing'::text;
      RETURN;
    END IF;

    -- 2. New identity, verified address someone already owns: link.
    IF p_email_verified THEN
      SELECT ue.user_id, u.status INTO v_user, v_status
      FROM app.user_emails ue JOIN app.users u ON u.id = ue.user_id
      WHERE ue.email = v_email;
      IF FOUND THEN
        IF v_status = 'deleted' THEN
          RETURN;
        END IF;
        INSERT INTO app.auth_identities (id, user_id, provider, subject, email, email_verified)
        VALUES (p_identity_id, v_user, p_provider, p_subject, v_email, true);
        UPDATE app.users SET onboarding_activity_at = now()
        WHERE id = v_user AND status = 'onboarding';
        INSERT INTO app.audit_events (id, user_id, actor, type, data)
        VALUES (uuidv7(), v_user, 'user', 'auth.identity_linked',
                jsonb_build_object('provider', p_provider, 'matched', 'verified_email')),
               (uuidv7(), v_user, 'user', 'auth.sign_in',
                jsonb_build_object('provider', p_provider, 'outcome', 'linked'));
        RETURN QUERY SELECT v_user, 'linked'::text;
        RETURN;
      END IF;
    END IF;

    -- 3. New account.
    INSERT INTO app.users (id, display_name, status, onboarding_step)
    VALUES (p_new_user_id, nullif(btrim(p_display_name), ''), 'onboarding', 'whatsapp');
    INSERT INTO app.auth_identities (id, user_id, provider, subject, email, email_verified)
    VALUES (p_identity_id, p_new_user_id, p_provider, p_subject, v_email, p_email_verified);
    IF p_email_verified THEN
      INSERT INTO app.user_emails (email, user_id, verified_via)
      VALUES (v_email, p_new_user_id, p_provider);
    END IF;
    INSERT INTO app.audit_events (id, user_id, actor, type, data)
    VALUES (uuidv7(), p_new_user_id, 'user', 'auth.sign_in',
            jsonb_build_object('provider', p_provider, 'outcome', 'created'));
    RETURN QUERY SELECT p_new_user_id, 'created'::text;
  END
  $$;
--> statement-breakpoint

-- Gateway: an inbound message carried a WhatsApp link code (ADR-0015 §1). Binds the sender to the
-- code's user and says how it went: `linked`, `unknown` (no such live code; nothing is revealed),
-- `expired` or `taken` (the number already belongs to someone else). The last two are kept on the
-- code so the portal can say so; the sender is told in their own chat. Linking no longer finishes
-- sign-up: WhatsApp is the first step now, and the portal moves the person on.
DROP FUNCTION app_private.redeem_link_code(text, app.channel, text, uuid);
--> statement-breakpoint
CREATE FUNCTION app_private.link_whatsapp(
  p_code_hash text, p_channel app.channel, p_external_id text, p_identity_id uuid
) RETURNS TABLE (user_id uuid, outcome text)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  #variable_conflict use_column
  DECLARE
    v_code app.link_codes%ROWTYPE;
    v_owner uuid;
  BEGIN
    SELECT * INTO v_code FROM app.link_codes lc
    WHERE lc.code_hash = p_code_hash AND lc.purpose = 'whatsapp_link'
    FOR UPDATE;
    IF NOT FOUND OR v_code.consumed_at IS NOT NULL THEN
      RETURN QUERY SELECT NULL::uuid, 'unknown'::text;
      RETURN;
    END IF;
    IF v_code.expires_at <= now() THEN
      UPDATE app.link_codes SET failure = 'expired' WHERE id = v_code.id;
      RETURN QUERY SELECT v_code.user_id, 'expired'::text;
      RETURN;
    END IF;

    SELECT ci.user_id INTO v_owner FROM app.channel_identities ci
    WHERE ci.channel = p_channel AND ci.external_id = p_external_id
    FOR UPDATE;
    IF FOUND AND v_owner <> v_code.user_id THEN
      UPDATE app.link_codes SET failure = 'taken' WHERE id = v_code.id;
      RETURN QUERY SELECT v_code.user_id, 'taken'::text;
      RETURN;
    END IF;

    UPDATE app.link_codes SET consumed_at = now(), failure = NULL WHERE id = v_code.id;
    INSERT INTO app.channel_identities (id, user_id, channel, external_id, verified_at)
    VALUES (p_identity_id, v_code.user_id, p_channel, p_external_id, now())
    ON CONFLICT (channel, external_id) DO UPDATE SET verified_at = now();
    UPDATE app.users SET onboarding_activity_at = now()
    WHERE id = v_code.user_id AND status = 'onboarding';
    RETURN QUERY SELECT v_code.user_id, 'linked'::text;
  END
  $$;
--> statement-breakpoint

-- Portal: why the current user's latest WhatsApp code failed, if it did (`expired`, `taken`).
CREATE FUNCTION app_private.my_link_failure() RETURNS text
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  DECLARE v_failure text;
  BEGIN
    SELECT lc.failure INTO v_failure FROM app.link_codes lc
    WHERE lc.user_id = app_private.current_user_id() AND lc.purpose = 'whatsapp_link'
      AND lc.created_at > now() - interval '1 hour'
    ORDER BY lc.created_at DESC LIMIT 1;
    RETURN v_failure;
  END
  $$;
--> statement-breakpoint

-- The current user's membership in a family they help run (admin or co-admin), or an error.
CREATE FUNCTION app_private.my_managing_membership() RETURNS app.household_members
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  DECLARE v_me app.household_members%ROWTYPE;
  BEGIN
    SELECT * INTO v_me FROM app.household_members m
    WHERE m.user_id = app_private.current_user_id() AND m.role IN ('admin', 'co_admin');
    IF NOT FOUND THEN
      RAISE EXCEPTION 'family: not_allowed' USING ERRCODE = 'insufficient_privilege';
    END IF;
    RETURN v_me;
  END
  $$;
--> statement-breakpoint

-- The current user's family as its members may see it: names (a member's own display name, or a
-- child profile's), roles, colours, and whether they have finished sign-up. Nothing else about
-- the other members' accounts.
CREATE FUNCTION app_private.my_family()
  RETURNS TABLE (id uuid, user_id uuid, name text, role app.member_role,
                 colour app.member_colour, age smallint, school_level text, set_up boolean,
                 joined_at timestamptz)
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  #variable_conflict use_column
  BEGIN
    RETURN QUERY
      SELECT m.id, m.user_id, coalesce(m.display_name, u.display_name, ''), m.role, m.colour,
             m.age, m.school_level, coalesce(u.status = 'active', false), m.joined_at
      FROM app.household_members m LEFT JOIN app.users u ON u.id = m.user_id
      WHERE m.household_id IN (SELECT app_private.my_household_ids())
      ORDER BY m.joined_at;
  END
  $$;
--> statement-breakpoint

-- Name the family ("The Chauhans"); admin or co-admin.
CREATE FUNCTION app_private.set_household_name(p_name text) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  DECLARE v_me app.household_members%ROWTYPE := app_private.my_managing_membership();
  BEGIN
    IF p_name IS NOT NULL AND length(btrim(p_name)) NOT BETWEEN 1 AND 40 THEN
      RAISE EXCEPTION 'family: bad_name' USING ERRCODE = 'check_violation';
    END IF;
    UPDATE app.households SET name = nullif(btrim(p_name), '') WHERE id = v_me.household_id;
  END
  $$;
--> statement-breakpoint

-- Invite someone (Flow A step 7): the co-admin (admin only, while there is none) or a child with a
-- phone, optionally taking over an existing child profile. The caller hashes the token.
CREATE FUNCTION app_private.create_household_invite(
  p_id uuid, p_token_hash text, p_role app.member_role, p_invitee_name text, p_member_id uuid,
  p_ttl interval
) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  DECLARE v_me app.household_members%ROWTYPE := app_private.my_managing_membership();
  BEGIN
    IF p_ttl <= interval '0' OR p_ttl > interval '7 days' THEN
      RAISE EXCEPTION 'family: bad_ttl';
    END IF;
    IF p_role NOT IN ('co_admin', 'child') THEN
      RAISE EXCEPTION 'family: bad_role' USING ERRCODE = 'check_violation';
    END IF;
    IF p_role = 'co_admin' THEN
      IF v_me.role <> 'admin' THEN
        RAISE EXCEPTION 'family: not_allowed' USING ERRCODE = 'insufficient_privilege';
      END IF;
      IF EXISTS (SELECT 1 FROM app.household_members m
                 WHERE m.household_id = v_me.household_id AND m.role = 'co_admin') THEN
        RAISE EXCEPTION 'family: co_admin_exists' USING ERRCODE = 'unique_violation';
      END IF;
    END IF;
    IF p_member_id IS NOT NULL AND NOT EXISTS (
      SELECT 1 FROM app.household_members m
      WHERE m.id = p_member_id AND m.household_id = v_me.household_id AND m.role = 'child_profile'
    ) THEN
      RAISE EXCEPTION 'family: bad_member' USING ERRCODE = 'check_violation';
    END IF;
    INSERT INTO app.household_invites
      (id, household_id, token_hash, role, member_id, invitee_name, invited_by, expires_at)
    VALUES (p_id, v_me.household_id, p_token_hash, p_role, p_member_id, btrim(p_invitee_name),
            v_me.user_id, now() + p_ttl);
  END
  $$;
--> statement-breakpoint

-- The join page (/join/:token): who invited you, to which family, as what, and whether the link
-- still works. Anyone holding the token may see this much; an unknown token returns no row.
CREATE FUNCTION app_private.household_invite_preview(p_token_hash text)
  RETURNS TABLE (invite_id uuid, household_name text, inviter_name text, invitee_name text,
                 role app.member_role, status text, member_names text[])
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  #variable_conflict use_column
  BEGIN
    RETURN QUERY
      SELECT i.id, h.name, u.display_name, i.invitee_name, i.role,
             CASE WHEN i.used_at IS NOT NULL THEN 'used'
                  WHEN i.revoked_at IS NOT NULL THEN 'revoked'
                  WHEN i.expires_at <= now() THEN 'expired'
                  ELSE 'valid' END,
             ARRAY(SELECT coalesce(mu.display_name, m.display_name, '')
                   FROM app.household_members m LEFT JOIN app.users mu ON mu.id = m.user_id
                   WHERE m.household_id = i.household_id ORDER BY m.joined_at)
      FROM app.household_invites i
      JOIN app.households h ON h.id = i.household_id
      LEFT JOIN app.users u ON u.id = i.invited_by
      WHERE i.token_hash = p_token_hash;
  END
  $$;
--> statement-breakpoint

-- Accept an invite as the signed-in person, in one transaction. Outcomes: `joined`,
-- `already_member` (this family; nothing changes), `used`, `revoked`, `expired`, `unknown`,
-- `in_other_family` (they already belong to a family with other people in it) and `role_taken`
-- (the family got a co-admin meanwhile). Someone alone in a family of their own (they started
-- sign-up before the invite came) leaves it: their plans stop being shared there.
CREATE FUNCTION app_private.redeem_household_invite(p_token_hash text)
  RETURNS TABLE (outcome text, household_id uuid)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  #variable_conflict use_column
  DECLARE
    v_user uuid := app_private.current_user_id();
    v_inv app.household_invites%ROWTYPE;
    v_mine app.household_members%ROWTYPE;
  BEGIN
    IF v_user IS NULL THEN
      RAISE EXCEPTION 'redeem_household_invite: no current user';
    END IF;
    SELECT * INTO v_inv FROM app.household_invites i WHERE i.token_hash = p_token_hash FOR UPDATE;
    IF NOT FOUND THEN
      RETURN QUERY SELECT 'unknown'::text, NULL::uuid;
      RETURN;
    END IF;
    IF v_inv.used_at IS NOT NULL THEN
      RETURN QUERY SELECT CASE WHEN v_inv.used_by = v_user THEN 'already_member' ELSE 'used' END,
        CASE WHEN v_inv.used_by = v_user THEN v_inv.household_id END;
      RETURN;
    END IF;
    IF v_inv.revoked_at IS NOT NULL THEN
      RETURN QUERY SELECT 'revoked'::text, NULL::uuid;
      RETURN;
    END IF;
    IF v_inv.expires_at <= now() THEN
      RETURN QUERY SELECT 'expired'::text, NULL::uuid;
      RETURN;
    END IF;

    PERFORM pg_advisory_xact_lock(hashtextextended('rift.family:' || v_inv.household_id::text, 0));
    SELECT * INTO v_mine FROM app.household_members m WHERE m.user_id = v_user FOR UPDATE;
    IF FOUND THEN
      IF v_mine.household_id = v_inv.household_id THEN
        RETURN QUERY SELECT 'already_member'::text, v_inv.household_id;
        RETURN;
      END IF;
      IF EXISTS (SELECT 1 FROM app.household_members m
                 WHERE m.household_id = v_mine.household_id AND m.id <> v_mine.id)
         OR EXISTS (SELECT 1 FROM app.household_invites i
                    WHERE i.household_id = v_mine.household_id AND i.used_at IS NULL
                      AND i.revoked_at IS NULL AND i.expires_at > now()) THEN
        RETURN QUERY SELECT 'in_other_family'::text, NULL::uuid;
        RETURN;
      END IF;
      UPDATE app.ai_plans SET shared_with_household = false, household_id = NULL
      WHERE owner_user_id = v_user AND household_id = v_mine.household_id;
      DELETE FROM app.household_members WHERE id = v_mine.id;
    END IF;

    IF v_inv.role = 'co_admin' AND EXISTS (
      SELECT 1 FROM app.household_members m
      WHERE m.household_id = v_inv.household_id AND m.role = 'co_admin'
    ) THEN
      RETURN QUERY SELECT 'role_taken'::text, NULL::uuid;
      RETURN;
    END IF;

    IF v_inv.member_id IS NOT NULL THEN
      UPDATE app.household_members SET user_id = v_user, role = 'child', display_name = NULL
      WHERE id = v_inv.member_id AND household_id = v_inv.household_id AND role = 'child_profile';
      IF NOT FOUND THEN
        RETURN QUERY SELECT 'unknown'::text, NULL::uuid;
        RETURN;
      END IF;
    ELSE
      INSERT INTO app.household_members (id, household_id, user_id, role)
      VALUES (uuidv7(), v_inv.household_id, v_user, v_inv.role);
    END IF;
    UPDATE app.household_invites SET used_at = now(), used_by = v_user WHERE id = v_inv.id;
    INSERT INTO app.audit_events (id, user_id, actor, type, data)
    VALUES (uuidv7(), v_user, 'user', 'family.joined', jsonb_build_object('role', v_inv.role));
    RETURN QUERY SELECT 'joined'::text, v_inv.household_id;
  END
  $$;
--> statement-breakpoint

-- Revoke an unused invite. The co-admin's invite is the admin's to manage.
CREATE FUNCTION app_private.revoke_household_invite(p_id uuid) RETURNS boolean
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  DECLARE v_me app.household_members%ROWTYPE := app_private.my_managing_membership();
  BEGIN
    UPDATE app.household_invites i SET revoked_at = now()
    WHERE i.id = p_id AND i.household_id = v_me.household_id AND i.used_at IS NULL
      AND i.revoked_at IS NULL AND (i.role <> 'co_admin' OR v_me.role = 'admin');
    RETURN FOUND;
  END
  $$;
--> statement-breakpoint

-- Copy an unused invite into a new one with a new token (resend, or E6's "Send new link"); the old
-- one is revoked and points at its replacement, so its link never works again.
CREATE FUNCTION app_private.replace_household_invite(
  p_old uuid, p_new_id uuid, p_new_token_hash text, p_ttl interval, p_by uuid
) RETURNS boolean
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  DECLARE v_old app.household_invites%ROWTYPE;
  BEGIN
    IF p_ttl <= interval '0' OR p_ttl > interval '7 days' THEN
      RAISE EXCEPTION 'family: bad_ttl';
    END IF;
    SELECT * INTO v_old FROM app.household_invites WHERE id = p_old AND used_at IS NULL
      AND replaced_by IS NULL FOR UPDATE;
    IF NOT FOUND THEN
      RETURN false;
    END IF;
    INSERT INTO app.household_invites
      (id, household_id, token_hash, role, member_id, invitee_name, invited_by, expires_at)
    VALUES (p_new_id, v_old.household_id, p_new_token_hash, v_old.role, v_old.member_id,
            v_old.invitee_name, p_by, now() + p_ttl);
    UPDATE app.household_invites
    SET revoked_at = coalesce(revoked_at, now()), replaced_by = p_new_id,
        renewal_answered_at = CASE WHEN renewal_requested_at IS NOT NULL
                                   THEN coalesce(renewal_answered_at, now()) END
    WHERE id = p_old;
    RETURN true;
  END
  $$;
--> statement-breakpoint

-- Resend from the portal: admin or co-admin of that family (the co-admin's invite: admin only).
CREATE FUNCTION app_private.resend_household_invite(
  p_id uuid, p_new_id uuid, p_new_token_hash text, p_ttl interval
) RETURNS boolean
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  DECLARE v_me app.household_members%ROWTYPE := app_private.my_managing_membership();
  BEGIN
    IF NOT EXISTS (SELECT 1 FROM app.household_invites i
                   WHERE i.id = p_id AND i.household_id = v_me.household_id
                     AND (i.role <> 'co_admin' OR v_me.role = 'admin')) THEN
      RETURN false;
    END IF;
    RETURN app_private.replace_household_invite(p_id, p_new_id, p_new_token_hash, p_ttl,
                                                v_me.user_id);
  END
  $$;
--> statement-breakpoint

-- Flow E6, step 1: someone opened an expired (or revoked, not replaced) invite and asked for a new
-- one. Queues one WhatsApp message to the person who invited them (or the family's admin) in
-- their own chat, once per invite. The gateway's reply-first gate still decides whether it goes
-- out. False if there is nothing to ask or nobody to ask.
CREATE FUNCTION app_private.ask_invite_renewal(
  p_token_hash text, p_outbox_id uuid, p_payload jsonb
) RETURNS boolean
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  DECLARE
    v_inv app.household_invites%ROWTYPE;
    v_to uuid;
    v_conversation uuid;
  BEGIN
    SELECT * INTO v_inv FROM app.household_invites i
    WHERE i.token_hash = p_token_hash AND i.used_at IS NULL AND i.replaced_by IS NULL
      AND i.renewal_requested_at IS NULL AND (i.expires_at <= now() OR i.revoked_at IS NOT NULL)
    FOR UPDATE;
    IF NOT FOUND THEN
      RETURN false;
    END IF;
    SELECT m.user_id INTO v_to FROM app.household_members m
    WHERE m.household_id = v_inv.household_id
      AND (m.user_id = v_inv.invited_by OR m.role = 'admin')
      AND m.role IN ('admin', 'co_admin') AND (v_inv.role <> 'co_admin' OR m.role = 'admin')
    ORDER BY (m.user_id = v_inv.invited_by) DESC
    LIMIT 1;
    IF v_to IS NULL THEN
      RETURN false;
    END IF;
    SELECT c.id INTO v_conversation FROM app.conversations c
    WHERE c.user_id = v_to AND c.group_id IS NULL AND c.channel = 'whatsapp'
    ORDER BY c.last_message_at DESC NULLS LAST LIMIT 1;
    IF v_conversation IS NULL THEN
      RETURN false;
    END IF;
    UPDATE app.household_invites SET renewal_requested_at = now() WHERE id = v_inv.id;
    INSERT INTO app.outbox_messages (id, user_id, conversation_id, idempotency_key, payload)
    VALUES (p_outbox_id, v_to, v_conversation, 'invite-renewal:' || v_inv.id::text, p_payload)
    ON CONFLICT (idempotency_key) DO NOTHING;
    RETURN true;
  END
  $$;
--> statement-breakpoint

-- Flow E6, steps 2–3 (gateway): the parent answered "Send new link" (or "Not now") in their chat.
-- Takes the latest open request in a family they help run, within 7 days. Yes: a new invite with
-- the caller's new token replaces the old one. No row when there is no open request.
CREATE FUNCTION app_private.answer_invite_renewal(
  p_user uuid, p_yes boolean, p_new_id uuid, p_new_token_hash text, p_ttl interval
) RETURNS TABLE (invitee_name text, renewed boolean)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  #variable_conflict use_column
  DECLARE v_inv app.household_invites%ROWTYPE;
  BEGIN
    SELECT i.* INTO v_inv FROM app.household_invites i
    JOIN app.household_members m ON m.household_id = i.household_id
    WHERE m.user_id = p_user AND m.role IN ('admin', 'co_admin')
      AND (i.role <> 'co_admin' OR m.role = 'admin')
      AND i.renewal_requested_at > now() - interval '7 days' AND i.renewal_answered_at IS NULL
      AND i.used_at IS NULL AND i.replaced_by IS NULL
    ORDER BY i.renewal_requested_at DESC LIMIT 1
    FOR UPDATE OF i;
    IF NOT FOUND THEN
      RETURN;
    END IF;
    IF p_yes THEN
      PERFORM app_private.replace_household_invite(v_inv.id, p_new_id, p_new_token_hash, p_ttl,
                                                   p_user);
    ELSE
      UPDATE app.household_invites SET renewal_answered_at = now() WHERE id = v_inv.id;
    END IF;
    RETURN QUERY SELECT v_inv.invitee_name, p_yes;
  END
  $$;
--> statement-breakpoint

-- A child profile (Flow D): a young child without a phone, managed by the parents.
CREATE FUNCTION app_private.save_child_profile(
  p_id uuid, p_name text, p_age smallint, p_school_level text, p_colour app.member_colour
) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  DECLARE v_me app.household_members%ROWTYPE := app_private.my_managing_membership();
  BEGIN
    UPDATE app.household_members
    SET display_name = btrim(p_name), age = p_age, school_level = nullif(btrim(p_school_level), ''),
        colour = p_colour
    WHERE id = p_id AND household_id = v_me.household_id AND role = 'child_profile';
    IF NOT FOUND THEN
      IF EXISTS (SELECT 1 FROM app.household_members WHERE id = p_id) THEN
        RAISE EXCEPTION 'family: bad_member' USING ERRCODE = 'check_violation';
      END IF;
      INSERT INTO app.household_members
        (id, household_id, user_id, role, display_name, age, school_level, colour)
      VALUES (p_id, v_me.household_id, NULL, 'child_profile', btrim(p_name), p_age,
              nullif(btrim(p_school_level), ''), p_colour);
    END IF;
  END
  $$;
--> statement-breakpoint

-- Remove someone from the family. Nobody removes themself or the admin here; the co-admin is the
-- admin's to remove. A removed member's plans stop being shared with the family.
CREATE FUNCTION app_private.remove_household_member(p_id uuid) RETURNS boolean
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  DECLARE
    v_me app.household_members%ROWTYPE := app_private.my_managing_membership();
    v_target app.household_members%ROWTYPE;
  BEGIN
    SELECT * INTO v_target FROM app.household_members
    WHERE id = p_id AND household_id = v_me.household_id FOR UPDATE;
    IF NOT FOUND OR v_target.id = v_me.id OR v_target.role = 'admin'
       OR (v_target.role = 'co_admin' AND v_me.role <> 'admin') THEN
      RETURN false;
    END IF;
    IF v_target.user_id IS NOT NULL THEN
      UPDATE app.ai_plans SET shared_with_household = false
      WHERE owner_user_id = v_target.user_id AND household_id = v_me.household_id;
    END IF;
    DELETE FROM app.household_members WHERE id = p_id;
    INSERT INTO app.audit_events (id, user_id, actor, type, data)
    VALUES (uuidv7(), v_me.user_id, 'user', 'family.member_removed',
            jsonb_build_object('role', v_target.role));
    RETURN true;
  END
  $$;
--> statement-breakpoint

REVOKE ALL ON FUNCTION
  app_private.my_managed_household_ids(),
  app_private.check_plan_sharing(),
  app_private.link_whatsapp(text, app.channel, text, uuid),
  app_private.my_link_failure(),
  app_private.my_managing_membership(),
  app_private.my_family(),
  app_private.set_household_name(text),
  app_private.create_household_invite(uuid, text, app.member_role, text, uuid, interval),
  app_private.household_invite_preview(text),
  app_private.redeem_household_invite(text),
  app_private.revoke_household_invite(uuid),
  app_private.replace_household_invite(uuid, uuid, text, interval, uuid),
  app_private.resend_household_invite(uuid, uuid, text, interval),
  app_private.ask_invite_renewal(text, uuid, jsonb),
  app_private.answer_invite_renewal(uuid, boolean, uuid, text, interval),
  app_private.save_child_profile(uuid, text, smallint, text, app.member_colour),
  app_private.remove_household_member(uuid)
  FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION
  app_private.my_managed_household_ids(),
  app_private.link_whatsapp(text, app.channel, text, uuid),
  app_private.my_link_failure(),
  app_private.my_family(),
  app_private.set_household_name(text),
  app_private.create_household_invite(uuid, text, app.member_role, text, uuid, interval),
  app_private.household_invite_preview(text),
  app_private.redeem_household_invite(text),
  app_private.revoke_household_invite(uuid),
  app_private.resend_household_invite(uuid, uuid, text, interval),
  app_private.ask_invite_renewal(text, uuid, jsonb),
  app_private.answer_invite_renewal(uuid, boolean, uuid, text, interval),
  app_private.save_child_profile(uuid, text, smallint, text, app.member_colour),
  app_private.remove_household_member(uuid)
  TO rift_app;
