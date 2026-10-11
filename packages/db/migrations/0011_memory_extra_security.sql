-- Episodes, procedures, review queue, profile versions, memory use log (ADR-0008).
ALTER TABLE app.episodes FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE app.episode_facts FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE app.procedures FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE app.memory_review_items FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE app.profile_versions FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE app.turn_memory_use FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
-- Forgetting a fact marks every episode built from it for rewrite, and drops it from the
-- "why did you say that?" log (ADR-0008: forget cascades to derived artefacts).
CREATE FUNCTION app_private.cascade_forget() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  BEGIN
    IF NEW.status = 'forgotten' AND OLD.status <> 'forgotten' THEN
      UPDATE app.episodes e SET dirty = true
      FROM app.episode_facts ef WHERE ef.episode_id = e.id AND ef.fact_id = NEW.id;
      DELETE FROM app.turn_memory_use WHERE fact_id = NEW.id;
    END IF;
    RETURN NEW;
  END
  $$;
--> statement-breakpoint
CREATE TRIGGER memory_facts_cascade_forget AFTER UPDATE OF status ON app.memory_facts
  FOR EACH ROW EXECUTE FUNCTION app_private.cascade_forget();
--> statement-breakpoint
GRANT SELECT, INSERT ON app.episodes, app.episode_facts, app.turn_memory_use TO rift_app;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON app.procedures, app.memory_review_items, app.profile_versions TO rift_app;
