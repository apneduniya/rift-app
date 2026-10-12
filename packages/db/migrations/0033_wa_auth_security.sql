-- WhatsApp auth state (ADR-0002 §2, ADR-0007): values arrive already encrypted by the gateway.
-- System-only: RLS forced with no policies and no table grants; the gateway reads and writes it
-- only through these functions. Keys are Baileys auth keys ("creds", "keys/<type>/<id>").
ALTER TABLE app.wa_auth FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE TRIGGER wa_auth_touch BEFORE UPDATE ON app.wa_auth
  FOR EACH ROW EXECUTE FUNCTION app_private.touch_updated_at();
--> statement-breakpoint
CREATE FUNCTION app_private.gw_wa_auth_get(p_shard integer, p_keys text[])
  RETURNS TABLE (key text, value_ct text)
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  #variable_conflict use_column
  BEGIN
    RETURN QUERY SELECT a.key, a.value_ct FROM app.wa_auth a
      WHERE a.shard = p_shard AND a.key = ANY (p_keys);
  END
  $$;
--> statement-breakpoint
-- Upserts many keys in one round trip; `p_keys[i]` gets `p_values[i]`.
CREATE FUNCTION app_private.gw_wa_auth_set(p_shard integer, p_keys text[], p_values text[])
  RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  BEGIN
    IF cardinality(p_keys) IS DISTINCT FROM cardinality(p_values) THEN
      RAISE EXCEPTION 'gw_wa_auth_set: keys and values differ in length';
    END IF;
    INSERT INTO app.wa_auth AS a (shard, key, value_ct)
      SELECT p_shard, k, v FROM unnest(p_keys, p_values) AS u(k, v)
    ON CONFLICT (shard, key) DO UPDATE SET value_ct = excluded.value_ct;
  END
  $$;
--> statement-breakpoint
CREATE FUNCTION app_private.gw_wa_auth_delete(p_shard integer, p_keys text[]) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  BEGIN
    DELETE FROM app.wa_auth WHERE shard = p_shard AND key = ANY (p_keys);
  END
  $$;
--> statement-breakpoint
-- Unpairing: forget the whole auth state of one number.
CREATE FUNCTION app_private.gw_wa_auth_clear(p_shard integer) RETURNS integer
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  DECLARE v_count integer;
  BEGIN
    DELETE FROM app.wa_auth WHERE shard = p_shard;
    GET DIAGNOSTICS v_count = ROW_COUNT;
    RETURN v_count;
  END
  $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION
  app_private.gw_wa_auth_get(integer, text[]),
  app_private.gw_wa_auth_set(integer, text[], text[]),
  app_private.gw_wa_auth_delete(integer, text[]),
  app_private.gw_wa_auth_clear(integer)
  FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION
  app_private.gw_wa_auth_get(integer, text[]),
  app_private.gw_wa_auth_set(integer, text[], text[]),
  app_private.gw_wa_auth_delete(integer, text[]),
  app_private.gw_wa_auth_clear(integer)
  TO rift_app;
