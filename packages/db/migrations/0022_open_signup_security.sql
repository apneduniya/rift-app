-- Email sign-in codes (ADR-0015 §2a, open sign-up 2026-10-12). The app role cannot read
-- app.email_codes; these two functions are the only way in. Both take keyed hashes only.
ALTER TABLE app.email_codes FORCE ROW LEVEL SECURITY;
--> statement-breakpoint

-- Issue a code for an email address. Retires earlier unused codes for the same address. Returns
-- false (and issues nothing) after 5 codes in the last hour for that address.
CREATE FUNCTION app_private.issue_email_code(
  p_id uuid, p_email_hash text, p_code_hash text, p_ttl interval
) RETURNS boolean
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  BEGIN
    IF p_ttl <= interval '0' OR p_ttl > interval '15 minutes' THEN
      RAISE EXCEPTION 'issue_email_code: ttl must be within 15 minutes';
    END IF;
    IF (SELECT count(*) FROM app.email_codes
        WHERE email_hash = p_email_hash AND created_at > now() - interval '1 hour') >= 5 THEN
      RETURN false;
    END IF;
    UPDATE app.email_codes SET consumed_at = now()
    WHERE email_hash = p_email_hash AND consumed_at IS NULL;
    INSERT INTO app.email_codes (id, email_hash, code_hash, expires_at)
    VALUES (p_id, p_email_hash, p_code_hash, now() + p_ttl);
    RETURN true;
  END
  $$;
--> statement-breakpoint

-- Check a code typed by the person. True once for the right code; every wrong try counts, and
-- after 5 the code is dead (ask for a new one).
CREATE FUNCTION app_private.redeem_email_code(p_email_hash text, p_code_hash text)
  RETURNS boolean
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  DECLARE v_code app.email_codes%ROWTYPE;
  BEGIN
    SELECT * INTO v_code FROM app.email_codes
    WHERE email_hash = p_email_hash AND consumed_at IS NULL AND expires_at > now()
    ORDER BY created_at DESC LIMIT 1
    FOR UPDATE;
    IF NOT FOUND OR v_code.attempts >= 5 THEN
      RETURN false;
    END IF;
    IF v_code.code_hash <> p_code_hash THEN
      UPDATE app.email_codes SET attempts = attempts + 1 WHERE id = v_code.id;
      RETURN false;
    END IF;
    UPDATE app.email_codes SET consumed_at = now() WHERE id = v_code.id;
    RETURN true;
  END
  $$;
--> statement-breakpoint

REVOKE ALL ON FUNCTION
  app_private.issue_email_code(uuid, text, text, interval),
  app_private.redeem_email_code(text, text)
  FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION
  app_private.issue_email_code(uuid, text, text, interval),
  app_private.redeem_email_code(text, text)
  TO rift_app;
