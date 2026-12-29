BEGIN;

-- Keep the item-level histories in 012/013. During an import also capture
-- the exact row locked by each upsert or derived progress update.
CREATE OR REPLACE FUNCTION record_agent_import_row() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  token uuid := nullif(current_setting('lifecompass.agent_token_id', true), '')::uuid;
  prior jsonb;
  item jsonb;
BEGIN
  IF token IS NULL OR current_setting('lifecompass.importing', true) IS DISTINCT FROM 'on' THEN
    RETURN NEW;
  END IF;
  prior := to_jsonb(OLD);
  -- NEW's generated search vector is not populated until after BEFORE triggers.
  -- Ignore it only for the comparison. The snapshot retains the original.
  IF (prior - 'search_vector') = (to_jsonb(NEW) - 'search_vector') THEN
    RETURN NEW;
  END IF;
  item := CASE TG_TABLE_NAME
    WHEN 'reflections' THEN jsonb_build_object('id', prior->'id')
    WHEN 'responses' THEN jsonb_build_object('reflection_id', prior->'reflection_id',
                                            'question_id', prior->'question_id')
    WHEN 'achievements' THEN jsonb_build_object('type', prior->'type')
    ELSE '{}'::jsonb
  END;
  INSERT INTO agent_value_history(user_id, token_id, kind, item_key, previous_value)
    VALUES (OLD.user_id, token, TG_TABLE_NAME, item, prior);
  RETURN NEW;
END;
$$;

CREATE OR REPLACE TRIGGER agent_import_row BEFORE UPDATE ON profiles
  FOR EACH ROW EXECUTE FUNCTION record_agent_import_row();
CREATE OR REPLACE TRIGGER agent_import_row BEFORE UPDATE ON reflections
  FOR EACH ROW EXECUTE FUNCTION record_agent_import_row();
CREATE OR REPLACE TRIGGER agent_import_row BEFORE UPDATE ON responses
  FOR EACH ROW EXECUTE FUNCTION record_agent_import_row();
CREATE OR REPLACE TRIGGER agent_import_row BEFORE UPDATE ON achievements
  FOR EACH ROW EXECUTE FUNCTION record_agent_import_row();
CREATE OR REPLACE TRIGGER agent_import_row BEFORE UPDATE ON compass_plans
  FOR EACH ROW EXECUTE FUNCTION record_agent_import_row();

COMMIT;
