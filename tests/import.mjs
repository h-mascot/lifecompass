import { createRequire } from "node:module";
import { dirname } from "node:path";
import test from "node:test";
import assert from "node:assert/strict";
const load = createRequire(import.meta.url);
const dir = dirname(process.env.INSIGHTS_MODULE);
const { normalize } = load(dir + "/import");
const { parseSql } = load(dir + "/import/sql");
test("150 KB COPY scan under 50ms", () => {
  const input = "COPY ".repeat(30000);
  const start = performance.now();
  const dump = parseSql(input);
  const elapsed = performance.now() - start;
  console.log("COPY scan ms", elapsed);
  assert.ok(elapsed < 50);
  assert.equal(dump.responses.length, 0);
});
test("archive depth, rows and owner aliases", () => {
  assert.throws(
    () => normalize("[".repeat(17) + "{}".concat("]".repeat(17))),
    /deep/,
  );
  assert.throws(
    () =>
      normalize(
        JSON.stringify({ achievements: Array(25001).fill({ type: "x" }) }),
      ),
    /rows/,
  );
  for (const profile of [
    { userId: "b", user_id: "a" },
    { user_id: "b", id: "a" },
  ])
    assert.throws(() => normalize(JSON.stringify({ profile })), /one account/);
});
test("unrelated COPY after a statement stays opaque", () => {
  const dump = parseSql(
    "SET client_encoding='UTF8'; COPY unrelated FROM stdin;\nINSERT INTO achievements (type) VALUES ('ignored');\n\\.\n  COPY achievements (type) FROM stdin;\nkept\n\\.\n",
  );
  assert.deepEqual(dump.achievements, [{ type: "kept" }]);
});
test("current reflections override historical journeys", () => {
  const entry = { id: "draft", year: 2026, mode: "ok" };
  const data = normalize(
    JSON.stringify({
      reflections: [entry],
      journeys: { 2026: { ...entry, mode: "quick" } },
    }),
  );
  assert.equal(data.reflections[0].mode, "ok");
});
