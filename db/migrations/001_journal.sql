BEGIN;
CREATE TABLE IF NOT EXISTS users (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), email text UNIQUE NOT NULL,
 password_hash text NOT NULL, created_at timestamptz DEFAULT now()
);
CREATE TABLE IF NOT EXISTS sessions (
 token_hash text PRIMARY KEY, user_id uuid NOT NULL REFERENCES users ON DELETE CASCADE,
 expires_at timestamptz NOT NULL
);
CREATE TABLE IF NOT EXISTS magic_link_tokens (
 token_hash text PRIMARY KEY, user_id uuid NOT NULL REFERENCES users ON DELETE CASCADE,
 expires_at timestamptz NOT NULL
);
CREATE TABLE IF NOT EXISTS profiles (
 user_id uuid PRIMARY KEY REFERENCES users ON DELETE CASCADE,
 email text, full_name text, avatar_url text, theme text DEFAULT 'cosmic',
 created_at timestamptz DEFAULT now(), updated_at timestamptz DEFAULT now(), extra jsonb NOT NULL DEFAULT '{}'
);
CREATE TABLE IF NOT EXISTS reflections (
 user_id uuid REFERENCES users ON DELETE CASCADE, id text DEFAULT gen_random_uuid()::text,
 year integer NOT NULL, period text NOT NULL DEFAULT 'year_end' CHECK(period IN ('q1','mid_year','year_end')),
 period_label text, mode text NOT NULL CHECK(mode IN ('quick','ok','deep')),
 progress integer DEFAULT 0 CHECK(progress BETWEEN 0 AND 100), completed boolean DEFAULT false,
 started_at timestamptz DEFAULT now(), completed_at timestamptz, upgraded_from text,
 created_at timestamptz DEFAULT now(), updated_at timestamptz DEFAULT now(), extra jsonb NOT NULL DEFAULT '{}',
 PRIMARY KEY(user_id,id)
);
CREATE TABLE IF NOT EXISTS responses (
 user_id uuid NOT NULL, id text NOT NULL DEFAULT gen_random_uuid()::text,
 reflection_id text NOT NULL, question_id text NOT NULL, value jsonb NOT NULL,
 created_at timestamptz DEFAULT now(), updated_at timestamptz DEFAULT now(), extra jsonb NOT NULL DEFAULT '{}',
 search_vector tsvector GENERATED ALWAYS AS (jsonb_to_tsvector('simple', value, '["string", "numeric"]')) STORED,
 PRIMARY KEY(user_id,reflection_id,question_id),
 FOREIGN KEY(user_id,reflection_id) REFERENCES reflections ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS response_search ON responses USING gin(search_vector);
CREATE TABLE IF NOT EXISTS achievements (
 user_id uuid REFERENCES users ON DELETE CASCADE, id text NOT NULL DEFAULT gen_random_uuid()::text,
 type text NOT NULL, unlocked_at timestamptz DEFAULT now(), extra jsonb NOT NULL DEFAULT '{}',
 PRIMARY KEY(user_id,type)
);
CREATE TABLE IF NOT EXISTS import_audits (
 user_id uuid NOT NULL REFERENCES users ON DELETE CASCADE,
 imported_at timestamptz DEFAULT now(), summary jsonb NOT NULL
);
COMMIT;
