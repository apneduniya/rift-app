-- Naming (docs/research/naming.md, Adarsh 2026-10-12): the people tier "family" becomes "relative"
-- (it clashed with household, family calendar and family group), and the memory fact kind
-- "routine" becomes "schedule" (it clashed with the product word "routine").
ALTER TYPE app.people_tier RENAME VALUE 'family' TO 'relative';
--> statement-breakpoint
ALTER TYPE app.fact_kind RENAME VALUE 'routine' TO 'schedule';
