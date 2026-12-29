BEGIN;

-- Blank legacy starts can have response rows, a stored progress percentage
-- or a completion date. Inspect the leaves of the answers themselves.
CREATE OR REPLACE VIEW reflection_versions AS
WITH filled AS NOT MATERIALIZED (
  SELECT a.user_id, a.reflection_id FROM responses a
  WHERE EXISTS (
    SELECT FROM jsonb_path_query(a.value, 'strict $.**') leaf
    WHERE jsonb_typeof(leaf) IN ('string','number','boolean')
      AND (leaf #>> '{}') ~ '[^[:space:]]'
  )
)
SELECT r.*, child.id AS successor_id,
  row_number() OVER (
    PARTITION BY r.user_id,r.year,r.period
    ORDER BY EXISTS (
      SELECT FROM filled f WHERE f.user_id=r.user_id AND f.reflection_id=r.id
    ) DESC,
    (child.id IS NULL) DESC, r.created_at DESC NULLS LAST,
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
  ORDER BY EXISTS (
    SELECT FROM filled f WHERE f.user_id=c.user_id AND f.reflection_id=c.id
  ) DESC, c.created_at DESC NULLS LAST, c.started_at DESC NULLS LAST, c.id DESC
  LIMIT 1
) child ON true;

COMMIT;
