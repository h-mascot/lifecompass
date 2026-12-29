BEGIN;

-- The budget is deployment-wide. These tables deliberately contain no
-- journal text, request bodies, user e-mail addresses, or other account data.
-- A month is represented by its UTC first day.
CREATE TABLE IF NOT EXISTS coach_budget_months (
  month date PRIMARY KEY CHECK (month = date_trunc('month', month)::date),
  cap_micros bigint NOT NULL CHECK (cap_micros BETWEEN 0 AND 15000000),
  spent_micros bigint NOT NULL DEFAULT 0 CHECK (spent_micros >= 0),
  reserved_micros bigint NOT NULL DEFAULT 0 CHECK (reserved_micros >= 0),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

CREATE TABLE IF NOT EXISTS coach_budget_reservations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  month date NOT NULL REFERENCES coach_budget_months(month),
  reserved_micros bigint NOT NULL CHECK (reserved_micros > 0),
  settled_micros bigint,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  settled_at timestamptz,
  CHECK (settled_micros IS NULL OR (settled_micros >= 0 AND settled_micros <= reserved_micros)),
  CHECK ((settled_micros IS NULL) = (settled_at IS NULL))
);
CREATE INDEX IF NOT EXISTS coach_budget_reservations_open
  ON coach_budget_reservations(month) WHERE settled_micros IS NULL;

-- Operator scoring charges are idempotent by a caller-supplied stable key.
CREATE TABLE IF NOT EXISTS coach_budget_charges (
  idempotency_key text PRIMARY KEY CHECK (length(btrim(idempotency_key)) BETWEEN 1 AND 200),
  month date NOT NULL REFERENCES coach_budget_months(month),
  amount_micros bigint NOT NULL CHECK (amount_micros > 0),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

-- Approval is intentionally one-shot. Keeping this separate from the mutable
-- consent flag means an operator command cannot re-enable a user who later
-- turned coaching off.
CREATE TABLE IF NOT EXISTS coach_operator_approvals (
  user_id uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  approved_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

COMMIT;
