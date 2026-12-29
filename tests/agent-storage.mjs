import { before, test } from "node:test";
import { createHash, randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import assert from "node:assert/strict";
import { Client } from "pg";
import { issue, client, signup, session, post } from "./mcp-client.mjs";

const password = randomUUID();
let u;
before(async () => {
  u = await signup("model4@example.test", password);
});

test("storage protects immutable submissions and audits owner writes without excerpts", async (t) => {
  const db = new Client({ connectionString: process.env.DATABASE_URL });
  await db.connect();
  t.after(() => db.end());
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

test("coach calls keep quota across failures and recheck evidence, revisions and tokens after inference", async (t) => {
  const db = new Client({ connectionString: process.env.DATABASE_URL });
  await db.connect();
  t.after(() => db.end());
  const { id } = (
    await db.query("select id from users where email=$1", [u.email])
  ).rows[0];
  const bucket = createHash("sha256")
    .update("coach:" + id)
    .digest("hex");
  const hits = async () =>
    (await db.query("select hits from auth_limits where bucket=$1", [bucket]))
      .rows[0]?.hits ?? 0;
  const endpoint = new URL(process.env.COACH_BASE_URL);
  assert.equal(endpoint.hostname, "127.0.0.1");
  const server = createServer();
  server.listen(Number(endpoint.port), endpoint.hostname);
  await once(server, "listening");
  t.after(() => server.close());

  // Hold the model reply until the competing owner request has committed.
  const answer = {
    answer: 6,
    reasoning: "Recorded walks",
    sources: ["performance"],
  };
  async function during(
    start,
    change = () => {},
    content = JSON.stringify(answer),
  ) {
    const received = once(server, "request");
    const pending = start();
    const [req, res] = await Promise.race([
      received,
      pending.then(() => assert.fail("Expected a model request")),
    ]);
    req.resume();
    try {
      await change();
    } finally {
      res.end(JSON.stringify({ choices: [{ message: { content } }] }));
    }
    return pending;
  }
  async function owner(action, body, status = 200) {
    const r = await session(u, action, body);
    assert.equal(r.status, status, action);
    return r.json();
  }
  const { revision } = await owner("plan");
  await owner("plan", { revision, kind: "consent", value: true });
  const target = {
    year: 2026,
    agent_name: "Guide",
    question_id: "reliability",
  };
  const source = "performance";
  const enable = (enabled) => owner("review-sources", { source, enabled });
  await enable(true);
  await owner("review-evidence", {
    year: target.year,
    source,
    excerpt: "Six walks",
  });
  const assess = (status) => owner("run-assessment", target, status);
  await during(() => assess(502), undefined, "invalid");
  assert.equal(await hits(), 1);
  await during(
    () => assess(409),
    () => enable(false),
  );
  assert.equal(await hits(), 2);
  await enable(true);
  const first = await during(() => assess(200));
  assert.equal(first.answer, 6);
  await assess(409);
  assert.equal(await hits(), 3);

  const grant = await issue(u, [
    "alignment:check",
    "plan:read",
    "reviews:read",
    "coaching:read",
  ]);
  const agent = client(grant);
  const check = (revision, reason) =>
    agent.denied(
      "check_alignment",
      { today: "2026-12-29", revision, proposal: "Walk tomorrow" },
      reason,
    );
  await during(
    () => check(revision + 1, /changed/),
    () =>
      owner("plan", {
        revision: revision + 1,
        kind: "purpose",
        value: "Walk daily",
      }),
  );
  assert.equal(await hits(), 4);
  await during(
    () => check(revision + 2, /expired token/),
    () => owner("revoke-agent-token", { id: grant.id }),
  );
  assert.equal(await hits(), 5);
  assert.equal((await owner("plan")).plan.proposals.length, 0);

  const runner = client(await issue(u, ["assessment:run", "assessment:read"]));
  const next = { ...target, revises: first.id };
  const revise = () => runner.denied("run_assessment", next, /stale/);
  await during(revise, () => during(() => owner("run-assessment", next)));
  await revise();
  assert.equal(await hits(), 7);
  const { assessments } = await owner("review-data");
  assert.deepEqual(
    assessments
      .filter((a) => a.agent_name === target.agent_name)
      .map((a) => a.revision),
    [2, 1],
  );

  const today = "2026-12-29";
  const proposal = {
    today,
    proposal: "Walk tomorrow",
    append: true,
    useModel: true,
  };
  const reply = JSON.stringify({
    drift: [],
    alignment: [],
    recommendations: [],
  });
  const reviseAgain = {
    ...target,
    revises: assessments.find((a) => a.agent_name === target.agent_name).id,
  };
  for (const [action, body, content] of [
    ["run-assessment", reviseAgain, JSON.stringify(answer)],
    ["coach", proposal, reply],
    ["coach", { today }, reply],
  ]) {
    const { revision } = await owner("plan");
    const input = { ...body, ...(action === "coach" && { revision }) };
    const login = await session(null, "login", { email: u.email, password });
    assert.equal(login.status, 200);
    const browser = { cookie: login.headers.get("set-cookie").split(";")[0] };
    const denied = await during(
      () => session(browser, action, input),
      async () =>
        assert.equal((await session(browser, "logout", {})).status, 200),
      content,
    );
    assert.equal(denied.status, 401);
    assert.deepEqual(await denied.json(), { error: "Sign in to continue" });
    assert.equal((await owner("plan")).revision, revision);

    const consent = (revision, value) =>
      owner("plan", { kind: "consent", revision, value });
    const off = await during(
      () => owner(action, input, 403),
      () => consent(revision, false),
      content,
    );
    assert.deepEqual(off, {
      error: "Model coaching is off. Enable it in Coach first.",
    });
    await consent(revision + 1, true);
    assert.deepEqual((await owner("review-data")).assessments, assessments);
    assert.deepEqual((await owner("plan")).plan.proposals, []);
  }
});

test("agent imports preserve complete journal rows and roll back on a late history failure", async (t) => {
  const db = new Client({ connectionString: process.env.DATABASE_URL });
  await db.connect();
  t.after(() => db.end());
  assert.match(
    (await db.query("show data_directory")).rows[0].data_directory,
    /\/lifecompass-pg14\/data$/,
  );
  const grant = await issue(u, [
    "journal:import",
    "reviews:read",
    "reviews:write",
  ]);
  const agent = client(grant);
  const read = async () => (await session(u, "export")).json();
  const history = async () =>
    (await read()).value_history.filter((h) => h.token_id === grant.id);
  const restore = (dump) =>
    agent.ok("import_journal", { archive: JSON.stringify(dump) });
  const dump = (legacy) => ({
    profiles: [{ full_name: legacy, legacy }],
    reflections: [
      { id: "past", year: 2020, mode: "quick", progress: 99, legacy },
    ],
    responses: [
      {
        reflection_id: "past",
        question_id: "accomplishments",
        value: ["Walked"],
        legacy,
      },
    ],
    achievements: [{ type: "walk", legacy }],
  });
  const prior = dump("BeforeImport");
  assert.equal((await session(u, "import", prior)).status, 200);
  const snapshot = async () => {
    const result = {};
    for (const table of Object.keys(prior)) {
      const { rows } = await db.query(
        `select to_jsonb(t) as item from ${table} t join users u on u.id=t.user_id where u.email=$1`,
        [u.email],
      );
      assert.equal(rows.length, 1);
      result[table] = rows[0].item;
    }
    return result;
  };
  const before = await snapshot();
  const replacement = dump("AfterImport");
  await db.query(
    "alter table agent_value_history add constraint fail_import_history check (kind <> 'achievements') not valid",
  );
  try {
    const result = await post(
      grant.token,
      JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: {
          name: "import_journal",
          arguments: { archive: JSON.stringify(replacement) },
        },
      }),
    );
    assert.equal(result.status, 503);
    assert.deepEqual(await snapshot(), before);
    assert.deepEqual(await history(), []);
  } finally {
    await db.query(
      "alter table agent_value_history drop constraint fail_import_history",
    );
  }
  await restore(replacement);
  await restore(replacement);
  const rows = await history();
  assert.equal(rows.length, 4);
  assert.deepEqual(
    Object.fromEntries(rows.map((h) => [h.kind, h.previous_value])),
    before,
  );
  for (const h of rows) assert.ok(Date.parse(h.replaced_at));
  const merged = await snapshot();
  for (const item of Object.values(merged))
    assert.equal(item.extra.legacy, "AfterImport");

  await restore({
    responses: [{ ...replacement.responses[0], value: ["Ran"] }],
  });
  const derived = (await history()).slice(4);
  assert.deepEqual(
    derived.map((h) => h.previous_value),
    [merged.responses, merged.reflections],
  );
  assert.notEqual((await snapshot()).reflections.progress, 99);
  assert.match(
    await (await session(u, "export?format=md")).text(),
    /BeforeImport/,
  );
  assert.doesNotMatch(
    JSON.stringify(await agent.ok("export_journal")),
    /BeforeImport|value_history/,
  );
  const recorded = await history();
  assert.equal((await session(u, "import", prior)).status, 200);
  assert.deepEqual(await history(), recorded);
  assert.deepEqual(await snapshot(), before);
});
