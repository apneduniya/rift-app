CREATE POLICY "messages_tag_turn" ON "app"."messages" AS PERMISSIVE FOR UPDATE TO public USING ("app"."messages"."direction" = 'inbound' and exists (select 1 from app.conversations c where c.id = "app"."messages"."conversation_id")) WITH CHECK ("app"."messages"."direction" = 'inbound');--> statement-breakpoint
GRANT UPDATE (turn_id) ON app.messages TO rift_app;
