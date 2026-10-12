-- Time zone guessed from the WhatsApp number's country when someone links WhatsApp. Only ever
-- replaces the default: a browser-detected zone or one the person set is never overwritten.
CREATE FUNCTION app_private.gw_guess_time_zone(p_phone text, p_time_zone text) RETURNS boolean
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  DECLARE v_user uuid;
  BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_timezone_names WHERE name = p_time_zone) THEN
      RETURN false;
    END IF;
    SELECT ci.user_id INTO v_user FROM app.channel_identities ci
    WHERE ci.channel = 'whatsapp' AND ci.external_id = p_phone AND ci.verified_at IS NOT NULL;
    IF v_user IS NULL THEN
      RETURN false;
    END IF;
    UPDATE app.users SET time_zone = p_time_zone, time_zone_source = 'phone'
    WHERE id = v_user AND time_zone_source = 'default';
    RETURN FOUND;
  END
  $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_private.gw_guess_time_zone(text, text) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_private.gw_guess_time_zone(text, text) TO rift_app;
--> statement-breakpoint
-- Shared pages show their dates in the owner's time zone (was always Singapore).
DROP FUNCTION app_private.view_page(text);
--> statement-breakpoint
CREATE FUNCTION app_private.view_page(p_token_hash text)
  RETURNS TABLE (doc jsonb, title text, created_at timestamptz, expires_at timestamptz, time_zone text)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  #variable_conflict use_column
  BEGIN
    RETURN QUERY
      WITH viewed AS (
        UPDATE app.pages p SET view_count = p.view_count + 1, last_viewed_at = now()
        WHERE p.token_hash = p_token_hash AND p.revoked_at IS NULL AND p.expires_at > now()
        RETURNING p.doc, p.title, p.created_at, p.expires_at, p.user_id
      )
      SELECT v.doc, v.title, v.created_at, v.expires_at, u.time_zone
      FROM viewed v JOIN app.users u ON u.id = v.user_id;
  END
  $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_private.view_page(text) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_private.view_page(text) TO rift_app;
