-- PostgreSQL 14 requires replacing the stored column to change its expression.
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = current_schema() AND table_name = 'responses'
      AND column_name = 'search_vector' AND generation_expression LIKE 'to_tsvector(%'
  ) THEN
    ALTER TABLE responses DROP COLUMN search_vector;
    ALTER TABLE responses ADD COLUMN search_vector tsvector
      GENERATED ALWAYS AS (jsonb_to_tsvector('simple', value, '["string", "numeric"]')) STORED;
    CREATE INDEX response_search ON responses USING gin(search_vector);
  END IF;
END $$;
