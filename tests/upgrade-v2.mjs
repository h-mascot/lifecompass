import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname } from "node:path";
import test from "node:test";
import { Client } from "pg";

// These are the v1 files at 8703902. This also works in a source archive
// without git. If the journal implementation changes, freeze a v1 copy here.
const legacy = {
  "tests/v1/database.ts.txt":
    "f01a2da55559a0d235fcf803f32667776b7c645d58fc74ca7be08e9cce01522e",
  "db/migrations/001_journal.sql":
    "7bfb7ef8d4b8a4a87eacfe5a092300b710c1e2be744e571f79726ef4260b70da",
  "db/migrations/002_response_search.sql":
    "29887116febbb56a168540fc95b1d962b1a0cc23a5f44a3648e8fbb25e934235",
  "db/migrations/003_auth.sql":
    "f8bef770169199263538da85ae9497d119ad1480315a308e809c1900d02d3504",
};
const { journal } = createRequire(import.meta.url)(
  dirname(process.env.INSIGHTS_MODULE) + "/v1-database",
);

test("v1 journals survive both migration passes and still read, search, write and upgrade", async (t) => {
  for (const [name, expected] of Object.entries(legacy)) {
    assert.equal(
      createHash("sha256").update(readFileSync(name)).digest("hex"),
      expected,
      name,
    );
  }
  const db = new Client({ connectionString: process.env.DATABASE_URL });
  await db.connect();
  t.after(() => db.end());
  // The check cluster is disposable. Keep the populated copy isolated from
  // both the production-build tests and the public schema's migrated tables.
  await db.query("create schema v1_copy; set search_path=v1_copy");
  const migrations = readdirSync("db/migrations")
    .filter((f) => f.endsWith(".sql"))
    .sort()
    .map((f) => "db/migrations/" + f);
  const apply = async (files) => {
    for (const file of files) await db.query(readFileSync(file, "utf8"));
  };
  await apply(migrations.filter((file) => Object.hasOwn(legacy, file)));
  assert.equal(
    (await db.query("select to_regclass('compass_plans') as name")).rows[0]
      .name,
    null,
  );
  const journals = [];
  for (const name of ["north", "south"]) {
    const { id } = (
      await db.query(
        "insert into users(email,password_hash) values($1,'synthetic') returning id",
        [name + "@example.test"],
      )
    ).rows[0];
    const api = journal(db, id);
    journals.push(api);
    await api.restore({
      profiles: [{ full_name: name }],
      achievements: [],
      reflections: [
        { id: "shared", year: 2025, period: "year_end", mode: "quick" },
      ],
      responses: [
        {
          reflection_id: "shared",
          question_id: "calendar",
          value: { April: "O'Brien\n晴れ" },
          legacy_flag: true,
        },
      ],
    });
    await api.write("save", {
      id: "shared",
      completed: true,
      answers: {
        commitment: name + " compass",
        dreams: ["Camp", "Sail"],
        word_of_year: "Calm",
        rating: 0,
        legacy_null: null,
        legacy_boolean: false,
        legacy_blank: "",
      },
    });
    await api.write("upgrade", {
      id: "shared",
      mode: "ok",
      answers: { commitment: name + " edited" },
    });
  }
  const snapshot = async () =>
    (
      await db.query(
        "select to_jsonb(r)::text as record from responses r order by user_id,reflection_id,question_id",
      )
    ).rows;
  const before = await snapshot();
  assert.equal(before.length, 32);
  const exports = await Promise.all(journals.map((j) => j.read()));
  // Existing MCP installations ran 010 before the v2 plan and review tables.
  await apply(["db/migrations/010_agent_access.sql"]);
  assert.equal(
    (await db.query("select to_regclass('compass_plans') as name")).rows[0]
      .name,
    null,
  );
  assert.equal(
    (await db.query("select count(*)::int as n from agent_tokens")).rows[0].n,
    0,
  );
  for (let pass = 1; pass <= 2; pass++) {
    await apply(migrations);
    assert.equal(
      (await db.query("select count(*)::int as n from compass_plans")).rows[0]
        .n,
      0,
    );
    await db.query(
      "select 1 from agent_value_history, agent_answer_history limit 0",
    );
    assert.deepEqual(await snapshot(), before);
    assert.deepEqual(await Promise.all(journals.map((j) => j.read())), exports);
  }
  const [first, second] = journals;
  assert.equal(
    (await first.search(new URLSearchParams({ q: "north" }))).length,
    2,
  );
  assert.equal(
    (await second.search(new URLSearchParams({ q: "north" }))).length,
    0,
  );
  const { id } = await first.write("reflections", {
    year: 2026,
    period: "q1",
    mode: "quick",
  });
  await first.write("save", { id, answers: { dreams: ["Seaglass"] } });
  await first.write("upgrade", { id, mode: "ok" });
  assert.equal(
    (await first.search(new URLSearchParams({ q: "seaglass" }))).length,
    2,
  );
  assert.deepEqual(await second.read(), exports[1]);
  t.diagnostic(
    "32 original answer rows across two accounts and four versions preserved exactly",
  );
});
