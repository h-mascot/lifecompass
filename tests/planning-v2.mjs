import { fakeCoach } from "./fake-coach.mjs";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import test from "node:test";

const base = process.env.BASE_URL;
const today = "2027-04-09";
const aim = {
  title: "Restore the orchard",
  why: "Grow food",
  area: "community",
  horizon: "2030-12-31",
};
const goal = {
  level: "year",
  period: "2027",
  title: "Plant apple trees",
  measure: "Ten trees",
  parentId: null,
  targetPerWeek: 2,
};

async function request(
  cookie,
  action,
  body,
  expected = 200,
  origin = base,
  expectedError,
) {
  const response = await fetch(base + "/api/" + action, {
    method: body === undefined ? "GET" : "POST",
    headers: { cookie, origin, "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  if (Array.isArray(expected)) {
    assert.ok(expected.includes(response.status));
    await response.arrayBuffer();
    return response.status;
  }
  assert.equal(
    response.status,
    expected,
    action + " responded " + response.status,
  );
  if (expected !== 200) {
    if (expectedError) {
      const error = await response.json();
      assert.deepEqual(Object.keys(error), ["error"]);
      assert.match(error.error, expectedError);
    }
    return;
  }
  assert.match(response.headers.get("cache-control"), /private, no-store/);
  if (action === "signup")
    return response.headers.get("set-cookie").split(";")[0];
  return action.endsWith("format=md") ? response.text() : response.json();
}

async function account(model) {
  const cookie = await request("", "signup", {
    email: (model ? "model" + model : randomUUID()) + "@example.test",
    password: randomUUID(),
  });
  const call = (...args) => request(cookie, ...args);
  let version = 0;
  return {
    call,
    async save(kind, value, expected) {
      const next = await call(
        "plan",
        { kind, value, revision: version },
        expected,
      );
      if (next) assert.equal(next.revision, ++version);
      return next?.plan;
    },
    async denied(proposal, extra = {}, status = 403) {
      await call(
        "coach",
        { today, proposal, revision: version, ...extra },
        status,
        base,
        status === 403 ? /Model coaching is off/ : /Coach unavailable/,
      );
      assert.equal((await call("plan")).revision, version);
    },
    async coach(proposal, extra = {}) {
      const result = await call("coach", {
        today,
        proposal,
        revision: version,
        ...extra,
      });
      if (proposal) assert.equal(result.state.revision, ++version);
      return result.analysis;
    },
  };
}

test("plan and coach require sessions, trusted origin and bounded input", async () => {
  const user = await account();
  await request("", "plan", undefined, 401);
  for (const action of ["plan", "coach"]) {
    await request("", action, {}, 401);
    await user.call(
      action,
      {},
      403,
      "https://elsewhere.example.test",
      /^Invalid origin$/,
    );
    await user.call(action, { oversize: "x".repeat(16384) }, 413);
  }
  await user.call("coach", { revision: 0, today: "2027-02-29" }, 400);
  await user.save("goal", { ...goal, aimId: "missing" }, 400);
  await user.save("consent", "true", 400);
  assert.equal((await user.call("plan")).revision, 0);
});

test("two accounts cannot read, link or overwrite one another's plans, proposals or exports", async (t) => {
  t.after(await fakeCoach());
  const a = await account(1),
    b = await account();
  const { aims } = await a.save("aim", aim);
  const { goals } = await a.save("goal", { ...goal, aimId: aims[0].id });
  await a.save("consent", true);
  await a.coach("Plant apple trees on Friday");
  const original = await a.call("plan");
  const foreign = await b.call("plan?user_id=" + aims[0].id);
  assert.deepEqual(foreign.plan.aims, []);
  assert.deepEqual(foreign.plan.proposals, []);
  await b.save("aim", { ...aims[0], title: "Overwrite" }, 404);
  await b.save("goal", goals[0], 404);
  await b.save("goal", { ...goal, aimId: aims[0].id }, 400);
  await b.save(
    "day",
    {
      date: today,
      did: "Any activity",
      note: "",
      energy: null,
      goalIds: [goals[0].id],
    },
    400,
  );
  await b.save(
    "decision",
    {
      date: today,
      text: "Question about another journal",
      nextStep: "Take a walk tomorrow",
      status: "accepted",
      evidence: [goals[0].id],
    },
    400,
  );
  await b.save("purpose", "Repair local bicycles");
  await b.denied("Repair bicycles on Saturday", {
    optIn: true,
    plan: original.plan,
  });
  assert.equal((await b.call("plan")).configured, false);
  await b.save("consent", true, 400);
  for (const data of [
    await b.call("plan"),
    await b.call("export"),
    await b.call("export?format=md"),
  ]) {
    assert.doesNotMatch(JSON.stringify(data), /orchard|apple trees/i);
  }
  assert.deepEqual(await a.call("plan"), original);
  const writes = await Promise.all(
    ["First", "Second"].map((value) =>
      a.call(
        "plan",
        { kind: "purpose", value, revision: original.revision },
        [200, 409],
      ),
    ),
  );
  assert.deepEqual(writes.sort(), [200, 409]);
  await a.call(
    "coach",
    { revision: original.revision, today, proposal: "Stale" },
    409,
  );
  const after = await a.call("plan");
  assert.equal(after.revision, original.revision + 1);
  assert.deepEqual(after.plan.proposals, original.plan.proposals);

  await t.test(
    "import derives missing progress from each owner's merged reflection",
    async () => {
      const id = "field2025";
      const restore = (user, responses) =>
        user.call("import", {
          reflections: [{ id, year: 2025, mode: "quick", responses }],
        });
      const progress = async (user) =>
        (await user.call("journal")).reflections[0].progress;
      await restore(b, { gratitude: "A day outside" });
      await restore(a, {
        commitment: "Write each week",
        three_words: ["Home", "Salt", "Air"],
        accomplishments: ["Finished one essay"],
        word_of_year: "Attention",
        dreams: ["Hike with the kids"],
        life_areas_past: { work: "  " },
        gratitude: [" "],
        calendar: { May: "Another mode" },
      });
      assert.equal(await progress(a), 62);
      const before = await a.call("export");
      await a.call("save", { id, answers: {} });
      assert.equal(await progress(a), 62);
      assert.deepEqual((await a.call("export")).responses, before.responses);
      await restore(a, { gratitude: "A new reader" });
      assert.equal(await progress(a), 75);
      await a.call("import", {
        responses: [{ reflection_id: id, question_id: "dreams", value: [] }],
      });
      assert.equal(await progress(a), 62);
      assert.equal(await progress(b), 12);
    },
  );
});

test("JSON round trip, opt-in isolation and rollback on a late invalid plan", async (t) => {
  t.after(await fakeCoach());
  const a = await account(2),
    b = await account();
  const { id } = await a.call("reflections", {
    year: 2026,
    period: "year_end",
    mode: "quick",
  });
  await a.call("save", { id, answers: { commitment: "Green canopies" } });
  const journal = await a.call("journal");
  await a.save("purpose", "Grow forests");
  const { aims } = await a.save("aim", aim);
  const year = { ...goal, aimId: aims[0].id };
  const { goals } = await a.save("goal", year);
  const quarter = {
    ...year,
    period: "2027-Q2",
    level: "quarter",
    title: "Raise seedlings",
    parentId: goals[0].id,
  };
  await a.save("goal", { ...quarter, period: "2028-Q2" }, 400);
  const plan = await a.save("goal", quarter);
  const day = {
    date: today,
    did: "Planted one tree",
    note: "Outdoors",
    energy: null,
    goalIds: [plan.goals[1].id],
  };
  await a.save("day", { ...day, date: "2027-03-31" }, 400);
  const saved = await a.save("day", day);
  const edited = await a.save("day", { ...day, did: "Planted two trees" });
  assert.equal(edited.days.length, 1);
  assert.equal(edited.days[0].id, saved.days[0].id);
  await a.save("review", {
    period: "2027-Q2",
    reflection: "Kept planting",
    next: "Water daily",
  });
  await a.save("consent", true);
  const { result } = await a.coach("Raise seedlings on Tuesday");
  await a.save("decision", {
    ...result.recommendations[0],
    date: today,
    status: "accepted",
  });
  const archive = await a.call("export");
  assert.deepEqual(await a.call("journal"), journal);
  assert.equal(archive.compass.version, 2);
  assert.deepEqual(archive.compass.plan, (await a.call("plan")).plan);
  assert.doesNotMatch(
    JSON.stringify(archive),
    /model_opt_in|optIn|COACH_API_KEY|password_hash/,
  );
  const md = await a.call("export?format=md");
  for (const value of [
    "Green canopies",
    "Grow forests",
    aim.title,
    goal.title,
    quarter.title,
    "Planted two trees",
    "Water daily",
    "Raise seedlings on Tuesday",
    "accepted",
  ]) {
    assert.ok(md.includes(value), value);
  }
  await a.call("import", archive);
  assert.deepEqual(await a.call("export"), archive);
  assert.equal(archive.compass.plan.proposals[0].verdict, "aligned");
  assert.equal(
    archive.compass.plan.decisions[0].text,
    result.recommendations[0].text,
  );
  // A different account cannot import an assertion of model provenance.
  const restored = structuredClone(archive);
  const proposal = restored.compass.plan.proposals[0];
  delete proposal.model;
  Object.assign(proposal, { verdict: "unclear", reason: "", evidence: [] });
  restored.compass.plan.decisions[0].text = "";
  await b.call("import", archive);
  await b.call("import", archive);
  assert.deepEqual(await b.call("export"), restored);
  assert.equal((await b.call("plan")).optIn, false);
  const bad = structuredClone(archive);
  bad.responses[0].value = "This must roll back";
  bad.compass.plan.days[0].goalIds = ["missing"];
  await b.call("import", bad, 400);
  assert.deepEqual(await b.call("export"), restored);
  assert.equal((await a.call("plan")).optIn, true);
});

test("only explicit account consent sends a bounded owner's snapshot to the model", async (t) => {
  const endpoint = new URL(process.env.COACH_BASE_URL);
  assert.equal(endpoint.hostname, "127.0.0.1");
  const received = [];
  const mock = createServer(async (req, res) => {
    let body = "";
    for await (const buf of req) body += buf;
    received.push({
      url: req.url,
      body,
      authorized:
        req.headers.authorization === "Bearer " + process.env.COACH_API_KEY,
    });
    const content = JSON.stringify({
      alignment: [],
      drift: [],
      recommendations: [],
    });
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(
      JSON.stringify({
        choices: [{ message: { role: "assistant", content } }],
      }),
    );
  });
  mock.listen(Number(endpoint.port), endpoint.hostname);
  await once(mock, "listening");
  t.after(() => {
    mock.close();
    mock.closeAllConnections();
  });
  const a = await account(3),
    b = await account();
  const { id } = await a.call("reflections", {
    year: 2026,
    period: "year_end",
    mode: "quick",
  });
  await a.call("save", { id, answers: { dreams: ["A grove of pear trees"] } });
  await a.save("aim", aim);
  await b.save("purpose", "Private mountain climbing");
  await a.denied(undefined, { optIn: true });
  assert.equal(received.length, 0);
  await a.save("consent", true);
  await a.save("day", {
    date: today,
    did: "Pruned branches",
    energy: null,
    note: "",
    goalIds: [],
  });
  await b.denied("Climb a mountain");
  assert.equal(received.length, 0);
  const answer = await a.coach("Tend the orchard");
  assert.equal(answer.mode, "model");
  assert.deepEqual(answer.result.drift, []);
  assert.deepEqual(answer.result.recommendations, []);
  assert.equal(answer.result.alignment[0].verdict, "unclear");
  assert.equal(answer.result.alignment[0].reason, "");
  assert.deepEqual(answer.result.alignment[0].evidence, []);
  assert.equal(received.length, 1);
  const [call] = received;
  assert.ok(call.authorized);
  assert.equal(call.url, "/v1/chat/completions");
  assert.equal(JSON.parse(call.body).model, process.env.COACH_MODEL);
  assert.match(call.body, /pear trees/);
  assert.match(call.body, /Pruned branches/);
  assert.match(call.body, /Tend the orchard/);
  assert.doesNotMatch(
    call.body,
    /mountain|@example.test|password|token_hash|user_id/i,
  );
  await a.denied("No explicit use", { append: true });
  mock.closeAllConnections();
  await new Promise((resolve) => mock.close(resolve));
  await a.denied("Failed proposal", { append: true, useModel: true }, 503);
  await a.denied(undefined, {}, 503);
  assert.equal((await a.call("plan")).plan.proposals.length, 1);
  await a.save("consent", false);
  await a.denied();
  assert.equal(received.length, 1);
});
