-- Memory tables: RLS for owners too, forget, and the app role's grants (ADR-0007, ADR-0008).
ALTER TABLE app.chat_groups FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE app.chat_group_members FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE app.source_refs FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE app.memory_facts FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE app.memory_fact_sources FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE app.entities FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE app.entity_aliases FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE app.fact_entities FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE TRIGGER chat_groups_touch BEFORE UPDATE ON app.chat_groups
  FOR EACH ROW EXECUTE FUNCTION app_private.touch_updated_at();
--> statement-breakpoint
CREATE TRIGGER memory_facts_touch BEFORE UPDATE ON app.memory_facts
  FOR EACH ROW EXECUTE FUNCTION app_private.touch_updated_at();
--> statement-breakpoint
-- "Forget that" (ADR-0008: forget means forget). Allowed for the adult who stated a private or
-- household fact in a 1:1 turn, and for a household adult who is a current member of the group for
-- a group fact. Clears the embedding and the evidence quotes, so the text survives nowhere in
-- memory. Returns false if the caller may not forget it (or it doesn't exist): no enumeration.
CREATE FUNCTION app_private.forget_fact(p_fact_id uuid) RETURNS boolean
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  DECLARE
    v_user uuid := app_private.current_user_id();
    v_fact app.memory_facts%ROWTYPE;
  BEGIN
    IF v_user IS NULL OR app_private.current_scope() <> 'private' THEN
      RETURN false;
    END IF;
    SELECT * INTO v_fact FROM app.memory_facts WHERE id = p_fact_id FOR UPDATE;
    IF NOT FOUND OR v_fact.status IN ('forgotten', 'quarantined', 'merged') THEN
      RETURN false;
    END IF;
    IF v_fact.visibility IN ('private', 'household') AND v_fact.owner_user_id <> v_user THEN
      RETURN false;
    END IF;
    IF v_fact.visibility = 'group' AND NOT EXISTS (
      SELECT 1 FROM app.chat_group_members m
      WHERE m.group_id = v_fact.group_id AND m.user_id = v_user
        AND m.left_at IS NULL AND m.tier = 'household_adult'
    ) THEN
      RETURN false;
    END IF;
    UPDATE app.memory_facts SET status = 'forgotten', embedding = NULL, revision = revision + 1
    WHERE id = p_fact_id;
    UPDATE app.memory_fact_sources SET evidence_quote = '' WHERE fact_id = p_fact_id;
    INSERT INTO app.audit_events (id, user_id, actor, type, data)
    VALUES (gen_random_uuid(), v_user, 'user', 'memory.forget', jsonb_build_object('fact_id', p_fact_id));
    RETURN true;
  END
  $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_private.forget_fact(uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION
  app_private.current_scope(),
  app_private.current_group_id(),
  app_private.my_group_ids(),
  app_private.group_visible_from(uuid),
  app_private.forget_fact(uuid)
  TO rift_app;
--> statement-breakpoint
GRANT SELECT ON app.chat_groups, app.chat_group_members TO rift_app;
--> statement-breakpoint
GRANT SELECT, INSERT ON app.source_refs TO rift_app;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON app.memory_facts, app.entities TO rift_app;
--> statement-breakpoint
GRANT SELECT, INSERT, DELETE ON app.memory_fact_sources, app.entity_aliases, app.fact_entities TO rift_app;
