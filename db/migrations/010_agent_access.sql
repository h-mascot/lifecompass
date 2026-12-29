BEGIN;

CREATE TABLE IF NOT EXISTS agent_tokens (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users ON DELETE CASCADE,
  agent text NOT NULL CHECK (length(btrim(agent)) BETWEEN 1 AND 80),
  token_hash text NOT NULL UNIQUE CHECK (token_hash ~ '^[0-9a-f]{64}$'),
  scopes text[] NOT NULL CHECK (
    cardinality(scopes) > 0 AND
    scopes <@ ARRAY['reviews:read','reviews:write','coaching:read','coaching:append']
  ),
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz,
  UNIQUE (user_id, id)
);

CREATE TABLE IF NOT EXISTS agent_activity (
  user_id uuid NOT NULL,
  token_id uuid NOT NULL,
  agent text NOT NULL,
  tool text NOT NULL,
  target_ids text[] NOT NULL DEFAULT '{}',
  outcome text NOT NULL,
  happened_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  FOREIGN KEY (user_id, token_id) REFERENCES agent_tokens(user_id, id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS agent_activity_recent ON agent_activity(user_id, happened_at DESC);

CREATE TABLE IF NOT EXISTS coaching_records (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users ON DELETE CASCADE,
  author text NOT NULL,
  kind text NOT NULL CHECK (kind IN ('commitment','session_note','follow_up','proposed_plan')),
  occurred_on date NOT NULL,
  due_on date,
  title text NOT NULL,
  body text NOT NULL,
  source text NOT NULL,
  relates_to uuid[],
  external_id text,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (user_id, author, external_id)
);
CREATE INDEX IF NOT EXISTS coaching_recent ON coaching_records(user_id, created_at DESC, id);

-- Permit the owner's account cascade, but no edits or individual removals.
CREATE OR REPLACE FUNCTION guard_coaching_record() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' AND NOT EXISTS (SELECT FROM users WHERE id = OLD.user_id) THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION 'Coaching records are append-only';
END;
$$;
CREATE OR REPLACE TRIGGER coaching_append_only BEFORE UPDATE OR DELETE ON coaching_records
FOR EACH ROW EXECUTE FUNCTION guard_coaching_record();

CREATE TABLE IF NOT EXISTS agent_answer_history (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id uuid NOT NULL,
  reflection_id text NOT NULL,
  question_id text NOT NULL,
  previous_value jsonb NOT NULL,
  token_id uuid NOT NULL,
  replaced_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  FOREIGN KEY (user_id, reflection_id) REFERENCES reflections(user_id, id) ON DELETE CASCADE,
  FOREIGN KEY (user_id, token_id) REFERENCES agent_tokens(user_id, id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS agent_answer_history_owner ON agent_answer_history(user_id, reflection_id);

-- Record the actual row locked by the upsert, including after a concurrent import.
CREATE OR REPLACE FUNCTION record_agent_replacement() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  token uuid := nullif(current_setting('lifecompass.agent_token_id', true), '')::uuid;
BEGIN
  IF token IS NOT NULL THEN
    INSERT INTO agent_answer_history(user_id, reflection_id, question_id, previous_value, token_id)
    VALUES (OLD.user_id, OLD.reflection_id, OLD.question_id, OLD.value, token);
  END IF;
  RETURN NEW;
END;
$$;
CREATE OR REPLACE TRIGGER agent_replacement BEFORE UPDATE OF value ON responses
FOR EACH ROW WHEN (OLD.value IS DISTINCT FROM NEW.value)
EXECUTE FUNCTION record_agent_replacement();

CREATE OR REPLACE FUNCTION guard_agent_answer_history() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  -- After a restore, account deletion may cascade through tokens before reviews.
  IF TG_OP = 'DELETE' AND (
    NOT EXISTS (SELECT FROM users WHERE id = OLD.user_id) OR
    NOT EXISTS (SELECT FROM reflections WHERE user_id = OLD.user_id AND id = OLD.reflection_id)
  ) THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION 'Agent answer history is append-only';
END;
$$;
CREATE OR REPLACE TRIGGER agent_answer_history_append_only BEFORE UPDATE OR DELETE ON agent_answer_history
FOR EACH ROW EXECUTE FUNCTION guard_agent_answer_history();

COMMIT;
