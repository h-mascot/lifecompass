BEGIN;
DO $$
DECLARE
  owner_id uuid;
  before_count bigint;
BEGIN
  IF current_database() <> 'check_restored' OR current_setting('data_directory') NOT LIKE '%/lifecompass-pg14/data' THEN
    RAISE EXCEPTION 'This test requires a disposable restore';
  END IF;
  SELECT a.user_id INTO STRICT owner_id
    FROM assessments a JOIN agent_answer_history h ON h.user_id=a.user_id
    JOIN agent_value_history v ON v.user_id=a.user_id
    WHERE a.token_id IS NOT NULL LIMIT 1;
  SELECT count(*) INTO before_count FROM users;
  DELETE FROM users WHERE id=owner_id;
  IF EXISTS (SELECT FROM assessments WHERE user_id=owner_id)
     OR EXISTS (SELECT FROM agent_answer_history WHERE user_id=owner_id)
     OR EXISTS (SELECT FROM agent_value_history WHERE user_id=owner_id)
     OR EXISTS (SELECT FROM agent_tokens WHERE user_id=owner_id)
     OR (SELECT count(*) FROM users) <> before_count-1 THEN
    RAISE EXCEPTION 'Account cascade did not stay within the selected owner';
  END IF;
  RAISE NOTICE 'Restored synthetic owner cascade passed';
END;
$$;
ROLLBACK;
