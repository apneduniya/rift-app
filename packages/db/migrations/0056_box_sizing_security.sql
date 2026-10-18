-- Dynamic box sizing (ADR-0016, Adarsh 2026-10-18). `box_starts` is system-only like `boxes`: RLS
-- forced, no policies, no table grants. The box manager reaches both only through these functions,
-- as the system (no current user). Everything here is counts, size classes and reason codes: no
-- content, no PII.
ALTER TABLE app.box_starts FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
-- Records a start: the box's current class and one row in the start log (cost reporting).
CREATE FUNCTION app_private.box_record_start(
  p_id uuid, p_driver text, p_class text, p_reason text, p_resize boolean
) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  BEGIN
    UPDATE app.boxes SET size_class = p_class WHERE id = p_id;
    IF FOUND THEN
      INSERT INTO app.box_starts (id, box_id, driver, size_class, reason, resize)
        VALUES (uuidv7(), p_id, p_driver, p_class, p_reason, p_resize);
    END IF;
  END
  $$;
--> statement-breakpoint
-- The last run's memory and OOM kills, read from the box agent before a stop.
CREATE FUNCTION app_private.box_save_usage(
  p_id uuid, p_class text, p_peak_bytes bigint, p_oom_kills integer, p_oom_streak integer,
  p_at timestamptz
) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  BEGIN
    UPDATE app.boxes SET
      usage_class = p_class,
      usage_peak_bytes = p_peak_bytes,
      usage_oom_kills = p_oom_kills,
      usage_oom_streak = p_oom_streak,
      usage_at = p_at
    WHERE id = p_id;
  END
  $$;
--> statement-breakpoint
-- One resize per box per window, across every process that runs a box manager: true (and the
-- claim stamped) only when the last resize was before `p_before`.
CREATE FUNCTION app_private.box_claim_resize(p_id uuid, p_before timestamptz) RETURNS boolean
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  BEGIN
    UPDATE app.boxes SET resized_at = now()
      WHERE id = p_id AND (resized_at IS NULL OR resized_at < p_before);
    RETURN FOUND;
  END
  $$;
--> statement-breakpoint
-- What the household of a box has going on, as counts for the sizing policy:
-- members with a connected plan of their own (a sign-in in the box), their turns dispatched or
-- running (updated in the last 20 minutes, so a lost turn does not count for ever), their active
-- routines due before `p_horizon`, and voice notes in their own chats still waiting for
-- transcription (sent in the last 20 minutes: the gateway fails older ones).
CREATE FUNCTION app_private.box_sizing_signals(p_id uuid, p_horizon timestamptz)
  RETURNS TABLE (
    signed_in_members integer, active_turns integer, routines_due integer,
    pending_transcriptions integer
  )
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  DECLARE v_household uuid;
  BEGIN
    SELECT b.household_id INTO v_household FROM app.boxes b WHERE b.id = p_id;
    IF v_household IS NULL THEN
      RETURN QUERY SELECT 0, 0, 0, 0;
      RETURN;
    END IF;
    RETURN QUERY
    WITH members AS (
      SELECT m.user_id FROM app.household_members m
        WHERE m.household_id = v_household AND m.user_id IS NOT NULL
    )
    SELECT
      (SELECT count(DISTINCT p.owner_user_id) FROM app.ai_plans p
        WHERE p.owner_user_id IN (SELECT user_id FROM members) AND p.status = 'connected')::integer,
      (SELECT count(*) FROM app.turns t
        WHERE t.user_id IN (SELECT user_id FROM members)
          AND t.status IN ('dispatched', 'running')
          AND t.updated_at > now() - interval '20 minutes')::integer,
      (SELECT count(*) FROM app.routines r
        WHERE r.user_id IN (SELECT user_id FROM members)
          AND r.status = 'active' AND r.next_run_at <= p_horizon)::integer,
      (SELECT count(*) FROM app.conversations c
        JOIN app.messages msg ON msg.conversation_id = c.id
        WHERE c.user_id IN (SELECT user_id FROM members)
          AND msg.direction = 'inbound' AND msg.deleted_at IS NULL
          AND msg.sent_at > now() - interval '20 minutes'
          AND EXISTS (SELECT 1 FROM jsonb_array_elements(msg.media) e
            WHERE e->>'state' = 'pending' AND e->>'mimeType' LIKE 'audio/%'))::integer;
  END
  $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION
  app_private.box_record_start(uuid, text, text, text, boolean),
  app_private.box_save_usage(uuid, text, bigint, integer, integer, timestamptz),
  app_private.box_claim_resize(uuid, timestamptz),
  app_private.box_sizing_signals(uuid, timestamptz)
  FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION
  app_private.box_record_start(uuid, text, text, text, boolean),
  app_private.box_save_usage(uuid, text, bigint, integer, integer, timestamptz),
  app_private.box_claim_resize(uuid, timestamptz),
  app_private.box_sizing_signals(uuid, timestamptz)
  TO rift_app;
