-- Daily summary default by role (Adarsh, 2026-10-18): on for the admin and co-admin, off for
-- children and child profiles, who can turn it on in Settings. A column default can't depend on
-- the role, so new child rows (an invite redeemed as a child, a child profile) and rows that
-- become a child's are switched off here; a child profile claimed by its child keeps whatever it
-- had. Existing children are switched off once (an earlier explicit "on" can't be told apart from
-- the old default); the worker's reconciler then pauses their summary routines.
CREATE FUNCTION app_private.member_summary_default() RETURNS trigger
  LANGUAGE plpgsql SET search_path = pg_catalog
  AS $$
  BEGIN
    IF NEW.role IN ('child', 'child_profile')
       AND (TG_OP = 'INSERT' OR OLD.role NOT IN ('child', 'child_profile')) THEN
      NEW.daily_summary := false;
    END IF;
    RETURN NEW;
  END
  $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_private.member_summary_default() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER household_members_summary_default
  BEFORE INSERT OR UPDATE OF role ON app.household_members
  FOR EACH ROW EXECUTE FUNCTION app_private.member_summary_default();
--> statement-breakpoint
UPDATE app.household_members SET daily_summary = false
WHERE role IN ('child', 'child_profile') AND daily_summary;
--> statement-breakpoint

-- Flow E7: removing an account also bumps the family's page, so Family Week drops its items at
-- once (same signature and grants as 0049).
CREATE OR REPLACE FUNCTION app_private.week_forget_account(p_account text) RETURNS integer
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  DECLARE
    v_user uuid := app_private.current_user_id();
    v_account text := lower(btrim(p_account));
    v_items integer;
    v_household uuid;
  BEGIN
    IF v_user IS NULL OR v_account IS NULL OR v_account = '' THEN
      RETURN 0;
    END IF;
    DELETE FROM app.week_items i WHERE i.source_user_id = v_user AND lower(i.account) = v_account;
    GET DIAGNOSTICS v_items = ROW_COUNT;
    DELETE FROM app.week_sources s WHERE s.user_id = v_user AND lower(s.account) = v_account;
    DELETE FROM app.week_otie_events e WHERE e.user_id = v_user AND lower(e.account) = v_account;
    DELETE FROM app.week_suppressed x
    WHERE x.source_user_id = v_user AND lower(x.account) = v_account;
    SELECT m.household_id INTO v_household FROM app.household_members m WHERE m.user_id = v_user;
    IF v_items > 0 AND v_household IS NOT NULL THEN
      PERFORM app_private.week_bump(v_household);
    END IF;
    INSERT INTO app.audit_events (id, user_id, actor, type, data)
    VALUES (uuidv7(), v_user, 'user', 'account.data_deleted', jsonb_build_object('items', v_items));
    RETURN v_items;
  END
  $$;
