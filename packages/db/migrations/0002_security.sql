-- Tenant isolation and narrow system entry points (ADR-0007, ADR-0015).
-- The migration role must be BYPASSRLS (or superuser): SECURITY DEFINER functions below run as
-- it and must see across tenants for the specific checks they perform, nothing more.

-- RLS applies to table owners too.
ALTER TABLE app.users FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE app.households FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE app.household_members FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE app.channel_identities FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE app.invites FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE app.link_codes FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE app.audit_events FORCE ROW LEVEL SECURITY;
--> statement-breakpoint

-- updated_at maintenance.
CREATE FUNCTION app_private.touch_updated_at() RETURNS trigger
  LANGUAGE plpgsql AS $$ BEGIN NEW.updated_at := now(); RETURN NEW; END $$;
--> statement-breakpoint
CREATE TRIGGER users_touch BEFORE UPDATE ON app.users
  FOR EACH ROW EXECUTE FUNCTION app_private.touch_updated_at();
--> statement-breakpoint
CREATE TRIGGER households_touch BEFORE UPDATE ON app.households
  FOR EACH ROW EXECUTE FUNCTION app_private.touch_updated_at();
--> statement-breakpoint
CREATE TRIGGER channel_identities_touch BEFORE UPDATE ON app.channel_identities
  FOR EACH ROW EXECUTE FUNCTION app_private.touch_updated_at();
--> statement-breakpoint
CREATE TRIGGER invites_touch BEFORE UPDATE ON app.invites
  FOR EACH ROW EXECUTE FUNCTION app_private.touch_updated_at();
--> statement-breakpoint

-- Gateway: who is this verified sender? Returns NULL for unknown or unverified identities, and
-- reveals nothing else (no enumeration).
CREATE FUNCTION app_private.resolve_identity(p_channel app.channel, p_external_id text)
  RETURNS uuid
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  DECLARE v_user uuid;
  BEGIN
    SELECT ci.user_id INTO v_user FROM app.channel_identities ci
    WHERE ci.channel = p_channel AND ci.external_id = p_external_id AND ci.verified_at IS NOT NULL;
    RETURN v_user;
  END
  $$;
--> statement-breakpoint

-- Invite gate (DEC-1): true if the code is valid, unused and unexpired. Does not consume it.
CREATE FUNCTION app_private.check_invite(p_code_hash text) RETURNS boolean
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  BEGIN
    RETURN EXISTS (
      SELECT 1 FROM app.invites i
      WHERE i.code_hash = p_code_hash AND i.used_at IS NULL AND i.expires_at > now()
    );
  END
  $$;
--> statement-breakpoint

-- Consume an invite for the current user at sign-up. True only for the first valid claim.
CREATE FUNCTION app_private.claim_invite(p_code_hash text) RETURNS boolean
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  DECLARE v_user uuid := app_private.current_user_id();
  BEGIN
    IF v_user IS NULL THEN
      RETURN false;
    END IF;
    UPDATE app.invites SET used_at = now(), used_by = v_user
    WHERE code_hash = p_code_hash AND used_at IS NULL AND expires_at > now();
    RETURN FOUND;
  END
  $$;
--> statement-breakpoint

-- Issue a reverse-OTP code for the current user (ADR-0015 §2). The caller hashes the code;
-- any earlier unconsumed code for the same purpose is retired.
CREATE FUNCTION app_private.issue_link_code(
  p_id uuid, p_code_hash text, p_purpose app.link_code_purpose, p_ttl interval
) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  DECLARE v_user uuid := app_private.current_user_id();
  BEGIN
    IF v_user IS NULL THEN
      RAISE EXCEPTION 'issue_link_code: no current user';
    END IF;
    IF p_ttl <= interval '0' OR p_ttl > interval '15 minutes' THEN
      RAISE EXCEPTION 'issue_link_code: ttl must be within 15 minutes';
    END IF;
    UPDATE app.link_codes SET consumed_at = now()
    WHERE user_id = v_user AND purpose = p_purpose AND consumed_at IS NULL;
    INSERT INTO app.link_codes (id, code_hash, user_id, purpose, expires_at)
    VALUES (p_id, p_code_hash, v_user, p_purpose, now() + p_ttl);
  END
  $$;
--> statement-breakpoint

-- Gateway: an inbound message carried a code. Consume it and bind the sender to its user.
-- Returns the user id, or NULL if the code is unknown, used or expired, or the identity is
-- already bound to someone else. Rift never messages first; this only follows an inbound message.
CREATE FUNCTION app_private.redeem_link_code(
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
    RETURN v_code.user_id;
  END
  $$;
--> statement-breakpoint

-- Privileges: the app role gets exactly what the DAL needs; RLS does the rest.
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA app_private FROM PUBLIC;
--> statement-breakpoint
GRANT USAGE ON SCHEMA app, app_private TO rift_app;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION
  app_private.current_user_id(),
  app_private.my_household_ids(),
  app_private.resolve_identity(app.channel, text),
  app_private.check_invite(text),
  app_private.claim_invite(text),
  app_private.issue_link_code(uuid, text, app.link_code_purpose, interval),
  app_private.redeem_link_code(text, app.channel, text, uuid)
  TO rift_app;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON app.users TO rift_app;
--> statement-breakpoint
GRANT SELECT ON app.households, app.household_members, app.channel_identities TO rift_app;
--> statement-breakpoint
GRANT SELECT, INSERT ON app.audit_events TO rift_app;
