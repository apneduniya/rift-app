-- A browser VM batch is one family's queued reads of one portal origin (ADR-0025 as built,
-- Adarsh 2026-10-18): a hostile page can only ever reach reads of its own site. Up to 5 reads a
-- batch; `p_limit` counts batches. Otherwise as in 0078.
CREATE OR REPLACE FUNCTION app_private.browser_claim_tasks(p_limit integer, p_lease interval)
  RETURNS TABLE (task_id uuid, household_id uuid, item_id uuid, platform text, origin text,
                 label text, member_id uuid, member_name text, requested_by uuid, purpose text)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog
  AS $$
  #variable_conflict use_column
  BEGIN
    UPDATE app.browser_tasks t SET state = 'failed', result = 'lost', finished_at = now(),
      updated_at = now()
    WHERE t.state IN ('running', 'waiting_check') AND t.lease_until <= now();
    UPDATE app.browser_tasks t SET state = 'failed', result = 'closed', finished_at = now(),
      updated_at = now()
    WHERE t.state = 'queued' AND NOT app_private.household_open(t.household_id);
    RETURN QUERY
      WITH queued AS (
        SELECT t.id, t.household_id, i.origin, t.created_at
        FROM app.browser_tasks t JOIN app.vault_items i ON i.id = t.item_id
        WHERE t.state = 'queued' AND app_private.household_open(t.household_id)
      ), due AS (
        SELECT q.household_id, q.origin FROM queued q
        GROUP BY q.household_id, q.origin
        ORDER BY min(q.created_at)
        LIMIT least(greatest(p_limit, 1), 20)
      ), ranked AS (
        SELECT q.id, row_number() OVER (PARTITION BY q.household_id, q.origin
                                        ORDER BY q.created_at) AS n
        FROM queued q JOIN due d ON d.household_id = q.household_id AND d.origin = q.origin
      ), picked AS (
        SELECT t.id FROM app.browser_tasks t
        WHERE t.id IN (SELECT r.id FROM ranked r WHERE r.n <= 5) AND t.state = 'queued'
        FOR UPDATE SKIP LOCKED
      ), claimed AS (
        UPDATE app.browser_tasks t SET state = 'running', started_at = now(),
          lease_until = now() + p_lease, updated_at = now()
        FROM picked WHERE t.id = picked.id
        RETURNING t.*
      )
      SELECT c.id, c.household_id, c.item_id, i.platform, i.origin, i.label, i.member_id,
             app_private.vault_member_name(i.member_id), c.requested_by, c.purpose
      FROM claimed c JOIN app.vault_items i ON i.id = c.item_id
      ORDER BY c.household_id, i.origin, c.created_at;
  END
  $$;
