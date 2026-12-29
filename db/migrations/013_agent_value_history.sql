BEGIN;
-- Use the same transaction-local identity as the v1 answer trigger. Only
-- save replaced items, not a growing copy of every day on each plan edit.
CREATE TABLE IF NOT EXISTS agent_value_history (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES users ON DELETE CASCADE,
  token_id uuid NOT NULL,
  kind text NOT NULL,
  item_key jsonb NOT NULL,
  previous_value jsonb NOT NULL,
  replaced_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  FOREIGN KEY (user_id,token_id) REFERENCES agent_tokens(user_id,id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS agent_value_history_owner ON agent_value_history(user_id,id);

CREATE OR REPLACE FUNCTION record_agent_values() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  token uuid := nullif(current_setting('lifecompass.agent_token_id',true),'')::uuid;
BEGIN
  IF token IS NULL THEN RETURN NEW; END IF;
  IF TG_TABLE_NAME = 'rating_context' THEN
    INSERT INTO agent_value_history(user_id,token_id,kind,item_key,previous_value)
    VALUES (OLD.user_id,token,'rating_context',
      jsonb_build_object('year',OLD.year,'question_id',OLD.question_id,'area_id',OLD.area_id),
      to_jsonb(OLD.context));
    RETURN NEW;
  END IF;

  IF OLD.plan ? 'purpose' AND OLD.plan->'purpose' IS DISTINCT FROM NEW.plan->'purpose' THEN
    INSERT INTO agent_value_history(user_id,token_id,kind,item_key,previous_value)
    VALUES (OLD.user_id,token,'purpose','{}',OLD.plan->'purpose');
  END IF;
  -- Match the natural keys used by restorePlan, including imports which
  -- replace a day with a different id on the same date.
  INSERT INTO agent_value_history(user_id,token_id,kind,item_key,previous_value)
    SELECT OLD.user_id,token,k.kind,jsonb_build_object(k.field,prior.item->k.field),prior.item
      FROM (VALUES ('aims','id'),('goals','id'),('days','date'),('reviews','period'),
                   ('proposals','proposalId'),('decisions','nextStep')) k(kind,field)
      CROSS JOIN LATERAL jsonb_array_elements(OLD.plan->k.kind) prior(item)
      LEFT JOIN LATERAL jsonb_array_elements(NEW.plan->k.kind) replacement(item)
        ON replacement.item->>k.field = prior.item->>k.field
      WHERE OLD.plan->k.kind IS DISTINCT FROM NEW.plan->k.kind
        AND prior.item IS DISTINCT FROM replacement.item;
  RETURN NEW;
END;
$$;
CREATE OR REPLACE TRIGGER agent_plan_replacement BEFORE UPDATE OF plan ON compass_plans
  FOR EACH ROW WHEN (OLD.plan IS DISTINCT FROM NEW.plan) EXECUTE FUNCTION record_agent_values();
CREATE OR REPLACE TRIGGER agent_context_replacement BEFORE UPDATE OF context ON rating_context
  FOR EACH ROW WHEN (OLD.context IS DISTINCT FROM NEW.context) EXECUTE FUNCTION record_agent_values();

CREATE OR REPLACE FUNCTION guard_agent_value_history() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' AND NOT EXISTS (SELECT FROM users WHERE id=OLD.user_id) THEN RETURN OLD; END IF;
  RAISE EXCEPTION 'Agent value history is append-only';
END;
$$;
CREATE OR REPLACE TRIGGER agent_value_history_append_only BEFORE UPDATE OR DELETE ON agent_value_history
  FOR EACH ROW EXECUTE FUNCTION guard_agent_value_history();
COMMIT;
