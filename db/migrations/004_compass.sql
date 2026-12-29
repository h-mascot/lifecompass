-- One private aggregate per account. The legacy journal remains independent.
CREATE TABLE IF NOT EXISTS compass_plans (
  user_id uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  revision bigint NOT NULL DEFAULT 0 CHECK (revision >= 0),
  model_opt_in boolean NOT NULL DEFAULT false,
  plan jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(plan) = 'object')
);
