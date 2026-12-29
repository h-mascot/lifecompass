import { additional } from "./capabilities.mjs";
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { readFile } from "node:fs/promises";
import { spawnSync } from "node:child_process";
import { Client } from "pg";
import {
  client,
  endpoint,
  issue,
  output,
  post,
  scopes,
  session,
  signup,
} from "./mcp-client.mjs";

const db = new Client({ connectionString: process.env.DATABASE_URL });
let a, b;
before(async () => {
  await db.connect();
  a = await signup();
  b = await signup();
});
after(() => db.end());

const review = { year: 2026, period: "year_end", mode: "deep" };
const note = {
  kind: "commitment",
  title: "Walk",
  body: "CoachingSentinel",
  source: "SourceSentinel",
  occurred_on: "2026-12-01",
  due_on: "2027-01-15",
  external_id: "ExternalSentinel",
};
const answers = {
  year_title: "Open skies",
  gratitude: "JournalSentinel",
  three_words: ["one", "two", "three"],
  word_of_year: "Calm",
  life_areas_past: { work_career: 7, fun_recreation: 9 },
  calendar: { January: "Started" },
};
const names = [
  "list_questions",
  "list_reviews",
  "get_review",
  "create_review",
  "save_answers",
  "search_answers",
  "export_journal",
  "append_coaching_record",
  "list_coaching_records",
];
const read = async (user, path = "export") =>
  (await session(user, path)).json();

async function exercise(mcp) {
  const { tools } = await mcp.listTools();
  assert.deepEqual(
    tools.map((t) => t.name).sort(),
    [...names, ...additional].sort(),
  );
  const guide = await readFile(
    new URL("../docs/agent-access.md", import.meta.url),
    "utf8",
  );
  const documented = JSON.parse(guide.match(/```json\n([\s\S]+?)\n```/)[1]);
  assert.deepEqual(
    Object.keys(documented).sort(),
    [...names, ...additional].sort(),
  );
  for (const tool of tools) {
    assert.equal(tool.inputSchema.type, "object");
    assert.equal(tool.inputSchema.additionalProperties, false);
    assert.deepEqual(tool.inputSchema, documented[tool.name], tool.name);
  }
  const call = async (name, args = {}) =>
    output(await mcp.callTool({ name, arguments: args }));
  const { questions } = await call("list_questions", { mode: "deep" });
  assert.ok(
    questions.some((q) => q.id === "calendar" && q.type === "calendar"),
  );
  const { review_id } = await call("create_review", review);
  await call("save_answers", { review_id, answers });
  assert.ok(
    (await call("list_reviews")).reviews.some(
      (r) => r.id === review_id && r.progress > 0,
    ),
  );
  const original = (await call("get_review", { review_id })).review;
  assert.deepEqual(original.answers, answers);
  const found = await call("search_answers", {
    q: answers.gratitude,
    ...review,
  });
  assert.ok(found.matches.some((m) => m.reflection_id === review_id));
  const { record } = await call("append_coaching_record", note);
  assert.equal(record.occurred_on, note.occurred_on);
  assert.equal(record.due_on, note.due_on);
  assert.ok(
    (await call("list_coaching_records")).records.some(
      (r) => r.id === record.id,
    ),
  );
  const archive = await call("export_journal");
  assert.ok(archive.coaching_records.some((r) => r.id === record.id));
  assert.ok(
    archive.responses.some(
      (r) => r.reflection_id === review_id && r.value === answers.gratitude,
    ),
  );
  assert.deepEqual((await call("get_review", { review_id })).review, original);
  return { review_id, record };
}

test("MCP initialize, tools/list and nine tools persist in the owner UI and audit", async () => {
  const grant = await issue(a);
  const mcp = client(grant);
  await mcp.initialize();
  const { review_id, record } = await exercise(mcp);
  const archive = await read(a);
  assert.deepEqual(archive.coaching_records, [record]);
  assert.equal(record.author, "Coach");
  assert.ok(
    archive.responses.some(
      (r) => r.reflection_id === review_id && r.value === answers.gratitude,
    ),
  );
  const markdown = await (await session(a, "export?format=md")).text();
  assert.ok(markdown.includes(note.body) && markdown.includes(record.id));
  const { activity } = await read(a, "agent-tokens");
  assert.equal(activity.length, 14);
  for (const tool of [
    "issue",
    "initialize",
    "notifications/initialized",
    "tools/list",
    ...names,
  ]) {
    const row = activity.find((r) => r.tool === tool);
    assert.ok(
      row &&
        row.token_id === grant.id &&
        row.agent === "Coach" &&
        row.happened_at &&
        row.outcome === "ok",
      tool,
    );
    if (["create_review", "get_review", "save_answers"].includes(tool))
      assert.ok(row.target_ids.includes(review_id));
    if (tool === "append_coaching_record")
      assert.deepEqual(row.target_ids, [record.id]);
  }
  assert.ok(!JSON.stringify(activity).includes("Sentinel"));
});

if (process.env.MCP_SDK_DIR) {
  test("official SDK StreamableHTTPClientTransport initializes and calls all nine tools", async (t) => {
    const load = createRequire(process.env.MCP_SDK_DIR + "/package.json");
    const { Client } = load("@modelcontextprotocol/sdk/client/index.js");
    const { StreamableHTTPClientTransport } = load(
      "@modelcontextprotocol/sdk/client/streamableHttp.js",
    );
    const { token } = await issue(a, scopes, "SDK");
    const sdk = new Client({ name: "interop", version: "1" });
    t.after(() => sdk.close());
    await sdk.connect(
      new StreamableHTTPClientTransport(endpoint, {
        requestInit: { headers: { authorization: "Bearer " + token } },
      }),
    );
    assert.equal(sdk.getServerVersion().name, "life-compass");
    await exercise(sdk);
  });
}

test("bearer owner wins over cookies and all review and coaching paths isolate two users", async () => {
  const owner = client(await issue(b));
  const { review_id } = await owner.ok("create_review", review);
  await owner.ok("save_answers", {
    review_id,
    answers: { gratitude: "PrivateQuartz" },
  });
  const { record } = await owner.ok("append_coaching_record", {
    ...note,
    body: "PrivateQuartz",
  });
  const before = await read(b);
  const other = client(await issue(a), { cookie: b.cookie });
  for (const tool of [
    "list_reviews",
    "list_coaching_records",
    "export_journal",
  ]) {
    const data = JSON.stringify(await other.ok(tool));
    for (const hidden of ["PrivateQuartz", record.id, review_id])
      assert.ok(!data.includes(hidden));
  }
  assert.deepEqual(
    (await other.ok("search_answers", { q: "PrivateQuartz" })).matches,
    [],
  );
  await other.denied("get_review", { review_id }, /unavailable/);
  await other.denied(
    "save_answers",
    { review_id, answers, overwrite: true },
    /unavailable/,
  );
  await other.denied(
    "create_review",
    { ...review, user_id: randomUUID() },
    /Invalid/,
  );
  await other.denied(
    "append_coaching_record",
    { ...note, external_id: "linked", relates_to: [record.id] },
    /related/,
  );
  assert.deepEqual(await read(b), before);
  assert.ok(
    !(await (await session(a, "export?format=md")).text()).includes(
      "PrivateQuartz",
    ),
  );
});

test("each tool enforces its scope and exports and retries respect coaching:read", async () => {
  const readOnly = client(await issue(a, ["reviews:read"]));
  const writer = client(await issue(a, ["reviews:write"]));
  const append = client(await issue(a, ["coaching:append"]));
  const coach = client(await issue(a, ["coaching:read"]));
  const { review_id } = await writer.ok("create_review", review);
  await writer.ok("save_answers", { review_id, answers });
  for (const name of [
    "list_questions",
    "list_reviews",
    "get_review",
    "search_answers",
    "export_journal",
  ])
    await writer.denied(name, {}, /reviews:read/);
  await readOnly.denied("create_review", review, /reviews:write/);
  await readOnly.denied(
    "save_answers",
    { review_id, answers },
    /reviews:write/,
  );
  await coach.denied("append_coaching_record", note, /coaching:append/);
  await append.denied("list_coaching_records", {}, /coaching:read/);
  await coach.denied("export_journal", {}, /reviews:read/);
  assert.ok(!("coaching_records" in (await readOnly.ok("export_journal"))));
  const { record } = await append.ok("append_coaching_record", note);
  assert.deepEqual(Object.keys(record).sort(), ["author", "created_at", "id"]);
  const { records } = await coach.ok("list_coaching_records");
  assert.ok(records.some((r) => r.id === record.id && r.body === note.body));
});

test("question types, mode and atomic overwrite checks include concurrent saves", async () => {
  const mcp = client(await issue(a));
  const { review_id } = await mcp.ok("create_review", review);
  const save = (answers, extra) => ({ review_id, answers, ...extra });
  for (const bad of [
    {},
    { unknown: "x" },
    { year_title: 5 },
    { gratitude: [] },
    { word_of_year: "two words" },
    { three_words: "one" },
    { three_words: [1] },
    { three_words: Array(51).fill("a") },
    { calendar: { January: false } },
    { calendar: { Jan: "x" } },
    { life_areas_past: {} },
    { life_areas_past: { work_career: 11 } },
    { life_areas_past: { work_career: 1.5 } },
    { life_areas_past: { other: 1 } },
  ])
    await mcp.denied("save_answers", save(bad), /Invalid/);
  const quick = await mcp.ok("create_review", { ...review, mode: "quick" });
  await mcp.denied(
    "save_answers",
    { ...quick, answers: { calendar: { April: "x" } } },
    /mode/,
  );
  const race = await Promise.all(
    ["A", "B"].map((gratitude) =>
      mcp.call("save_answers", save({ gratitude })),
    ),
  );
  assert.equal(race.filter((r) => r.isError).length, 1);
  await mcp.denied("save_answers", save(answers), /overwrite/);
  await mcp.denied(
    "save_answers",
    save(answers, { overwrite: "true" }),
    /Invalid/,
  );
  const stored = (await mcp.ok("get_review", { review_id })).review.answers;
  assert.deepEqual(Object.keys(stored), ["gratitude"]);
  await session(a, "save", {
    id: review_id,
    answers: { gratitude: "From UI" },
  });
  await mcp.denied(
    "save_answers",
    save({ gratitude: "Replace UI" }),
    /overwrite/,
  );
  assert.equal(
    (await mcp.ok("get_review", { review_id })).review.answers.gratitude,
    "From UI",
  );
  await mcp.ok("save_answers", save(answers, { overwrite: true }));
  await mcp.ok(
    "save_answers",
    save({
      ...answers,
      life_areas_past: { fun_recreation: 9, work_career: 7 },
    }),
  );
  assert.deepEqual(
    (await mcp.ok("get_review", { review_id })).review.answers,
    answers,
  );
});

test("coaching is append-only, retry-safe across tokens, scoped by agent and independent of answers", async () => {
  const one = client(await issue(b, scopes, "North"));
  const two = client(await issue(b, scopes, "North"));
  const before = await read(b, "journal");
  const append = (mcp, value) => mcp.ok("append_coaching_record", value);
  const [first, raced] = await Promise.all([
    append(one, note),
    append(two, note),
  ]);
  assert.deepEqual(raced, first);
  assert.deepEqual(await append(two, { ...note, body: "Changed" }), first);
  const another = await append(client(await issue(b, scopes, "South")), note);
  assert.notEqual(another.record.id, first.record.id);
  const linked = await append(one, {
    ...note,
    kind: "follow_up",
    relates_to: [first.record.id],
    external_id: "follow",
  });
  assert.deepEqual(linked.record.relates_to, [first.record.id]);
  for (const fields of [
    { author: "wrong" },
    { occurred_on: "2026-02-30" },
    { created_at: "yesterday" },
    { kind: "other" },
  ])
    await one.denied(
      "append_coaching_record",
      { ...note, ...fields },
      /Invalid/,
    );
  for (const verb of [
    "update coaching_records set title='x'",
    "delete from coaching_records",
  ])
    await assert.rejects(
      db.query(verb + " where id=$1", [first.record.id]),
      /append-only/,
    );
  assert.deepEqual(await read(b, "journal"), before);
});

const ping = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" });

async function activityCount(tokenId) {
  const { rows } = await db.query(
    "select count(*)::int as total from agent_activity where token_id=$1",
    [tokenId],
  );
  return rows[0].total;
}

test("session settings require owner and Origin, bearer-only MCP rejects revoked and expired grants", async () => {
  const form = { agent: "Settings", days: 7, scopes };
  const evil = "https://elsewhere.example.test";
  assert.equal((await session(null, "agent-tokens", form)).status, 401);
  assert.equal((await session(a, "agent-tokens", form, evil)).status, 403);
  for (const invalid of [
    { days: -1 },
    { scopes: [] },
    { scopes: ["admin"] },
    { user_id: randomUUID() },
  ])
    assert.equal(
      (await session(a, "agent-tokens", { ...form, ...invalid })).status,
      400,
    );
  const grant = await issue(a);
  const { id, token } = grant;
  const digest = createHash("sha256").update(token).digest("hex");
  const stored = (
    await db.query("select * from agent_tokens where id=$1", [id])
  ).rows[0];
  assert.ok(
    stored.token_hash === digest && !JSON.stringify(stored).includes(token),
  );
  const panel = await read(a, "agent-tokens");
  assert.ok(panel.tokens.some((t) => t.id === id));
  for (const secret of [token, digest, "token_hash"])
    assert.ok(!JSON.stringify(panel).includes(secret));
  assert.ok(!JSON.stringify(await read(b, "agent-tokens")).includes(id));
  assert.equal((await post(null, ping, { cookie: a.cookie })).status, 401);
  assert.equal(
    (await post("lc_" + "0".repeat(64), ping, { cookie: a.cookie })).status,
    401,
  );
  assert.equal((await post(token, ping, { origin: evil })).status, 403);
  assert.equal((await session(b, "revoke-agent-token", { id })).status, 404);
  assert.equal(
    (await session(a, "revoke-agent-token", { id }, evil)).status,
    403,
  );
  assert.equal((await post(token, ping)).status, 200);
  assert.equal((await session(a, "revoke-agent-token", { id })).status, 200);
  const afterRevocation = await activityCount(id);
  assert.equal((await post(token, ping, { cookie: a.cookie })).status, 401);
  assert.equal(await activityCount(id), afterRevocation);
  const expired = await issue(a);
  await db.query(
    "update agent_tokens set expires_at=now()-interval '1 hour' where id=$1",
    [expired.id],
  );
  const afterExpiry = await activityCount(expired.id);
  assert.equal((await post(expired.token, ping)).status, 401);
  assert.equal(await activityCount(expired.id), afterExpiry);
});

test("bad calls, denied writes and streaming limits are audited without user input", async () => {
  const grant = await issue(a, ["reviews:read"]);
  const mcp = client(grant);
  const secret = "OpaqueSentinel";
  await mcp.denied("create_review", review, /reviews:write/);
  await mcp.denied("get_review", { review_id: secret }, /unavailable/);
  await mcp.ok("search_answers", { q: secret });
  assert.equal(
    (await mcp.send("tools/call", { name: secret })).error.code,
    -32602,
  );
  assert.equal((await mcp.send(secret)).error.code, -32601);
  assert.equal(
    (await (await post(grant.token, "{")).json()).error.code,
    -32700,
  );
  assert.equal(
    (await (await post(grant.token, "[]")).json()).error.code,
    -32600,
  );
  assert.equal(
    (await post(grant.token, ping, { "content-type": "text/plain" })).status,
    415,
  );
  assert.equal(
    (await post(grant.token, ping, { "mcp-protocol-version": "unknown" }))
      .status,
    400,
  );
  const oversized = (async function* () {
    yield "x".repeat(16384);
    yield "y";
  })();
  assert.equal((await post(grant.token, oversized)).status, 413);
  const { rows } = await db.query(
    "select * from agent_activity where token_id=$1",
    [grant.id],
  );
  assert.equal(rows.length, 11);
  for (const forbidden of [secret, grant.token, "token_hash"])
    assert.ok(!JSON.stringify(rows).includes(forbidden));
  assert.ok(
    rows.some((r) => r.tool === "create_review" && r.outcome === "403"),
  );
  assert.ok(rows.some((r) => r.outcome === "413"));
});

test("rate limit is per token", async () => {
  const { id, token } = await issue(b);
  for (let i = 0; i < 60; i++) {
    const r = await post(token, ping);
    assert.equal(r.status, 200);
    await r.text();
  }
  const atLimit = await activityCount(id);
  const denied = await post(token, ping);
  assert.equal(denied.status, 429);
  assert.ok(denied.headers.has("retry-after"));
  assert.equal(await activityCount(id), atLimit);
  assert.equal((await post((await issue(b)).token, ping)).status, 200);
});

test("operator CLI issues for the login email only and refuses terminal output", async () => {
  const args = [
    "scripts/agent-token.mjs",
    "--email",
    b.email,
    "--agent",
    "Operator",
    "--scopes",
    "reviews:read",
    "--days",
    "2",
  ];
  const tty = spawnSync("python3", [
    "-c",
    `
import os, pty, subprocess, sys
master, slave = pty.openpty()
result = subprocess.run(sys.argv[1:], stdout=slave, stderr=subprocess.PIPE)
os.close(slave)
sys.exit(0 if result.returncode != 0 else 1)
`,
    process.execPath,
    ...args,
  ]);
  assert.equal(tty.status, 0);
  const run = spawnSync(process.execPath, args, { encoding: "utf8" });
  assert.equal(run.status, 0);
  assert.ok(/^lc_[0-9a-f]{64}\n$/.test(run.stdout) && !run.stderr);
  const mcp = client({ token: run.stdout.trim() });
  assert.deepEqual(
    (await mcp.ok("list_reviews")).reviews,
    (await read(b)).reflections,
  );
  await mcp.denied("create_review", review, /reviews:write/);
  const bad = spawnSync(
    process.execPath,
    args.map((v) => (v === b.email ? randomUUID() + "@example.test" : v)),
  );
  assert.ok(bad.status !== 0 && !bad.stdout.length);
});

test("a failed success-audit insert rolls the review back", async () => {
  // Only the exclusive disposable cluster created by scripts/check may run this test.
  assert.equal(
    process.env.DATABASE_URL,
    "postgresql://compass@127.0.0.1:55498/postgres",
  );
  const grant = await issue(a);
  const before = await read(a, "journal");
  await db.query(`alter table agent_activity add constraint check_audit_failure
    check (tool <> 'create_review' or outcome <> 'ok') not valid`);
  try {
    const response = await post(
      grant.token,
      JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name: "create_review", arguments: review },
      }),
    );
    assert.equal(response.status, 503);
    assert.deepEqual(await read(a, "journal"), before);
    const { activity } = await read(a, "agent-tokens");
    assert.ok(
      activity.some(
        (r) =>
          r.token_id === grant.id &&
          r.tool === "create_review" &&
          r.outcome === "503",
      ),
    );
  } finally {
    await db.query(
      "alter table agent_activity drop constraint check_audit_failure",
    );
  }
});

test("agent answer history preserves replacements only in the owner's exports", async () => {
  const grant = await issue(a);
  const mcp = client(grant);
  const { review_id } = await mcp.ok("create_review", review);
  const previous = {
    gratitude: "OldSentinel",
    calendar: { May: "First hike" },
  };
  const save = (answers) =>
    mcp.ok("save_answers", { review_id, answers, overwrite: true });
  await save({ gratitude: "Initial" });
  assert.equal(
    (await session(a, "save", { id: review_id, answers: previous })).status,
    200,
  );
  const start = Date.now();
  const replacement = { gratitude: "", calendar: { June: "Second hike" } };
  await save(replacement);
  await save(replacement);
  const end = Date.now();
  const archive = await read(a);
  const history = archive.answer_history.filter(
    (r) => r.reflection_id === review_id,
  );
  assert.equal(history.length, 2);
  assert.deepEqual(
    Object.fromEntries(history.map((r) => [r.question_id, r.previous_value])),
    previous,
  );
  const md = await (await session(a, "export?format=md")).text();
  for (const row of history) {
    assert.equal(row.token_id, grant.id);
    const time = Date.parse(row.replaced_at);
    assert.ok(time >= start && time <= end);
    for (const field of [review_id, row.question_id, grant.id, row.replaced_at])
      assert.ok(md.includes(field));
  }
  assert.ok(md.includes("OldSentinel") && md.includes("First hike"));
  const exported = await mcp.ok("export_journal");
  assert.ok(!("answer_history" in exported));
  assert.ok(!JSON.stringify(exported).includes("OldSentinel"));
  assert.ok(!JSON.stringify(await read(b)).includes("OldSentinel"));
  assert.ok(
    !(await (await session(b, "export?format=md")).text()).includes(
      "OldSentinel",
    ),
  );
  for (const statement of [
    "update agent_answer_history set previous_value='null'",
    "delete from agent_answer_history",
  ])
    await assert.rejects(
      db.query(statement + " where token_id=$1", [grant.id]),
      /append-only/,
    );
  assert.deepEqual(
    (await mcp.ok("get_review", { review_id })).review.answers,
    replacement,
  );
});

test("a failed history insert rolls back the entire agent save", async () => {
  // Only inject a failure in the disposable PostgreSQL cluster.
  const { rows } = await db.query("show data_directory");
  assert.match(rows[0].data_directory, /\/lifecompass-pg14\/data$/);
  const grant = await issue(a);
  const mcp = client(grant);
  const { review_id } = await mcp.ok("create_review", review);
  await mcp.ok("save_answers", { review_id, answers });
  const before = await read(a);
  await db.query(`alter table agent_answer_history add constraint fail_history
    check (question_id <> 'gratitude') not valid`);
  try {
    const response = await post(
      grant.token,
      JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: {
          name: "save_answers",
          arguments: {
            review_id,
            answers: { year_title: "Changed", gratitude: "" },
            overwrite: true,
          },
        },
      }),
    );
    assert.equal(response.status, 503);
    assert.deepEqual(await read(a), before);
  } finally {
    await db.query(
      "alter table agent_answer_history drop constraint fail_history",
    );
  }
});
