-- Connected accounts and AI plans: RLS for owners too, and grants (ADR-0005, ADR-0007, ADR-0009).
ALTER TABLE app.connected_accounts FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE app.ai_plans FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE TRIGGER connected_accounts_touch BEFORE UPDATE ON app.connected_accounts
  FOR EACH ROW EXECUTE FUNCTION app_private.touch_updated_at();
--> statement-breakpoint
CREATE TRIGGER ai_plans_touch BEFORE UPDATE ON app.ai_plans
  FOR EACH ROW EXECUTE FUNCTION app_private.touch_updated_at();
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON app.connected_accounts TO rift_app;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON app.ai_plans TO rift_app;
