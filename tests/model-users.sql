-- Only in scripts/check's disposable database. Preassign IDs for selected
-- signups so the server can start with an exact allowlist. All other accounts
-- keep their random UUID, including the isolation and denied-access fixtures.
CREATE FUNCTION fixture_model_user() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.email ~ '^model([1-9]|10)@example.test$' THEN
    NEW.id := ('00000000-0000-4000-8000-' || lpad(regexp_replace(NEW.email, '[^0-9]', '', 'g'), 12, '0'))::uuid;
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER fixture_model_user BEFORE INSERT ON users
  FOR EACH ROW EXECUTE FUNCTION fixture_model_user();
SELECT string_agg('00000000-0000-4000-8000-' || lpad(i::text, 12, '0'), ',') FROM generate_series(1,10) AS i;
