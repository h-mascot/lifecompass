BEGIN;
-- 010 grants and their constraint stay intact. Extended tokens use a
-- versioned digest so old servers cannot accept their compatibility row.
ALTER TABLE agent_tokens ADD COLUMN IF NOT EXISTS permissions text[]
  CHECK (cardinality(permissions) > 0);

CREATE TABLE IF NOT EXISTS rating_context (
 user_id uuid REFERENCES users ON DELETE CASCADE, year int CHECK(year BETWEEN 1 AND 9999),
 question_id text, area_id text, context text NOT NULL CHECK(length(context)<=4000),
 PRIMARY KEY(user_id,year,question_id,area_id)
);
CREATE TABLE IF NOT EXISTS review_sources (
 user_id uuid REFERENCES users ON DELETE CASCADE, source text, enabled boolean NOT NULL,
 PRIMARY KEY(user_id,source)
);
CREATE TABLE IF NOT EXISTS review_evidence (
 user_id uuid, source text, year int CHECK(year BETWEEN 1 AND 9999),
 excerpt text NOT NULL CHECK(length(excerpt) BETWEEN 1 AND 2000),
 PRIMARY KEY(user_id,source,year),
 FOREIGN KEY(user_id,source) REFERENCES review_sources ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS agent_reviews (
 user_id uuid REFERENCES users ON DELETE CASCADE, year int CHECK(year BETWEEN 1 AND 9999),
 agent_name text, answers jsonb NOT NULL DEFAULT '{}',
 PRIMARY KEY(user_id,year,agent_name)
);
CREATE TABLE IF NOT EXISTS assessments (
 user_id uuid REFERENCES users ON DELETE CASCADE, id uuid DEFAULT gen_random_uuid(),
 year int NOT NULL CHECK(year BETWEEN 1 AND 9999),
 review_id text, agent_name text, question_id text NOT NULL, area_id text,
 author text NOT NULL, token_id uuid, independent boolean NOT NULL,
 answer jsonb, reasoning text NOT NULL, citations jsonb NOT NULL,
 revision int NOT NULL CHECK(revision>0), revises uuid,
 committed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 PRIMARY KEY(user_id,id),
 FOREIGN KEY(user_id,revises) REFERENCES assessments(user_id,id),
 FOREIGN KEY(user_id,token_id) REFERENCES agent_tokens(user_id,id) ON DELETE CASCADE,
 CHECK (num_nonnulls(review_id,agent_name)=1),
 CHECK ((revision=1)=(revises IS NULL)),
 CHECK (jsonb_array_length(citations)>0 OR answer IS NULL)
);
CREATE UNIQUE INDEX IF NOT EXISTS assessment_version ON assessments
 (user_id,year,coalesce(review_id,''),coalesce(agent_name,''),question_id,coalesce(area_id,''),author,(token_id IS NULL),revision);
CREATE OR REPLACE FUNCTION protect_assessments() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF TG_OP='DELETE' AND NOT EXISTS (SELECT FROM users WHERE id=OLD.user_id) THEN RETURN OLD; END IF;
 RAISE EXCEPTION 'Committed assessments are immutable';
END;
$$;
CREATE OR REPLACE TRIGGER assessments_immutable BEFORE UPDATE OR DELETE ON assessments
 FOR EACH ROW EXECUTE FUNCTION protect_assessments();

CREATE TABLE IF NOT EXISTS owner_activity (
 user_id uuid NOT NULL REFERENCES users ON DELETE CASCADE, action text NOT NULL,
 happened_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
COMMIT;
