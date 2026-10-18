-- An account whose address was never learned is stored and listed under its label
-- ("Google Calendar account 4cce": the app name and the connection id's last four), so Family
-- Week items carry that label as their account. Matching only on the address made such an
-- account never count as shared, whatever the parent chose: no handover, no titles for the
-- family (live run 2). The label is matched too, for accounts with no address.
CREATE OR REPLACE FUNCTION app_private.week_account_shares(p_user uuid, p_toolkit text, p_account text)
  RETURNS boolean
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  BEGIN
    RETURN EXISTS (
      SELECT 1 FROM app.connected_accounts a
      WHERE a.user_id = p_user AND a.provider = 'composio' AND a.toolkit = p_toolkit
        AND a.sharing = 'family_items'
        AND (a.email = lower(btrim(p_account))
             OR (a.email IS NULL AND p_account LIKE '% account ____'
                 AND right(p_account, 4) = right(a.id::text, 4))));
  END
  $$;
