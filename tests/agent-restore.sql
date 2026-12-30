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
    JOIN rating_context c ON c.user_id=a.user_id
    WHERE a.token_id IS NOT NULL AND c.year=2098
      AND c.question_id IN ('dreams','word_of_year') LIMIT 1;
  IF (SELECT count(*) FROM rating_context
      WHERE user_id=owner_id AND year=2098) <> 2
     OR NOT EXISTS (SELECT FROM rating_context
        WHERE user_id=owner_id AND year=2098 AND question_id='dreams'
          AND area_id='' AND context='Dreams overwritten')
     OR NOT EXISTS (SELECT FROM rating_context
        WHERE user_id=owner_id AND year=2098 AND question_id='word_of_year'
          AND area_id='' AND context='Word overwritten') THEN
    RAISE EXCEPTION 'Restored non-rating context rows are incomplete';
  END IF;
  IF (SELECT count(*) FROM agent_value_history
      WHERE user_id=owner_id AND kind='rating_context'
        AND item_key->>'year'='2098') <> 2
     OR NOT EXISTS (SELECT FROM agent_value_history
        WHERE user_id=owner_id AND kind='rating_context'
          AND item_key @> '{"year":2098,"question_id":"dreams","area_id":""}'
          AND previous_value='"Dreams from import"')
     OR NOT EXISTS (SELECT FROM agent_value_history
        WHERE user_id=owner_id AND kind='rating_context'
          AND item_key @> '{"year":2098,"question_id":"word_of_year","area_id":""}'
          AND previous_value='"Word from import"') THEN
    RAISE EXCEPTION 'Restored non-rating context history is incomplete';
  END IF;
  SELECT count(*) INTO before_count FROM users;
  DELETE FROM users WHERE id=owner_id;
  IF EXISTS (SELECT FROM assessments WHERE user_id=owner_id)
     OR EXISTS (SELECT FROM agent_answer_history WHERE user_id=owner_id)
     OR EXISTS (SELECT FROM agent_value_history WHERE user_id=owner_id)
     OR EXISTS (SELECT FROM agent_tokens WHERE user_id=owner_id)
     OR EXISTS (SELECT FROM rating_context WHERE user_id=owner_id)
     OR (SELECT count(*) FROM users) <> before_count-1 THEN
    RAISE EXCEPTION 'Account cascade did not stay within the selected owner';
  END IF;
  RAISE NOTICE 'Restored synthetic owner cascade passed';
END;
$$;
ROLLBACK;
