-- Only in scripts/check's disposable database. Preassign IDs for selected
-- signups so the server can start with an exact allowlist. All other accounts
-- keep their random UUID, including the isolation and denied-access fixtures.
CREATE FUNCTION fixture_model_user() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.email ~ '^model[1-9]@example.test$' THEN
    NEW.id := ('00000000-0000-4000-8000-00000000000' || substr(NEW.email,6,1))::uuid;
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER fixture_model_user BEFORE INSERT ON users
  FOR EACH ROW EXECUTE FUNCTION fixture_model_user();
SELECT string_agg('00000000-0000-4000-8000-00000000000' || i, ',') FROM generate_series(1,9) AS i;
