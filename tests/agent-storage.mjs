import { test } from "node:test";
import assert from "node:assert/strict";
import { Client } from "pg";
import { issue, client, signup, session, post } from "./mcp-client.mjs";

test("storage protects immutable submissions and audits owner writes without excerpts", async (t) => {
  const db = new Client({ connectionString: process.env.DATABASE_URL });
  await db.connect();
  t.after(() => db.end());
  const u = await signup();
  await t.test(
    "failed history write rolls back the plan and history is immutable",
    () => testRollback(db, u),
  );
  const owner = (
    await db.query("select id from users where email=$1", [u.email])
  ).rows[0].id;
  const grant = await issue(u, ["assessment:submit"], "Observer");
  const a = client(grant);
  const { assessment } = await a.ok("submit_assessment", {
    year: 2026,
    agent_name: "Walker",
    question_id: "reliability",
    answer: null,
    citations: [],
    reasoning: "Unclear",
  });
  await assert.rejects(
    db.query(
      "update assessments set reasoning='change' where user_id=$1 and id=$2",
      [owner, assessment.id],
    ),
    /immutable/,
  );
  await assert.rejects(
    db.query("delete from assessments where user_id=$1 and id=$2", [
      owner,
      assessment.id,
    ]),
    /immutable/,
  );
  assert.equal(
    (
      await session(u, "rating-context", {
        year: 2026,
        question_id: "life_areas_past",
        area_id: "relationships",
        context: "PrivateSentinel",
      })
    ).status,
    200,
  );
  const audit = (
    await db.query("select * from owner_activity where user_id=$1", [owner])
  ).rows;
  assert.ok(audit.some((row) => row.action === "rating-context"));
  assert.doesNotMatch(JSON.stringify(audit), /PrivateSentinel/);
  const events = (
    await db.query(
      "select * from agent_activity where user_id=$1 and token_id=$2",
      [owner, grant.id],
    )
  ).rows;
  assert.ok(
    events
      .find((r) => r.tool === "submit_assessment")
      .target_ids.includes(assessment.id),
  );
});

async function testRollback(db, u) {
  assert.match(
    (await db.query("show data_directory")).rows[0].data_directory,
    /\/lifecompass-pg14\/data$/,
  );
  const grant = await issue(u, ["plan:write"]);
  const m = client(grant);
  await m.ok("set_purpose", { revision: 0, value: "one" });
  await m.ok("set_purpose", { revision: 1, value: "two" });
  for (const sql of [
    "update agent_value_history set previous_value='null'",
    "delete from agent_value_history",
  ])
    await assert.rejects(
      db.query(sql + " where token_id=$1", [grant.id]),
      /append-only/,
    );
  await db.query(
    "alter table agent_value_history add constraint fail_value_history check (false) not valid",
  );
  try {
    const r = await post(
      grant.token,
      JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: {
          name: "set_purpose",
          arguments: { revision: 2, value: "three" },
        },
      }),
    );
    assert.equal(r.status, 503);
    const { plan, revision } = await (await session(u, "plan")).json();
    assert.equal(plan.purpose, "two");
    assert.equal(revision, 2);
  } finally {
    await db.query(
      "alter table agent_value_history drop constraint fail_value_history",
    );
  }
}
