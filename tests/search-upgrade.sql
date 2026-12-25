BEGIN;
CREATE SCHEMA legacy;
SET LOCAL search_path = legacy;
CREATE TABLE responses (
  value jsonb NOT NULL,
  search_vector tsvector GENERATED ALWAYS AS (to_tsvector('simple', value::text)) STORED
);
CREATE INDEX response_search ON responses USING gin(search_vector);
INSERT INTO responses VALUES ('"first\nmoonstone"');
\ir ../db/migrations/002_response_search.sql
DO $$
BEGIN
  IF NOT EXISTS (SELECT FROM responses WHERE search_vector @@ plainto_tsquery('simple', 'moonstone'))
     OR to_regclass('legacy.response_search') IS NULL THEN
    RAISE EXCEPTION 'Existing response search upgrade failed';
  END IF;
END $$;
ROLLBACK;
