import { fakeCoach } from "./fake-coach.mjs";
import { test, before } from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import { spawnSync } from "node:child_process";

import { signup, issue, client, session } from "./mcp-client.mjs";
import { permissions } from "../src/lib/agent/permissions.mjs";
import { endpoint } from "../src/lib/coach/model.mjs";
import { capabilities, additional } from "./capabilities.mjs";

const scopes = Object.keys(permissions).filter(
  (s) => s !== "assessment:submit",
);
const year = 2026,
  q = "life_areas_past",
  area_id = "health_fitness";
const key = { year, question_id: q, area_id };
const synthetic = "OwnerOnlyQuartz";
const used = new Set();
let owner, other, grant, agent, blind, foreign, review_id;
const ownerRequest = async (user, action, body, status = 200) => {
  const r = await session(user, action, body);
  assert.equal(r.status, status, action);
  return r.json();
};
const call = async (m, name, args) => {
  const value = await m.ok(name, args);
  used.add(name);
  return value;
};
const assessor = async (user, name = "Independent") =>
  client(await issue(user, ["assessment:submit"], name));
const ask = (name, args) => call(agent, name, args);
const submit = (args) => call(blind, "submit_assessment", args);
const cited = {
  source: "performance",
  reference: "Week 42",
  excerpt: "Twelve trail sessions recorded in October.",
};
before(async () => {
  assert.ok(
    ["127.0.0.1", "localhost"].includes(new URL(process.env.BASE_URL).hostname),
  );
  owner = await signup("model5@example.test");
  other = await signup();
  grant = await issue(owner, scopes, "Planner");
  agent = client(grant);
  blind = await assessor(owner);
  foreign = client(await issue(other, scopes, "Foreign"));
  ({ review_id } = await ask("create_review", {
    year,
    period: "year_end",
    mode: "quick",
  }));
});

test("agent plan, cadence, both review periods, drift, advice, alignment and history", async (t) => {
  const { revision } = await ask("get_plan");
  assert.equal(revision, 0);
  let rev = revision;
  const write = async (name, value) => {
    const result = await ask(name, { revision: rev, value });
    assert.equal(result.revision, ++rev);
    return result.id;
  };
  await write("set_purpose", "Keep my promises");
  await agent.denied("set_purpose", { value: "edit", revision: 0 }, /changed/);
  await agent.denied(
    "set_purpose",
    { value: "edit", revision: 1, kind: "consent" },
    /Invalid/,
  );
  const aimId = await write("save_aim", {
    title: "Run outside",
    area: "health",
    why: "Time outdoors",
    horizon: "2030-10-01",
  });
  const goal = {
    aimId,
    title: "Run trails",
    measure: "Weekly",
    targetPerWeek: 3,
  };
  const parentId = await write("save_goal", {
    ...goal,
    parentId: null,
    level: "year",
    period: "2026",
  });
  const gid = await write("save_goal", {
    ...goal,
    parentId,
    level: "quarter",
    period: "2026-Q4",
  });
  const today = "2026-12-29";
  await write("save_daily_review", {
    date: today,
    did: "Run trails",
    goalIds: [gid],
    note: "Before lunch",
    energy: 4,
  });
  for (const period of ["2026-Q4", "2026"]) {
    await write("save_period_review", {
      period,
      reflection: "Before lunch",
      next: "Keep Thursday free",
    });
    const rollup = await ask("get_period_review", { period });
    assert.equal(rollup.days.length, 1);
    assert.equal(rollup.goals[0].count, 1);
    assert.ok(rollup.reviews.some((r) => r.period === period));
  }
  const { record } = await ask("append_coaching_record", {
    title: "Orchard",
    body: "Plant heirloom apples",
    kind: "commitment",
    source: "Synthetic meeting",
    occurred_on: today,
  });
  const tools = ["check_alignment", "check_drift", "get_recommendations"];
  const args = (name) => ({
    today,
    revision: rev,
    ...(name === "check_alignment" && { proposal: "Plant heirloom apples" }),
  });
  for (const name of tools)
    await agent.denied(name, args(name), /Model coaching is off/);
  await ownerRequest(owner, "plan", {
    revision: rev++,
    kind: "consent",
    value: true,
  });
  for (const name of tools)
    await agent.denied(name, args(name), /Coach unavailable/);
  assert.deepEqual((await ask("get_plan")).plan.proposals, []);
  t.after(await fakeCoach());
  const check = await ask("check_alignment", {
    revision: rev,
    today,
    proposal: "Plant heirloom apples",
  });
  assert.ok(check.alignment.evidence.includes("coach:" + record.id));
  assert.equal(check.revision, ++rev);
  assert.ok(
    Array.isArray((await ask("check_drift", { today, revision: rev })).drift),
  );
  const { recommendations } = await ask("get_recommendations", {
    today,
    revision: rev,
  });
  assert.ok(recommendations[0].evidence.length);
  for (const status of ["accepted", "done", "dismissed"])
    await write("save_recommendation", {
      ...recommendations[0],
      status,
      date: today,
    });
  await write("save_recommendation", {
    text: "Orchard",
    date: today,
    status: "accepted",
    nextStep: "Plant two trees",
    evidence: ["coach:" + record.id],
  });
  await ownerRequest(owner, "plan", {
    revision: rev++,
    kind: "consent",
    value: false,
  });
  const state = await ask("get_plan");
  assert.equal(state.optIn, false);
  assert.equal(state.plan.decisions.length, 2);
  assert.equal((await foreign.ok("get_plan")).plan.aims.length, 0);
  await foreign.denied(
    "save_recommendation",
    { revision: 0, value: { ...state.plan.decisions.at(-1) } },
    /Evidence/,
  );
  assert.deepEqual(await ownerRequest(other, "coaching-records"), []);
  const writer = client(await issue(owner, ["daily:write"]));
  for (const name of additional.filter((n) => n !== "save_daily_review"))
    await writer.denied(name, {}, /Requires/);
});
test("rating context and CLI round trip preserve scores and append distinct long list items", async () => {
  const items = Array.from({ length: 21 }, (_, i) => "Milestone " + i);
  await ask("save_answers", {
    review_id,
    answers: {
      [q]: { [area_id]: 8 },
      accomplishments: items,
      gratitude: synthetic,
    },
  });
  await ask("save_rating_context", { ...key, context: synthetic });
  assert.equal(
    (await ask("get_rating_context", key)).contexts[0].context,
    synthetic,
  );
  const data = {
    [area_id]: "Edited",
    relationships: "Talked weekly",
    accomplishments_extra: [items[0], "New step", "New step"],
  };
  assert.deepEqual(await ask("import_rating_context", { year, data }), {
    inserted: 1,
    updated: 0,
    appended: 1,
    skipped: 3,
  });
  const cli = (opts = []) =>
    spawnSync(
      process.execPath,
      ["scripts/import-rating-context.mjs", "--year", "2026", ...opts],
      {
        input: JSON.stringify(data),
        encoding: "utf8",
        env: { ...process.env, LIFE_COMPASS_TOKEN: grant.token },
      },
    );
  const ignored = cli();
  assert.equal(ignored.status, 0);
  assert.equal(ignored.stderr, "");
  assert.deepEqual(JSON.parse(ignored.stdout), {
    inserted: 0,
    updated: 0,
    skipped: 5,
    appended: 0,
  });
  assert.equal(
    (await ask("get_rating_context", key)).contexts[0].context,
    synthetic,
  );
  const replaced = cli(["--overwrite"]);
  assert.equal(replaced.status, 0);
  assert.equal(replaced.stderr, "");
  assert.deepEqual(JSON.parse(replaced.stdout), {
    inserted: 0,
    updated: 1,
    skipped: 4,
    appended: 0,
  });
  assert.equal(
    (await ask("get_rating_context", key)).contexts[0].context,
    "Edited",
  );
  const {
    review: { answers },
  } = await ask("get_review", { review_id });
  assert.deepEqual(answers.accomplishments, [...items, "New step"]);
  assert.equal(answers[q][area_id], 8);
  assert.deepEqual((await foreign.ok("get_rating_context", key)).contexts, []);
  await foreign.denied(
    "import_rating_context",
    { year, review_id, data },
    /Choose/,
  );
  await ownerRequest(other, "rating-context", { ...key, context: "Other" });
  assert.equal(
    (await ask("get_rating_context", key)).contexts[0].context,
    "Edited",
  );
  assert.ok(
    !JSON.stringify(await ownerRequest(owner, "agent-tokens")).includes(
      synthetic,
    ),
  );
});

test("non-rating context imports use null areas, overwrite with history, and stay scoped", async () => {
  const writer = client(
    await issue(owner, ["context:read", "context:write"], "Context writer"),
  );
  const importYear = 2098;
  const initial = {
    dreams_context: "Dreams from import",
    word_of_year_context: "Word from import",
  };
  const replaced = {
    dreams_context: "Dreams overwritten",
    word_of_year_context: "Word overwritten",
  };
  assert.deepEqual(
    await writer.ok("import_rating_context", {
      year: importYear,
      data: initial,
    }),
    { inserted: 2, updated: 0, skipped: 0, appended: 0 },
  );
  const imported = [
    {
      year: importYear,
      question_id: "dreams",
      area_id: null,
      context: initial.dreams_context,
    },
    {
      year: importYear,
      question_id: "word_of_year",
      area_id: null,
      context: initial.word_of_year_context,
    },
  ];
  assert.deepEqual(
    (await writer.ok("get_rating_context", { year: importYear })).contexts,
    imported,
  );
  assert.deepEqual(
    await writer.ok("import_rating_context", {
      year: importYear,
      data: initial,
    }),
    { inserted: 0, updated: 0, skipped: 2, appended: 0 },
  );
  assert.deepEqual(
    await writer.ok("import_rating_context", {
      year: importYear,
      data: replaced,
    }),
    { inserted: 0, updated: 0, skipped: 2, appended: 0 },
  );
  assert.deepEqual(
    await writer.ok("import_rating_context", {
      year: importYear,
      overwrite: true,
      data: replaced,
    }),
    { inserted: 0, updated: 2, skipped: 0, appended: 0 },
  );
  assert.deepEqual(
    (await writer.ok("get_rating_context", { year: importYear })).contexts,
    imported.map((row) => ({
      ...row,
      context: replaced[row.question_id + "_context"],
    })),
  );
  const markdown = await (await session(owner, "export?format=md")).text();
  const markdownLine = importYear + " · dreams · " + replaced.dreams_context;
  assert.deepEqual(
    markdown
      .split("\n")
      .filter((line) => line.startsWith(importYear + " · dreams")),
    [markdownLine],
  );

  const history = (await ownerRequest(owner, "export")).value_history.filter(
    (row) =>
      row.kind === "rating_context" &&
      row.item_key.year === importYear &&
      row.item_key.area_id === "",
  );
  assert.equal(history.length, 2);
  assert.deepEqual(
    history.map((row) => [row.item_key.question_id, row.previous_value]).sort(),
    [
      ["dreams", initial.dreams_context],
      ["word_of_year", initial.word_of_year_context],
    ].sort(),
  );
  assert.deepEqual(
    await writer.ok("get_rating_context", {
      year: importYear,
      question_id: "dreams",
    }),
    {
      contexts: [
        {
          year: importYear,
          question_id: "dreams",
          area_id: null,
          context: replaced.dreams_context,
        },
      ],
    },
  );

  const reader = client(await issue(owner, ["context:read"], "Context reader"));
  assert.deepEqual(
    (await reader.ok("get_rating_context", { year: importYear })).contexts,
    (await writer.ok("get_rating_context", { year: importYear })).contexts,
  );
  await reader.denied(
    "save_rating_context",
    {
      year: importYear,
      question_id: "dreams",
      area_id: null,
      context: "Reader cannot write",
    },
    /Requires/,
  );
  await reader.denied(
    "import_rating_context",
    { year: importYear, data: initial },
    /Requires/,
  );

  assert.deepEqual(
    (await foreign.ok("get_rating_context", { year: importYear })).contexts,
    [],
  );
  assert.deepEqual(
    await foreign.ok("import_rating_context", {
      year: importYear,
      data: initial,
    }),
    { inserted: 2, updated: 0, skipped: 0, appended: 0 },
  );
  assert.deepEqual(
    (await writer.ok("get_rating_context", { year: importYear })).contexts,
    imported.map((row) => ({
      ...row,
      context: replaced[row.question_id + "_context"],
    })),
  );

  await writer.denied(
    "import_rating_context",
    {
      year: importYear,
      question_id: "dreams",
      data: initial,
    },
    /Invalid tool arguments/,
  );

  await writer.denied(
    "save_rating_context",
    {
      year: importYear,
      question_id: "dreams",
      area_id,
      context: "Invalid non-rating area",
    },
    /Invalid tool arguments/,
  );
  await writer.denied(
    "save_rating_context",
    {
      year: importYear,
      question_id: q,
      area_id: null,
      context: "Invalid rating area",
    },
    /Invalid tool arguments/,
  );
});
test("blind commit, revocation, gaps, identity history, revisions and isolation", async () => {
  const target = { year, review_id };
  const b = {
    ...key,
    review_id,
    answer: 6,
    reasoning: "Training tapered off in winter.",
    citations: [cited],
  };
  const brief = await call(blind, "assessment_brief", target);
  assert.equal(brief.sources.length, 0);
  assert.ok(brief.questions.some((x) => x.id === q));
  assert.ok(!JSON.stringify(brief).includes(synthetic));
  for (const op of [
    "get_review",
    "list_reviews",
    "search_answers",
    "get_rating_context",
    "save_answers",
    "save_rating_context",
    "export_journal",
    "get_plan",
    "get_insights",
    "get_assessments",
    "list_agent_reviews",
    "run_assessment",
    "check_drift",
    "import_journal",
  ]) {
    await blind.denied(op, {}, /Assessor/);
  }
  for (const name of [
    "agent-tokens",
    "review-sources",
    "enable_source",
    "consent",
    "set_model_coaching",
    "delete_review",
  ]) {
    assert.equal((await agent.send("tools/call", { name })).error.code, -32602);
  }
  await ownerRequest(
    owner,
    "agent-tokens",
    { agent: "Mixed", days: 1, scopes: ["reviews:read", "assessment:submit"] },
    400,
  );
  await blind.denied("submit_assessment", b, /disabled/);
  const source = { source: "performance", enabled: true };
  await ownerRequest(owner, "review-sources", source);
  const outsider = await assessor(other);
  await outsider.denied("assessment_brief", target, /unavailable/);
  await outsider.denied("submit_assessment", b, /unavailable/);
  const { assessment: first } = await submit(b);
  assert.ok(first.independent);
  assert.equal(first.revision, 1);
  await blind.denied("submit_assessment", b, /revision/);
  const { assessment: next } = await submit({
    ...b,
    revises: first.id,
    answer: 7,
  });
  assert.equal(next.revision, 2);
  assert.equal(next.revises, first.id);
  const gap = await submit({ ...b, citations: [], area_id: "relationships" });
  assert.equal(gap.assessment.answer, null);
  assert.match(gap.assessment.reasoning, /Missing evidence/);
  const seen = await assessor(owner, "Planner");
  assert.equal(
    (await seen.ok("submit_assessment", b)).assessment.independent,
    false,
  );
  assert.equal(
    (await ask("get_review", { review_id })).review.answers[q][area_id],
    8,
  );
  assert.equal(
    (await ask("get_assessments", { year })).assessments.find(
      (a) => a.id === first.id,
    ).answer,
    6,
  );
  assert.deepEqual(
    (await foreign.ok("get_assessments", { year })).assessments,
    [],
  );
  await ownerRequest(owner, "review-sources", { ...source, enabled: false });
  await blind.denied(
    "submit_assessment",
    { ...b, revises: next.id },
    /disabled/,
  );
  await ownerRequest(
    owner,
    "review-evidence",
    { year, source: source.source, excerpt: "Secret" },
    403,
  );
});
test("yearly performance has its own prompts and one review per agent", async () => {
  const target = { year, agent_name: "Gardener" };
  await ownerRequest(owner, "review-sources", {
    source: cited.source,
    enabled: true,
  });
  const brief = await blind.ok("assessment_brief", target);
  assert.ok(brief.questions.some((q) => q.id === "delivery"));
  assert.ok(!brief.questions.some((q) => q.id === "gratitude"));
  await submit({
    ...target,
    question_id: "reliability",
    answer: 7,
    reasoning: "Repeated follow-through",
    citations: [cited],
  });
  await ownerRequest(owner, "agent-review", {
    ...target,
    answers: { reliability: 9 },
  });
  await ownerRequest(owner, "agent-review", {
    ...target,
    answers: { delivery: "Regular trail reports" },
  });
  const overview = await ask("list_agent_reviews", { year });
  assert.equal(overview.reviews.length, 1);
  assert.equal(overview.reviews[0].answers.reliability, 9);
  assert.equal(overview.assessments[0].answer, 7);
  assert.equal(
    (await foreign.ok("list_agent_reviews", { year })).reviews.length,
    0,
  );
  await ownerRequest(other, "agent-review", {
    ...target,
    answers: { reliability: 1 },
  });
  const data = await ownerRequest(other, "review-data");
  assert.ok(!JSON.stringify(data).includes("Regular trail"));
  assert.deepEqual(data.assessments, []);
  assert.ok(data.sources.every((s) => !s.enabled));
});
test("model receives only enabled owner evidence and refuses prohibited providers", async (t) => {
  for (const [url, model] of [
    ["https://api.minimax.io", "pinned"],
    ["https://api.example.test", "g-l-m-5"],
    ["https://api.example.test", "mini_max-4"],
  ]) {
    assert.equal(
      endpoint({
        COACH_BASE_URL: url,
        COACH_MODEL: model,
        COACH_API_KEY: "synthetic",
      }),
      null,
    );
  }
  const target = { ...key, review_id };
  const calls = [];
  let sources = ["performance"];
  const server = createServer(async (req, res) => {
    let data = "";
    for await (const chunk of req) data += chunk;
    calls.push(data);
    res.end(
      JSON.stringify({
        choices: [
          {
            message: {
              content: JSON.stringify({
                answer: 5,
                reasoning: "One trail recorded.",
                sources,
              }),
            },
          },
        ],
      }),
    );
  });
  server.listen(Number(new URL(process.env.COACH_BASE_URL).port), "127.0.0.1");
  await once(server, "listening");
  t.after(() => server.close());
  await ownerRequest(owner, "review-evidence", {
    year,
    source: cited.source,
    excerpt: "TrailLog",
  });
  await agent.denied("run_assessment", target, /Enable/);
  const { revision } = await ask("get_plan");
  await ownerRequest(owner, "plan", { revision, kind: "consent", value: true });
  await ownerRequest(other, "run-assessment", target, 404);
  await foreign.denied("run_assessment", target, /unavailable/);
  const result = await call(agent, "run_assessment", target);
  assert.equal(result.assessment.answer, 5);
  assert.equal(result.assessment.built_in, true);
  assert.equal(result.assessment.independent, false);
  const runOnly = client(await issue(owner, ["assessment:run"]));
  await runOnly.denied("run_assessment", target, /assessment:read/);
  assert.match(calls[0], /TrailLog/);
  assert.doesNotMatch(
    calls[0],
    /OwnerOnlyQuartz|Edited|Talked weekly|Plant heirloom|Milestone/,
  );
  await ownerRequest(owner, "review-evidence", {
    year,
    source: cited.source,
    excerpt: "Customer ID 1234",
  });
  await agent.denied(
    "run_assessment",
    { ...target, area_id: "relationships" },
    /unavailable/,
  );
  assert.equal(calls.length, 1);
  await ownerRequest(owner, "review-evidence", {
    year,
    source: cited.source,
    excerpt: "TrailLog",
  });
  sources = ["memory"];
  await agent.denied(
    "run_assessment",
    { ...target, area_id: "relationships" },
    /Unverified/,
  );
  await ownerRequest(owner, "review-sources", {
    source: "performance",
    enabled: false,
  });
  assert.deepEqual((await ownerRequest(owner, "review-data")).evidence, []);
  const gap = await ownerRequest(owner, "run-assessment", {
    ...target,
    area_id: "relationships",
  });
  assert.equal(gap.answer, null);
  assert.equal(calls.length, 2);
  await ownerRequest(owner, "plan", {
    revision: revision + 1,
    kind: "consent",
    value: false,
  });
});
test("archive, insights, completion, upgrade and parity between discovery and successful calls", async () => {
  // Give this workflow its own per-token budget, independent of planner calls.
  const archivist = client(
    await issue(
      owner,
      [
        "reviews:read",
        "reviews:write",
        "journal:import",
        "context:read",
        "assessment:read",
        "plan:read",
      ],
      "Archivist",
    ),
  );
  const archiveCall = (name, args) => call(archivist, name, args);
  await archiveCall("get_insights", { year });
  await archiveCall("finish_review", { review_id });
  assert.ok((await archiveCall("get_review", { review_id })).review.completed);
  const { id } = await archiveCall("upgrade_review", { review_id, mode: "ok" });
  assert.equal(
    (await archiveCall("get_review", { review_id: id })).review.answers
      .accomplishments.length,
    22,
  );
  const archive = JSON.stringify({
    reflections: [
      { year: 2023, id: "archived", mode: "ok", period: "year_end" },
    ],
    responses: [],
  });
  await archiveCall("import_journal", { archive });
  assert.equal(
    (await archiveCall("get_review", { review_id: "archived" })).review.year,
    2023,
  );
  const exported = await archiveCall("export_journal");
  assert.ok(
    exported.rating_context.length &&
      exported.assessments.length &&
      exported.compass.plan.days.length,
  );
  const { tools } = await archivist.listTools();
  for (const [capability, name] of Object.entries(capabilities)) {
    assert.ok(
      tools.some((t) => t.name === name),
      capability + " needs an MCP tool",
    );
    assert.ok(used.has(name), name + " must succeed through /api/mcp");
  }
  assert.equal(new Set(additional).size, additional.length);
  for (const path of ["review-data", "coaching-records"])
    await ownerRequest(null, path, undefined, 401);
  for (const path of [
    "rating-context",
    "review-sources",
    "review-evidence",
    "agent-review",
    "run-assessment",
  ]) {
    await ownerRequest(null, path, {}, 401);
    assert.equal(
      (await session(owner, path, {}, "https://wrong.test")).status,
      403,
    );
  }
});

test("only the owner can recover plan and context replacements, including imports", async () => {
  const writer = await issue(owner, scopes, "Archive editor");
  const m = client(writer);
  const before = await ownerRequest(owner, "export");
  assert.ok(
    before.value_history.some(
      (h) => h.kind === "rating_context" && h.previous_value === synthetic,
    ),
  );
  assert.ok(
    before.value_history.some(
      (h) => h.kind === "decisions" && h.previous_value.status === "accepted",
    ),
  );
  const plan = structuredClone(before.compass.plan);
  const previous = before.compass.plan;
  plan.purpose = "Spend time outside";
  plan.aims[0].why = "The weather";
  for (const goal of plan.goals) goal.measure = "This week";
  plan.days[0].did = "Swam";
  for (const review of plan.reviews) review.next = "Friday";
  plan.decisions[0].text = "Choose a route";
  plan.proposals[0].reason = "Outside";
  const archive = JSON.stringify({
    reflections: [{ id: "historical", year: 2020, mode: "quick" }],
    compass: { version: 2, plan },
  });
  const original = await ownerRequest(owner, "plan");
  await m.ok("import_journal", { archive });
  const merged = await ownerRequest(owner, "plan");
  await m.ok("import_journal", { archive });
  await m.ok("save_rating_context", { ...key, context: "New context" });
  const after = (await ownerRequest(owner, "export")).value_history;
  const added = after.slice(before.value_history.length);
  const snapshots = added.filter((h) => h.kind === "compass_plans");
  assert.equal(snapshots.length, 2);
  for (const [i, state] of [original, merged].entries()) {
    const h = snapshots[i];
    assert.equal(h.token_id, writer.id);
    assert.ok(Date.parse(h.replaced_at));
    assert.deepEqual(h.previous_value.plan, state.plan);
    assert.equal(h.previous_value.revision, state.revision);
    assert.equal(h.previous_value.model_opt_in, state.optIn);
  }
  const changes = added.filter((h) => h.kind !== "compass_plans");
  const keys = {
    aims: "id",
    goals: "id",
    days: "date",
    reviews: "period",
    decisions: "nextStep",
    proposals: "proposalId",
  };
  const expected = [
    ["purpose", {}, previous.purpose],
    ["rating_context", key, "Edited"],
  ];
  for (const [kind, field] of Object.entries(keys)) {
    for (const row of previous[kind]) {
      if (kind !== "decisions" || row === previous.decisions[0])
        expected.push([kind, { [field]: row[field] }, row]);
    }
  }
  assert.equal(changes.length, expected.length);
  for (const [kind, item, old] of expected) {
    const h = changes.find(
      (x) =>
        x.kind === kind &&
        Object.keys(item).every((k) => item[k] === x.item_key[k]),
    );
    assert.equal(h.token_id, writer.id);
    assert.ok(Date.parse(h.replaced_at));
    assert.deepEqual(h.previous_value, old);
  }
  await ownerRequest(owner, "rating-context", {
    ...key,
    context: "Owner edit",
  });
  assert.deepEqual((await ownerRequest(owner, "export")).value_history, after);
  assert.match(
    await (await session(owner, "export?format=md")).text(),
    /Plan and context values replaced by agents/,
  );
  assert.deepEqual((await ownerRequest(other, "export")).value_history, []);
  for (const archive of [
    await m.ok("export_journal"),
    await ownerRequest(owner, "journal"),
    await m.ok("get_plan"),
  ])
    assert.ok(!("value_history" in archive));
});

test("one current version per owner and period across races, branches, imports, search and insights", async () => {
  const m = client(await issue(owner, scopes, "Version checks"));
  const year = 2038;
  const root = { year, period: "year_end", mode: "quick", id: "original" };
  const common = {
    word_of_year: "Citrine",
    accomplishments: ["Made breakfast", "Made   BREAKFAST"],
  };
  for (const user of [owner, other]) {
    await ownerRequest(user, "import", {
      reflections: [{ ...root, responses: common }],
    });
  }
  const upgrade = () =>
    m.ok("upgrade_review", { review_id: root.id, mode: "ok" });
  const api = (body = {}) =>
    ownerRequest(owner, "upgrade", { id: root.id, mode: "ok", ...body });
  const results = await Promise.all([api(), upgrade(), api(), upgrade()]);
  const id = results[0].id;
  assert.equal(new Set(results.map((r) => r.id)).size, 1);
  assert.equal(results.filter((r) => r.reused).length, 3);
  assert.equal(
    (
      await api({
        answers: { word_of_year: "Discarded" },
        contexts: [{ ...key, year, context: "Discarded" }],
      })
    ).id,
    id,
  );
  assert.equal((await m.ok("get_rating_context", { year })).contexts.length, 0);
  const list = async () =>
    (await m.ok("list_reviews")).reviews.filter((r) => r.year === year);
  assert.equal((await list()).length, 2);
  const twin = {
    year,
    period: root.period,
    mode: "ok",
    upgraded_from: root.id,
    created_at: "2040-01-01T00:00:00Z",
    is_current: false,
    version_number: -8,
    responses: common,
  };
  await ownerRequest(owner, "import", {
    reflections: [
      { ...twin, id: "copy1" },
      { ...twin, id: "copy2" },
      { ...root, id: "mid", period: "mid_year", responses: common },
    ],
  });
  const current = (rows) =>
    rows
      .filter((r) => r.is_current)
      .map((r) => r.id ?? r.reflection_id)
      .sort();
  const all = await list();
  assert.equal(all.length, 5);
  assert.deepEqual(current(all), ["copy2", "mid"]);
  assert.equal((await upgrade()).id, "copy2");
  assert.equal((await api()).id, "copy2");
  await ownerRequest(owner, "save", {
    id: "copy1",
    answers: { accomplishments: ["Earlier branch"] },
  });
  const query = { q: "Citrine", year };
  for (const matches of [
    (await m.ok("search_answers", query)).matches,
    await ownerRequest(owner, "search?" + new URLSearchParams(query)),
  ]) {
    assert.equal(matches.length, 5);
    assert.deepEqual(current(matches), current(all));
    assert.equal(
      new Set(
        matches
          .filter((r) => r.period === root.period)
          .map((r) => r.version_number),
      ).size,
      4,
    );
  }
  const { outcomes } = await m.ok("get_insights", { year });
  assert.deepEqual(
    outcomes.map((o) => o.text),
    ["Made breakfast"],
  );
  await m.ok("import_rating_context", {
    year,
    data: { accomplishments_extra: ["First swim"] },
  });
  const copy = async (id) =>
    (await m.ok("get_review", { review_id: id })).review.answers;
  assert.deepEqual((await copy("copy2")).accomplishments, [
    ...common.accomplishments,
    "First swim",
  ]);
  assert.deepEqual(await copy(id), common);
  assert.deepEqual((await copy("copy1")).accomplishments, ["Earlier branch"]);
  const deep = await m.ok("upgrade_review", {
    review_id: "copy2",
    mode: "deep",
  });
  assert.equal((await upgrade()).id, "copy2");
  assert.equal((await api()).id, "copy2");
  assert.equal(
    (await ownerRequest(owner, "upgrade", { id: "copy2", mode: "deep" })).id,
    deep.id,
  );
  const theirs = await ownerRequest(other, "journal");
  assert.deepEqual(current(theirs.reflections.filter((r) => r.year === year)), [
    root.id,
  ]);
  assert.equal(
    theirs.reflections.find((r) => r.id === root.id).successor_id,
    null,
  );
});

test("owner starts resume the populated period even across modes, blank imports and concurrent starts", async () => {
  const agent = client(
    await issue(owner, ["reviews:read", "reviews:write"], "Period checks"),
  );
  const period = { year: 2034, period: "q1", mode: "quick" };
  const start = (mode = "quick") =>
    ownerRequest(owner, "reflections", { ...period, mode });
  const [a, b] = await Promise.all([start(), start()]);
  assert.equal(a.id, b.id);
  await ownerRequest(owner, "save", {
    id: a.id,
    answers: { accomplishments: ["Spring walk"], commitment: "Walk weekly" },
  });
  assert.equal((await start("deep")).id, a.id);
  const blank = await agent.ok("create_review", { ...period, mode: "deep" });
  assert.notEqual(blank.review_id, a.id);
  await ownerRequest(owner, "import", {
    reflections: [
      {
        ...period,
        id: "empty-year",
        progress: 100,
        completed: true,
        created_at: "2099-01-01",
        responses: {
          calendar: { January: "  \n" },
          accomplishments: [""],
          gratitude: " ",
          life_areas_past: {},
        },
      },
    ],
  });
  const rows = (await agent.ok("list_reviews")).reviews.filter(
    (r) => r.year === period.year,
  );
  assert.equal(rows.length, 3);
  assert.deepEqual(
    rows.filter((r) => r.is_current).map((r) => r.id),
    [a.id],
  );
  assert.equal((await start("ok")).id, a.id);
  assert.deepEqual(
    (await agent.ok("get_insights", { year: period.year })).outcomes.map(
      (x) => x.text,
    ),
    ["Spring walk"],
  );
  // A later blank imported sibling cannot redirect a repeated upgrade.
  const next = await ownerRequest(owner, "upgrade", { id: a.id, mode: "ok" });
  await ownerRequest(owner, "import", {
    reflections: [
      {
        ...period,
        id: "empty-upgrade",
        mode: "ok",
        upgraded_from: a.id,
        created_at: "2099-01-01",
        responses: { accomplishments: [" "] },
      },
    ],
  });
  assert.equal((await start()).id, next.id);
  assert.equal(
    (await agent.ok("upgrade_review", { review_id: a.id, mode: "ok" })).id,
    next.id,
  );
  const separate = await ownerRequest(other, "reflections", period);
  assert.notEqual(separate.id, a.id);
  assert.notEqual(
    (
      await ownerRequest(owner, "reflections", {
        ...period,
        period: "mid_year",
      })
    ).id,
    a.id,
  );
});

test("journal merges by control, rejects overlapping drafts and rolls back an entire save or upgrade", async () => {
  const agent = client(
    await issue(owner, ["reviews:read", "context:read"], "Conflict checks"),
  );
  const review = { year: 2035, period: "year_end", mode: "quick" };
  const { id } = await ownerRequest(owner, "reflections", review);
  const save = (answers, expected, status = 200, extra = {}) =>
    ownerRequest(owner, "save", { id, answers, expected, ...extra }, status);
  const values = async () =>
    (await agent.ok("get_review", { review_id: id })).review.answers;
  const first = {
    calendar: { January: "First" },
    life_areas_past: { personal_growth: 9 },
  };
  const second = {
    calendar: { February: "Second" },
    life_areas_past: { work_career: 7 },
  };
  const missing = { calendar: null, life_areas_past: null };
  await Promise.all([save(first, missing), save(second, missing)]);
  const both = {
    calendar: { January: "First", February: "Second" },
    life_areas_past: { personal_growth: 9, work_career: 7 },
  };
  assert.deepEqual(await values(), both);
  await save({ calendar: { January: "Revised", February: "Second" } }, both);
  await save({ calendar: { January: "First", February: "Edited" } }, both);
  assert.deepEqual((await values()).calendar, {
    January: "Revised",
    February: "Edited",
  });
  for (const [field, value] of Object.entries({
    calendar: { January: "Other" },
    life_areas_past: { personal_growth: 4 },
  }))
    await save({ [field]: value }, missing, 409);
  const edits = { word_of_year: "Sun", accomplishments: ["A"] };
  await save(edits, { word_of_year: null, accomplishments: null });
  for (const [field, value] of Object.entries({
    word_of_year: "Rain",
    accomplishments: ["B"],
  })) {
    await save(
      { gratitude: "rollback", [field]: value },
      { gratitude: null, [field]: null },
      409,
      { completed: true },
    );
    await ownerRequest(
      owner,
      "upgrade",
      {
        id,
        mode: "ok",
        answers: { [field]: value },
        expected: { [field]: null },
      },
      409,
    );
  }
  const record = (await agent.ok("get_review", { review_id: id })).review;
  assert.equal(record.completed, false);
  assert.equal(record.successor_id, null);
  assert.equal(record.answers.gratitude, undefined);
  assert.deepEqual(record.answers.accomplishments, ["A"]);
  assert.equal(record.answers.word_of_year, "Sun");
  await save({ word_of_year: "Sun" }, {}, 400);
  await ownerRequest(
    other,
    "save",
    { id, answers: edits, expected: edits },
    404,
  );
  const note = { ...key, year: review.year, context: "Current" };
  await ownerRequest(owner, "rating-context", note);
  await save({ gratitude: "rollback" }, { gratitude: null }, 409, {
    contexts: [{ ...note, context: "Other", expected: "" }],
  });
  assert.equal((await values()).gratitude, undefined);
  assert.equal(
    (await agent.ok("get_rating_context", { year: review.year })).contexts[0]
      .context,
    "Current",
  );
  await save({}, {}, 200, {
    contexts: [{ ...note, context: "Revised", expected: "Current" }],
  });
  assert.equal(
    (await agent.ok("get_rating_context", { year: review.year })).contexts[0]
      .context,
    "Revised",
  );
});

test("agent reviews compare only touched fields and evidence compares its source and year", async () => {
  const year = 2036;
  const review = { year, agent_name: "Mira" };
  const write = (answers, expected, status = 200) =>
    ownerRequest(
      owner,
      "agent-review",
      { ...review, answers, expected },
      status,
    );
  await Promise.all([
    write({ reliability: 8 }, {}),
    write({ mandate: "Keep" }, {}),
  ]);
  await write({ mandate: "Stale", reliability: 4 }, { reliability: 8 }, 409);
  await write({ mandate: "New" }, { mandate: "Keep" });
  await write({ mandate: "Stale" }, { mandate: "Keep" }, 409);
  const source = "goals";
  await ownerRequest(owner, "review-sources", { source, enabled: true });
  const save = (excerpt, expected, status = 200) =>
    ownerRequest(
      owner,
      "review-evidence",
      { year, source, excerpt, expected },
      status,
    );
  await save("One", "");
  await save("Three", "One");
  await save("Two", "One", 409);
  const data = await ownerRequest(owner, "review-data");
  assert.deepEqual(data.performance.find((r) => r.year === year).answers, {
    mandate: "New",
    reliability: 8,
  });
  assert.equal(data.evidence.find((r) => r.year === year).excerpt, "Three");
});

test("browser saves merge concurrent controls under lock and reject only overlaps", async () => {
  const change = (kind, value, expected, status = 200) =>
    ownerRequest(owner, "plan", { kind, value, expected }, status);
  const date = "2038-11-17";
  const first = {
    date,
    did: "Read together",
    note: "Rain",
    energy: 3,
    goalIds: [],
  };
  const missing = { ...first, did: "", note: "", energy: null };
  await change("day", first, missing);
  await Promise.all([
    change("day", { ...first, did: "Walked together" }, first),
    change("day", { ...first, note: "" }, first),
    change(
      "review",
      { period: "2038-Q4", reflection: "Walking", next: "Keep Fridays" },
      { period: "2038-Q4", reflection: "", next: "" },
    ),
  ]);
  const before = await ownerRequest(owner, "plan");
  const { id, ...day } = before.plan.days.find((d) => d.date === date);
  assert.ok(id);
  assert.deepEqual(day, { ...first, did: "Walked together", note: "" });
  await change("day", { ...first, did: "Lost update", energy: 1 }, first, 409);
  assert.deepEqual(await ownerRequest(owner, "plan"), before);
  await change("day", day, first);
  const purpose = (await ownerRequest(owner, "plan")).plan.purpose;
  await change("purpose", "Teach our family history.", purpose);
  await change("purpose", "Different", purpose, 409);
  assert.equal(
    (await change("purpose", "", "Teach our family history.")).plan.purpose,
    "",
  );
  const aim = (
    await change(
      "aim",
      { title: "Teach", why: "History", area: "family", horizon: "2040-12-31" },
      null,
    )
  ).plan.aims.at(-1);
  await ownerRequest(
    other,
    "plan",
    { kind: "aim", value: aim, expected: aim },
    404,
  );
  const parent = async (period) =>
    (
      await change(
        "goal",
        {
          title: "Family stories",
          level: "year",
          period,
          measure: "",
          aimId: aim.id,
          parentId: null,
          targetPerWeek: null,
        },
        null,
      )
    ).plan.goals.at(-1);
  const a = await parent("2038"),
    b = await parent("2039");
  const quarter = (
    await change(
      "goal",
      {
        ...a,
        id: undefined,
        parentId: a.id,
        level: "quarter",
        period: "2038-Q1",
      },
      null,
    )
  ).plan.goals.at(-1);
  await change(
    "goal",
    { ...quarter, parentId: b.id, period: "2039-Q1" },
    quarter,
  );
  const result = await change(
    "goal",
    { ...quarter, period: "2038-Q3" },
    quarter,
  );
  assert.deepEqual(result.plan.goals.at(-1), {
    ...quarter,
    parentId: b.id,
    period: "2039-Q3",
  });
});

test("version guard blocks completion and notes before an explicit target choice", async () => {
  const year = 2041;
  const { id } = await ownerRequest(owner, "reflections", {
    year,
    period: "year_end",
    mode: "quick",
  });
  await ownerRequest(owner, "save", {
    id,
    answers: { commitment: "Learn to sail" },
  });
  const successor = await ownerRequest(owner, "upgrade", { id, mode: "ok" });
  const before = await ownerRequest(owner, "export");
  const draft = {
    id,
    answers: { commitment: "Learn to ski" },
    expected: { commitment: "Learn to sail" },
    completed: true,
    contexts: [{ ...key, year, context: "A day outdoors", expected: "" }],
  };
  await ownerRequest(owner, "save", { ...draft, requireCurrent: true }, 409);
  assert.deepEqual(await ownerRequest(owner, "export"), before);
  await ownerRequest(owner, "save", { ...draft, requireCurrent: false });
  const data = await ownerRequest(owner, "journal");
  assert.equal(data.reflections.find((r) => r.id === id).completed, true);
  assert.equal(
    data.reflections.find((r) => r.id === successor.id).completed,
    false,
  );
  assert.equal(
    data.responses.find((r) => r.reflection_id === successor.id).value,
    "Learn to sail",
  );
});

test("clearing is conditional and rejected input names its field", async () => {
  const review = { agent_name: "Mira", year: 2040 };
  const old = {
    delivery: "Eight summaries",
    judgment: "Good timing",
    mandate: "Publish",
    reliability: 8,
  };
  const clear = { delivery: "", judgment: "", mandate: "", reliability: 4 };
  const write = (answers, expected, status = 200) =>
    ownerRequest(
      owner,
      "agent-review",
      { ...review, answers, expected },
      status,
    );
  await write(old, {});
  await write(clear, old);
  await write({ mandate: "Retain" }, old, 409);
  for (const [field, label] of [
    ["mandate", "Next mandate"],
    ["delivery", "Delivery"],
    ["judgment", "Judgment"],
    ["reliability", "Reliability"],
  ]) {
    const { error } = await write(
      { [field]: field === "reliability" ? 11 : "x".repeat(2001) },
      clear,
      400,
    );
    assert.ok(error.includes(label));
  }
  const source = "goals";
  await ownerRequest(owner, "review-sources", { source, enabled: true });
  const save = (excerpt, expected, status = 200) =>
    ownerRequest(
      owner,
      "review-evidence",
      { year: review.year, source, excerpt, expected },
      status,
    );
  await save("September", "");
  await save("", "September");
  await save("October", "September", 409);
  const data = await ownerRequest(owner, "review-data");
  assert.ok(
    !data.evidence.some((e) => e.year === review.year && e.source === source),
  );
  assert.deepEqual(
    data.performance.find((r) => r.year === review.year).answers,
    clear,
  );
  const invalid = await ownerRequest(
    owner,
    "plan",
    {
      kind: "aim",
      expected: null,
      value: { area: "other", why: "", title: " ", horizon: "2038-12-31" },
    },
    400,
  );
  assert.match(invalid.error, /Aim/);
});

test("unlisted accounts cannot use either model route or receive legacy judgments", async () => {
  const { verifyOff } = await import("./coach-off.mjs");
  await verifyOff(other, client(await issue(other, scopes, "Off check")));
});

test("non-rating context is shared through the existing context tools", async () => {
  await ask("save_rating_context", {
    year,
    question_id: "dreams",
    context: "These wishes came from time outside.",
  });
  const saved = await ask("get_rating_context", {
    year,
    question_id: "dreams",
  });
  assert.deepEqual(saved.contexts.at(-1), {
    year,
    question_id: "dreams",
    area_id: null,
    context: "These wishes came from time outside.",
  });
  await ask("import_rating_context", {
    year,
    data: { word_of_year_context: "A guiding word for the year." },
  });
  const imported = await ask("get_rating_context", {
    year,
    question_id: "word_of_year",
  });
  assert.deepEqual(imported.contexts, [
    {
      year,
      question_id: "word_of_year",
      area_id: null,
      context: "A guiding word for the year.",
    },
  ]);
});
