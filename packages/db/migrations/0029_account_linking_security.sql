-- One account per person (account linking), session idle timeout, sign-in rate limits and
-- account deletion requests. Emails are normalised as trim + lower case only: Gmail dots and
-- "+tags" are NOT stripped, because only Gmail ignores them; for any other provider they can be
-- different mailboxes, and stripping them would let one person claim another's address.
ALTER TABLE app.user_emails FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE app.rate_limits FORCE ROW LEVEL SECURITY;
--> statement-breakpoint

-- Backfill. Reminder clocks start from the last change to the account, not from this migration.
UPDATE app.users SET onboarding_activity_at = updated_at;
--> statement-breakpoint
-- Email identities were proven by a code. Google identities only count where Google is
-- authoritative for the address (Gmail); Workspace (`hd`) was never recorded, so those stay
-- unverified until the person next signs in with Google.
UPDATE app.auth_identities
SET email = lower(btrim(email)),
    email_verified = (provider = 'email' OR lower(btrim(email)) LIKE '%@gmail.com');
--> statement-breakpoint
-- Accounts duplicated before linking existed stay separate: the earliest claim owns the address.
INSERT INTO app.user_emails (email, user_id, verified_via, verified_at)
SELECT DISTINCT ON (ai.email) ai.email, ai.user_id, ai.provider, ai.created_at
FROM app.auth_identities ai
JOIN app.users u ON u.id = ai.user_id
WHERE ai.email_verified AND u.status <> 'deleted'
ORDER BY ai.email, ai.created_at
ON CONFLICT (email) DO NOTHING;
--> statement-breakpoint

-- Sign-in with Google or an email code, with account linking. In order:
--   1. a known identity (provider + subject) signs in to its user; a verified address is added to
--      that user only if nobody owns it yet (never moved from another user);
--   2. a new identity with a verified address that a user already owns is attached to that user;
--   3. otherwise a new account is created (status onboarding), owning the address if verified.
-- An unverified address never links and is never claimed. Concurrent sign-ins for the same
-- address or identity are serialised with transaction-scoped advisory locks (always email first,
-- then identity, so they cannot deadlock); the unique keys on (provider, subject) and
-- user_emails.email are the backstop. Returns no row for a deleted account.
CREATE FUNCTION app_private.sign_in_identity(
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
    VALUES (p_new_user_id, nullif(btrim(p_display_name), ''), 'onboarding', 'plan');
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

-- Portal session cookie → user, enforcing absolute expiry, revocation and an idle timeout, and
-- recording activity (at most once a minute). NULL if the session is not usable.
CREATE FUNCTION app_private.touch_web_session(p_token_hash text, p_idle interval)
  RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  DECLARE v_session app.web_sessions%ROWTYPE;
  BEGIN
    IF p_idle < interval '1 minute' OR p_idle > interval '30 days' THEN
      RAISE EXCEPTION 'touch_web_session: idle timeout out of range';
    END IF;
    SELECT s.* INTO v_session FROM app.web_sessions s
    JOIN app.users u ON u.id = s.user_id
    WHERE s.token_hash = p_token_hash AND s.revoked_at IS NULL AND s.expires_at > now()
      AND s.last_seen_at > now() - p_idle AND u.status <> 'deleted';
    IF NOT FOUND THEN
      RETURN NULL;
    END IF;
    IF v_session.last_seen_at < now() - interval '1 minute' THEN
      UPDATE app.web_sessions SET last_seen_at = now() WHERE id = v_session.id;
    END IF;
    RETURN v_session.user_id;
  END
  $$;
--> statement-breakpoint

-- Fixed-window rate limit: counts one hit for `p_bucket` (a keyed hash, never a raw IP or
-- address) and returns true while the window has at most `p_max` hits. Old windows are pruned.
CREATE FUNCTION app_private.hit_rate_limit(p_bucket text, p_window interval, p_max integer)
  RETURNS boolean
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  DECLARE
    v_secs double precision := extract(epoch from p_window);
    v_start timestamptz;
    v_hits integer;
  BEGIN
    IF p_window < interval '1 second' OR p_window > interval '1 day' OR p_max < 1
       OR length(p_bucket) > 200 THEN
      RAISE EXCEPTION 'hit_rate_limit: bad arguments';
    END IF;
    v_start := to_timestamp(floor(extract(epoch from now()) / v_secs) * v_secs);
    INSERT INTO app.rate_limits AS r (bucket, window_start, hits) VALUES (p_bucket, v_start, 1)
    ON CONFLICT (bucket, window_start) DO UPDATE SET hits = r.hits + 1
    RETURNING r.hits INTO v_hits;
    IF random() < 0.01 THEN
      DELETE FROM app.rate_limits WHERE window_start < now() - interval '2 days';
    END IF;
    RETURN v_hits <= p_max;
  END
  $$;
--> statement-breakpoint

-- "Delete my account" from the portal (ADR-0015 §8): the account is marked deleted at once and
-- can no longer be signed in to or reached (sign-in identities, verified addresses and the
-- WhatsApp binding are removed, every session is revoked), so the person can sign up afresh.
-- Purging the rest of their data and external connections is a separate job.
CREATE FUNCTION app_private.delete_my_account() RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  DECLARE v_user uuid := app_private.current_user_id();
  BEGIN
    IF v_user IS NULL THEN
      RAISE EXCEPTION 'delete_my_account: no current user';
    END IF;
    UPDATE app.users SET status = 'deleted', onboarding_step = NULL WHERE id = v_user;
    UPDATE app.web_sessions SET revoked_at = now() WHERE user_id = v_user AND revoked_at IS NULL;
    DELETE FROM app.auth_identities WHERE user_id = v_user;
    DELETE FROM app.user_emails WHERE user_id = v_user;
    DELETE FROM app.channel_identities WHERE user_id = v_user;
    INSERT INTO app.audit_events (id, user_id, actor, type, data)
    VALUES (uuidv7(), v_user, 'user', 'account.deletion_requested', '{}'::jsonb);
  END
  $$;
--> statement-breakpoint

REVOKE ALL ON FUNCTION
  app_private.sign_in_identity(app.auth_provider, text, text, boolean, uuid, uuid, text),
  app_private.touch_web_session(text, interval),
  app_private.hit_rate_limit(text, interval, integer),
  app_private.delete_my_account()
  FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION
  app_private.sign_in_identity(app.auth_provider, text, text, boolean, uuid, uuid, text),
  app_private.touch_web_session(text, interval),
  app_private.hit_rate_limit(text, interval, integer),
  app_private.delete_my_account()
  TO rift_app;
--> statement-breakpoint
-- Sign-in identities are created only by sign_in_identity now.
REVOKE INSERT ON app.auth_identities FROM rift_app;
--> statement-breakpoint
GRANT SELECT ON app.user_emails TO rift_app;
