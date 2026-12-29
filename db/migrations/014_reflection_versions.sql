BEGIN;
CREATE INDEX IF NOT EXISTS reflection_successors
  ON reflections(user_id,upgraded_from,year,period,mode,created_at DESC,id DESC);

-- Keep all branches, including legacy imports. Only valid upgrades in the
-- same account and period supersede a parent. Editing an earlier answer
-- never changes the order. The id makes tied archive timestamps deterministic.
CREATE OR REPLACE VIEW reflection_versions AS
SELECT r.*, child.id AS successor_id,
  row_number() OVER (
    PARTITION BY r.user_id,r.year,r.period
    ORDER BY (child.id IS NULL) DESC, r.created_at DESC NULLS LAST,
             CASE r.mode WHEN 'deep' THEN 3 WHEN 'ok' THEN 2 ELSE 1 END DESC,
             r.started_at DESC NULLS LAST, r.id DESC
  ) = 1 AS is_current,
  row_number() OVER (
    PARTITION BY r.user_id,r.year,r.period
    ORDER BY r.created_at NULLS FIRST,
             CASE r.mode WHEN 'deep' THEN 3 WHEN 'ok' THEN 2 ELSE 1 END,
             r.started_at NULLS FIRST, r.id
  ) AS version_number
FROM reflections r
LEFT JOIN LATERAL (
  SELECT c.id FROM reflections c
  WHERE c.user_id=r.user_id AND c.year=r.year AND c.period=r.period
    AND c.upgraded_from=r.id
    AND c.mode=CASE r.mode WHEN 'quick' THEN 'ok' WHEN 'ok' THEN 'deep' END
  ORDER BY c.created_at DESC NULLS LAST, c.started_at DESC NULLS LAST, c.id DESC
  LIMIT 1
) child ON true;
COMMIT;
