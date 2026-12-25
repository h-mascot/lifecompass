BEGIN;
ALTER TABLE sessions ADD COLUMN IF NOT EXISTS last_seen_at timestamptz NOT NULL DEFAULT now();
CREATE INDEX IF NOT EXISTS sessions_idle ON sessions(last_seen_at);
CREATE INDEX IF NOT EXISTS sessions_expiry ON sessions(expires_at);
CREATE INDEX IF NOT EXISTS magic_expiry ON magic_link_tokens(expires_at);
DELETE FROM magic_link_tokens a USING magic_link_tokens b
 WHERE a.user_id=b.user_id AND (a.expires_at,a.token_hash)<(b.expires_at,b.token_hash);
CREATE UNIQUE INDEX IF NOT EXISTS magic_user ON magic_link_tokens(user_id);
CREATE TABLE IF NOT EXISTS auth_limits (
 bucket text PRIMARY KEY, hits integer NOT NULL, expires_at timestamptz NOT NULL
);
CREATE INDEX IF NOT EXISTS auth_expiry ON auth_limits(expires_at);
COMMIT;
