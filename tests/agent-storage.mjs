import { test } from "node:test";
import assert from "node:assert/strict";
import { Client } from "pg";
import { issue, client, signup, session } from "./mcp-client.mjs";

test("storage protects immutable submissions and audits owner writes without excerpts", async (t) => {
  const db = new Client({ connectionString: process.env.DATABASE_URL });
  await db.connect();
  t.after(() => db.end());
  const u = await signup();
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
