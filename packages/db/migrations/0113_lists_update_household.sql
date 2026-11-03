-- OT-001: an owner could move their list into another family's household (UPDATE checked only
-- user_id). The update now has the insert policy's household rule.
ALTER POLICY "lists_owner_update" ON "app"."lists" TO public USING ("app"."lists"."user_id" = app_private.current_user_id()) WITH CHECK ("app"."lists"."user_id" = app_private.current_user_id()
        and ("app"."lists"."household_id" is null or "app"."lists"."household_id" in (select app_private.my_household_ids())));
