-- The Trip page (ADR-0029, on ADR-0022's live pages). Every table is system-only (RLS forced, no
-- policies, no grants): members reach them only through the functions below. Who sees a trip:
-- every member of its family. Who changes it: the admin and co-admin; a child only sets their own
-- pick on a trip they travel on. A booking reference is returned only to parents and to the
-- person whose mail or chat it came from. A trip of another family and a made-up id raise the
-- same error, so nobody can tell "not yours" from "doesn't exist".
--
-- 'trip' was added to app.live_page_kind in 0091, in the same transaction as this file, so it is
-- used only inside plpgsql bodies (resolved when they run, after the commit).
ALTER TABLE app.trips FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE app.trip_travellers FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE app.trip_items FORCE ROW LEVEL SECURITY;
--> statement-breakpoint

-- The trip the current user wants, if it is their family's; else 'family: not_allowed'.
CREATE FUNCTION app_private.trip_get(p_trip uuid) RETURNS app.trips
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  DECLARE
    v_me app.household_members%ROWTYPE := app_private.week_me();
    v_trip app.trips%ROWTYPE;
  BEGIN
    SELECT * INTO v_trip FROM app.trips t
    WHERE t.id = p_trip AND t.household_id = v_me.household_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'family: not_allowed' USING ERRCODE = 'insufficient_privilege';
    END IF;
    RETURN v_trip;
  END
  $$;
--> statement-breakpoint

-- A visible change to one of a family's trips.
CREATE FUNCTION app_private.trip_bump(p_household uuid, p_trip uuid) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  BEGIN
    INSERT INTO app.live_pages (household_id, kind, revision)
    VALUES (p_household, 'trip'::app.live_page_kind, 1)
    ON CONFLICT (household_id, kind) DO UPDATE SET revision = app.live_pages.revision + 1;
    IF p_trip IS NOT NULL THEN
      UPDATE app.trips SET changed_at = now() WHERE id = p_trip;
    END IF;
  END
  $$;
--> statement-breakpoint

-- The family's trips, soonest first (undated last).
CREATE FUNCTION app_private.trip_list()
  RETURNS TABLE (id uuid, title text, starts_on date, ends_on date, summary text,
                 budget_minor bigint, currency text, changed_at timestamptz, travellers integer,
                 items integer)
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  #variable_conflict use_column
  DECLARE v_me app.household_members%ROWTYPE := app_private.week_me();
  BEGIN
    RETURN QUERY
      SELECT t.id, t.title, t.starts_on, t.ends_on, t.summary, t.budget_minor, t.currency,
             t.changed_at,
             (SELECT count(*)::integer FROM app.trip_travellers tt WHERE tt.trip_id = t.id),
             (SELECT count(*)::integer FROM app.trip_items i
              WHERE i.trip_id = t.id AND i.removed_at IS NULL)
      FROM app.trips t
      WHERE t.household_id = v_me.household_id
      ORDER BY t.starts_on NULLS LAST, t.created_at, t.id;
  END
  $$;
--> statement-breakpoint

-- One trip's head, with whether the viewer is a parent and the family's page revision.
CREATE FUNCTION app_private.trip_view(p_trip uuid)
  RETURNS TABLE (id uuid, title text, starts_on date, ends_on date, summary text,
                 budget_minor bigint, currency text, created_at timestamptz,
                 changed_at timestamptz, revision bigint, parent boolean, me uuid)
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  #variable_conflict use_column
  DECLARE
    v_me app.household_members%ROWTYPE := app_private.week_me();
    v_trip app.trips%ROWTYPE := app_private.trip_get(p_trip);
  BEGIN
    RETURN QUERY
      SELECT v_trip.id, v_trip.title, v_trip.starts_on, v_trip.ends_on, v_trip.summary,
             v_trip.budget_minor, v_trip.currency, v_trip.created_at, v_trip.changed_at,
             coalesce((SELECT p.revision FROM app.live_pages p
                       WHERE p.household_id = v_trip.household_id
                         AND p.kind = 'trip'::app.live_page_kind), 0),
             v_me.role IN ('admin', 'co_admin'), v_me.id;
  END
  $$;
--> statement-breakpoint

-- Who goes, in the family's order.
CREATE FUNCTION app_private.trip_travellers_of(p_trip uuid)
  RETURNS TABLE (member_id uuid, name text, role app.member_role, colour app.member_colour,
                 me boolean)
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  #variable_conflict use_column
  DECLARE
    v_me app.household_members%ROWTYPE := app_private.week_me();
    v_trip app.trips%ROWTYPE := app_private.trip_get(p_trip);
  BEGIN
    RETURN QUERY
      SELECT m.id, coalesce(m.display_name, u.display_name, ''), m.role, m.colour, m.id = v_me.id
      FROM app.trip_travellers tt
      JOIN app.household_members m ON m.id = tt.member_id
      LEFT JOIN app.users u ON u.id = m.user_id
      WHERE tt.trip_id = v_trip.id AND m.household_id = v_trip.household_id
      ORDER BY m.joined_at, m.id;
  END
  $$;
--> statement-breakpoint

-- A trip's items as the viewer may see them: the reference only for parents and the person it
-- came from.
CREATE FUNCTION app_private.trip_items_of(p_trip uuid)
  RETURNS TABLE (id uuid, kind app.trip_item_kind, title text, detail text, day date,
                 at_time text, end_day date, end_time text, status app.trip_item_status,
                 reference text, price_minor bigint, currency text, cancel_by date,
                 pick_member_id uuid, source app.trip_source, source_label text, mine boolean,
                 first_seen_at timestamptz, changed_at timestamptz)
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  #variable_conflict use_column
  DECLARE
    v_me app.household_members%ROWTYPE := app_private.week_me();
    v_trip app.trips%ROWTYPE := app_private.trip_get(p_trip);
    v_parent boolean := v_me.role IN ('admin', 'co_admin');
  BEGIN
    RETURN QUERY
      SELECT i.id, i.kind, i.title, i.detail, i.day, i.at_time, i.end_day, i.end_time, i.status,
             CASE WHEN v_parent OR i.source_user_id = v_me.user_id THEN i.reference END,
             i.price_minor, i.currency, i.cancel_by, i.pick_member_id, i.source, i.source_label,
             i.source_user_id IS NOT DISTINCT FROM v_me.user_id, i.first_seen_at, i.changed_at
      FROM app.trip_items i
      WHERE i.trip_id = v_trip.id AND i.removed_at IS NULL
      ORDER BY i.day NULLS LAST, i.at_time NULLS FIRST, i.first_seen_at, i.id;
  END
  $$;
--> statement-breakpoint

-- Parents: create a trip (p_trip null; a title is needed) or change one. Null keeps a field as it
-- is; p_travellers, when given, replaces who goes (members of the family only). Trips that ended
-- more than 180 days ago are deleted here. Returns the trip's id.
CREATE FUNCTION app_private.trip_save(
  p_trip uuid, p_title text, p_starts date, p_ends date, p_summary text, p_budget_minor bigint,
  p_currency text, p_travellers uuid[]
) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  DECLARE
    v_me app.household_members%ROWTYPE := app_private.week_me();
    v_trip app.trips%ROWTYPE;
    v_id uuid;
  BEGIN
    IF v_me.role NOT IN ('admin', 'co_admin') THEN
      RAISE EXCEPTION 'family: not_allowed' USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF p_travellers IS NOT NULL AND EXISTS (
      SELECT 1 FROM unnest(p_travellers) AS x(member_id)
      WHERE NOT EXISTS (SELECT 1 FROM app.household_members m
                        WHERE m.id = x.member_id AND m.household_id = v_me.household_id)
    ) THEN
      RAISE EXCEPTION 'family: not_allowed' USING ERRCODE = 'insufficient_privilege';
    END IF;
    DELETE FROM app.trips t
    WHERE t.household_id = v_me.household_id AND t.ends_on < current_date - 180;
    IF p_trip IS NULL THEN
      IF nullif(btrim(p_title), '') IS NULL THEN
        RAISE EXCEPTION 'trip: title_needed';
      END IF;
      v_id := uuidv7();
      INSERT INTO app.trips (id, household_id, title, starts_on, ends_on, summary, budget_minor,
                             currency, created_by)
      VALUES (v_id, v_me.household_id, left(btrim(p_title), 80), p_starts, p_ends,
              left(nullif(btrim(p_summary), ''), 300), p_budget_minor, p_currency,
              v_me.user_id);
    ELSE
      v_trip := app_private.trip_get(p_trip);
      v_id := v_trip.id;
      UPDATE app.trips
      SET title = coalesce(left(nullif(btrim(p_title), ''), 80), title),
          starts_on = coalesce(p_starts, starts_on),
          ends_on = coalesce(p_ends, ends_on),
          summary = coalesce(left(nullif(btrim(p_summary), ''), 300), summary),
          budget_minor = coalesce(p_budget_minor, budget_minor),
          currency = coalesce(p_currency, currency)
      WHERE id = v_id;
    END IF;
    IF p_travellers IS NOT NULL THEN
      DELETE FROM app.trip_travellers tt
      WHERE tt.trip_id = v_id AND tt.member_id <> ALL (p_travellers);
      INSERT INTO app.trip_travellers (trip_id, member_id)
      SELECT v_id, x FROM unnest(p_travellers) AS x ON CONFLICT DO NOTHING;
    END IF;
    PERFORM app_private.trip_bump(v_me.household_id, v_id);
    RETURN v_id;
  END
  $$;
--> statement-breakpoint

-- Parents: upsert a trip's bookings and day items by their key (external_id); returns how many
-- changed. An optional field left null keeps what is stored. Anything a mail read touched stays
-- `mail` (outside content); the label follows the latest source of that kind.
CREATE FUNCTION app_private.trip_upsert_items(
  p_trip uuid, p_source app.trip_source, p_label text, p_items jsonb
) RETURNS integer
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  DECLARE
    v_me app.household_members%ROWTYPE := app_private.week_me();
    v_trip app.trips%ROWTYPE := app_private.trip_get(p_trip);
    v_item jsonb;
    v_row app.trip_items%ROWTYPE;
    v_changes integer := 0;
    v_ext text;
    v_title text;
    v_kind app.trip_item_kind;
    v_status app.trip_item_status;
    v_day date;
    v_end_day date;
    v_cancel date;
    v_price bigint;
    v_source app.trip_source;
    v_label text;
    v_new app.trip_items%ROWTYPE;
  BEGIN
    IF v_me.role NOT IN ('admin', 'co_admin') THEN
      RAISE EXCEPTION 'family: not_allowed' USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF jsonb_typeof(p_items) IS DISTINCT FROM 'array' OR jsonb_array_length(p_items) > 60 THEN
      RAISE EXCEPTION 'trip: bad_items';
    END IF;
    v_label := left(nullif(btrim(p_label), ''), 80);
    IF v_label IS NULL THEN
      RAISE EXCEPTION 'trip: bad_items';
    END IF;
    FOR v_item IN SELECT value FROM jsonb_array_elements(p_items) LOOP
      v_ext := left(v_item ->> 'external_id', 300);
      v_title := left(nullif(btrim(v_item ->> 'title'), ''), 120);
      CONTINUE WHEN v_ext IS NULL OR v_title IS NULL;
      BEGIN
        v_kind := (v_item ->> 'kind')::app.trip_item_kind;
        v_status := (v_item ->> 'status')::app.trip_item_status;
        v_day := (v_item ->> 'day')::date;
        v_end_day := (v_item ->> 'end_day')::date;
        v_cancel := (v_item ->> 'cancel_by')::date;
        v_price := (v_item ->> 'price_minor')::bigint;
      EXCEPTION WHEN invalid_text_representation OR datetime_field_overflow
                     OR invalid_datetime_format OR numeric_value_out_of_range THEN
        CONTINUE;
      END;
      CONTINUE WHEN v_kind IS NULL;
      v_new.detail := left(nullif(btrim(v_item ->> 'detail'), ''), 200);
      v_new.at_time := v_item ->> 'at_time';
      v_new.end_time := v_item ->> 'end_time';
      CONTINUE WHEN v_new.at_time !~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'
                 OR v_new.end_time !~ '^([01][0-9]|2[0-3]):[0-5][0-9]$';
      v_new.reference := left(nullif(btrim(v_item ->> 'reference'), ''), 40);
      v_new.currency := v_item ->> 'currency';
      CONTINUE WHEN v_new.currency !~ '^[A-Z]{3}$' OR v_price < 0;

      SELECT * INTO v_row FROM app.trip_items i
      WHERE i.trip_id = v_trip.id AND i.external_id = v_ext
      FOR UPDATE;
      IF NOT FOUND THEN
        INSERT INTO app.trip_items (id, trip_id, household_id, kind, title, detail, day, at_time,
                                    end_day, end_time, status, reference, price_minor, currency,
                                    cancel_by, source, source_label, source_user_id, external_id)
        VALUES (uuidv7(), v_trip.id, v_trip.household_id, v_kind, v_title, v_new.detail, v_day,
                v_new.at_time, v_end_day, v_new.end_time, coalesce(v_status, 'planned'),
                v_new.reference, v_price, v_new.currency, v_cancel, p_source, v_label,
                v_me.user_id, v_ext);
        v_changes := v_changes + 1;
      ELSE
        v_source := CASE WHEN v_row.source = 'mail' OR p_source = 'mail'
                         THEN 'mail'::app.trip_source ELSE 'chat'::app.trip_source END;
        UPDATE app.trip_items
        SET kind = v_kind, title = v_title,
            detail = coalesce(v_new.detail, detail),
            day = coalesce(v_day, day), at_time = coalesce(v_new.at_time, at_time),
            end_day = coalesce(v_end_day, end_day), end_time = coalesce(v_new.end_time, end_time),
            status = coalesce(v_status, status),
            reference = coalesce(v_new.reference, reference),
            price_minor = coalesce(v_price, price_minor),
            currency = coalesce(v_new.currency, currency),
            cancel_by = coalesce(v_cancel, cancel_by),
            source = v_source,
            source_label = CASE WHEN v_row.source = 'mail' AND p_source = 'chat'
                                THEN source_label ELSE v_label END,
            source_user_id = CASE WHEN v_row.source = 'mail' AND p_source = 'chat'
                                  THEN source_user_id ELSE v_me.user_id END,
            removed_at = NULL, changed_at = now()
        WHERE id = v_row.id;
        v_changes := v_changes + 1;
      END IF;
    END LOOP;
    IF v_changes > 0 THEN
      PERFORM app_private.trip_bump(v_trip.household_id, v_trip.id);
    END IF;
    RETURN v_changes;
  END
  $$;
--> statement-breakpoint

-- A member's one pick on a trip (p_item null clears it). Parents set anyone's who travels; a
-- child only their own, on a trip they travel on, and not over someone else's pick.
CREATE FUNCTION app_private.trip_set_pick(p_trip uuid, p_item uuid, p_member uuid)
  RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  DECLARE
    v_me app.household_members%ROWTYPE := app_private.week_me();
    v_trip app.trips%ROWTYPE := app_private.trip_get(p_trip);
  BEGIN
    IF NOT (v_me.role IN ('admin', 'co_admin') OR v_me.id = p_member)
       OR NOT EXISTS (SELECT 1 FROM app.trip_travellers tt
                      WHERE tt.trip_id = v_trip.id AND tt.member_id = p_member) THEN
      RAISE EXCEPTION 'family: not_allowed' USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF p_item IS NOT NULL AND NOT EXISTS (
      SELECT 1 FROM app.trip_items i
      WHERE i.id = p_item AND i.trip_id = v_trip.id AND i.removed_at IS NULL
    ) THEN
      RAISE EXCEPTION 'trip: no_item';
    END IF;
    -- Someone else's pick is changed only by a parent.
    IF v_me.role NOT IN ('admin', 'co_admin') AND EXISTS (
      SELECT 1 FROM app.trip_items i
      WHERE i.id = p_item AND i.pick_member_id IS NOT NULL AND i.pick_member_id <> p_member
    ) THEN
      RAISE EXCEPTION 'trip: picked';
    END IF;
    UPDATE app.trip_items SET pick_member_id = NULL, changed_at = now()
    WHERE trip_id = v_trip.id AND pick_member_id = p_member;
    IF p_item IS NOT NULL THEN
      UPDATE app.trip_items SET pick_member_id = p_member, changed_at = now() WHERE id = p_item;
    END IF;
    PERFORM app_private.trip_bump(v_trip.household_id, v_trip.id);
  END
  $$;
--> statement-breakpoint

-- Parents: take items off a trip (kept as removed, so a later read of the same booking brings it
-- back). Returns how many went.
CREATE FUNCTION app_private.trip_remove_items(p_trip uuid, p_items uuid[]) RETURNS integer
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  DECLARE
    v_me app.household_members%ROWTYPE := app_private.week_me();
    v_trip app.trips%ROWTYPE := app_private.trip_get(p_trip);
    v_n integer;
  BEGIN
    IF v_me.role NOT IN ('admin', 'co_admin') THEN
      RAISE EXCEPTION 'family: not_allowed' USING ERRCODE = 'insufficient_privilege';
    END IF;
    UPDATE app.trip_items
    SET removed_at = now(), pick_member_id = NULL, changed_at = now()
    WHERE trip_id = v_trip.id AND id = ANY (p_items) AND removed_at IS NULL;
    GET DIAGNOSTICS v_n = ROW_COUNT;
    IF v_n > 0 THEN
      PERFORM app_private.trip_bump(v_trip.household_id, v_trip.id);
    END IF;
    RETURN v_n;
  END
  $$;
--> statement-breakpoint

-- Parents: delete a trip and everything on it.
CREATE FUNCTION app_private.trip_delete(p_trip uuid) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  DECLARE
    v_me app.household_members%ROWTYPE := app_private.week_me();
    v_trip app.trips%ROWTYPE := app_private.trip_get(p_trip);
  BEGIN
    IF v_me.role NOT IN ('admin', 'co_admin') THEN
      RAISE EXCEPTION 'family: not_allowed' USING ERRCODE = 'insufficient_privilege';
    END IF;
    DELETE FROM app.trips WHERE id = v_trip.id;
    PERFORM app_private.trip_bump(v_trip.household_id, NULL);
  END
  $$;
--> statement-breakpoint

REVOKE ALL ON FUNCTION
  app_private.trip_get(uuid),
  app_private.trip_bump(uuid, uuid),
  app_private.trip_list(),
  app_private.trip_view(uuid),
  app_private.trip_travellers_of(uuid),
  app_private.trip_items_of(uuid),
  app_private.trip_save(uuid, text, date, date, text, bigint, text, uuid[]),
  app_private.trip_upsert_items(uuid, app.trip_source, text, jsonb),
  app_private.trip_set_pick(uuid, uuid, uuid),
  app_private.trip_remove_items(uuid, uuid[]),
  app_private.trip_delete(uuid)
  FROM PUBLIC;
--> statement-breakpoint
-- Internal helpers (trip_get, trip_bump) stay callable only from the functions above.
GRANT EXECUTE ON FUNCTION
  app_private.trip_list(),
  app_private.trip_view(uuid),
  app_private.trip_travellers_of(uuid),
  app_private.trip_items_of(uuid),
  app_private.trip_save(uuid, text, date, date, text, bigint, text, uuid[]),
  app_private.trip_upsert_items(uuid, app.trip_source, text, jsonb),
  app_private.trip_set_pick(uuid, uuid, uuid),
  app_private.trip_remove_items(uuid, uuid[]),
  app_private.trip_delete(uuid)
  TO rift_app;
