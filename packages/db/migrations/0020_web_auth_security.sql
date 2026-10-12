-- Portal sign-in and onboarding (ADR-0011, ADR-0015 §2a): RLS for owners too, narrow system
-- entry points, and grants.
ALTER TABLE app.auth_identities FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE app.web_sessions FORCE ROW LEVEL SECURITY;
--> statement-breakpoint

-- Google sign-in: which user owns this Google subject? NULL if none. Reveals nothing else.
CREATE FUNCTION app_private.resolve_auth_identity(p_provider app.auth_provider, p_subject text)
  RETURNS uuid
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  DECLARE v_user uuid;
  BEGIN
    SELECT ai.user_id INTO v_user FROM app.auth_identities ai
    JOIN app.users u ON u.id = ai.user_id
    WHERE ai.provider = p_provider AND ai.subject = p_subject AND u.status <> 'deleted';
    RETURN v_user;
  END
  $$;
--> statement-breakpoint

-- Portal session cookie → user, or NULL if unknown, revoked, expired or the user is deleted.
CREATE FUNCTION app_private.resolve_web_session(p_token_hash text)
  RETURNS uuid
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  DECLARE v_user uuid;
  BEGIN
    SELECT s.user_id INTO v_user FROM app.web_sessions s
    JOIN app.users u ON u.id = s.user_id
    WHERE s.token_hash = p_token_hash AND s.revoked_at IS NULL AND s.expires_at > now()
      AND u.status <> 'deleted';
    RETURN v_user;
  END
  $$;
--> statement-breakpoint

-- "Save my place" (S1b): hold a valid, unused invite for 14 days, with an optional reminder
-- email. Nothing else is stored. True if the invite exists and could be held.
CREATE FUNCTION app_private.hold_invite(p_code_hash text, p_email text) RETURNS boolean
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  BEGIN
    UPDATE app.invites
    SET held_until = now() + interval '14 days',
        hold_email = nullif(btrim(p_email), ''),
        expires_at = greatest(expires_at, now() + interval '14 days')
    WHERE code_hash = p_code_hash AND used_at IS NULL AND expires_at > now();
    RETURN FOUND;
  END
  $$;
--> statement-breakpoint

-- Claiming an invite also forgets the hold's reminder address.
CREATE OR REPLACE FUNCTION app_private.claim_invite(p_code_hash text) RETURNS boolean
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  DECLARE v_user uuid := app_private.current_user_id();
  BEGIN
    IF v_user IS NULL THEN
      RETURN false;
    END IF;
    UPDATE app.invites SET used_at = now(), used_by = v_user, hold_email = NULL
    WHERE code_hash = p_code_hash AND used_at IS NULL AND expires_at > now();
    RETURN FOUND;
  END
  $$;
--> statement-breakpoint

-- The current user's household, created with them as its only adult if they have none
-- (needed before a plan can be shared with the household, ADR-0005).
CREATE FUNCTION app_private.ensure_my_household() RETURNS uuid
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
    WHERE hm.user_id = v_user ORDER BY hm.joined_at LIMIT 1;
    IF v_household IS NULL THEN
      v_household := uuidv7();
      INSERT INTO app.households (id) VALUES (v_household);
      INSERT INTO app.household_members (household_id, user_id) VALUES (v_household, v_user);
    END IF;
    RETURN v_household;
  END
  $$;
--> statement-breakpoint

-- Redeeming a WhatsApp code is the last step of web sign-up (order D): an account waiting at the
-- WhatsApp step becomes active once its number is bound, even if the portal tab was closed.
CREATE OR REPLACE FUNCTION app_private.redeem_link_code(
  p_code_hash text, p_channel app.channel, p_external_id text, p_identity_id uuid
) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  DECLARE
    v_code app.link_codes%ROWTYPE;
    v_owner uuid;
  BEGIN
    SELECT * INTO v_code FROM app.link_codes
    WHERE code_hash = p_code_hash AND consumed_at IS NULL AND expires_at > now()
    FOR UPDATE;
    IF NOT FOUND THEN
      RETURN NULL;
    END IF;

    SELECT user_id INTO v_owner FROM app.channel_identities
    WHERE channel = p_channel AND external_id = p_external_id
    FOR UPDATE;
    IF FOUND AND v_owner <> v_code.user_id THEN
      RETURN NULL;
    END IF;

    UPDATE app.link_codes SET consumed_at = now() WHERE id = v_code.id;
    INSERT INTO app.channel_identities (id, user_id, channel, external_id, verified_at)
    VALUES (p_identity_id, v_code.user_id, p_channel, p_external_id, now())
    ON CONFLICT (channel, external_id) DO UPDATE SET verified_at = now();
    UPDATE app.users SET status = 'active', onboarding_step = NULL
    WHERE id = v_code.user_id AND status = 'onboarding' AND onboarding_step = 'whatsapp';
    RETURN v_code.user_id;
  END
  $$;
--> statement-breakpoint

REVOKE ALL ON FUNCTION
  app_private.resolve_auth_identity(app.auth_provider, text),
  app_private.resolve_web_session(text),
  app_private.hold_invite(text, text),
  app_private.ensure_my_household()
  FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION
  app_private.resolve_auth_identity(app.auth_provider, text),
  app_private.resolve_web_session(text),
  app_private.hold_invite(text, text),
  app_private.ensure_my_household()
  TO rift_app;
--> statement-breakpoint
GRANT SELECT, INSERT ON app.auth_identities TO rift_app;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON app.web_sessions TO rift_app;
