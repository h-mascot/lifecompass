import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { once } from "node:events";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { after, before, test } from "node:test";
import { Client } from "pg";
import {
  CoachAccessError,
  CoachLimitError,
  reserve,
  settle,
  budgetStatus,
} from "../src/lib/coach/budget.mjs";

const db = new Client({ connectionString: process.env.DATABASE_URL });
const savedEnv = {};
const request = JSON.stringify({
  model: "gpt-6.2-sol",
  max_completion_tokens: 4096,
  messages: [],
});
let uid;

function monthString(offset = 0) {
  const now = new Date();
  now.setUTCDate(1);
  now.setUTCMonth(now.getUTCMonth() + offset);
  return `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, "0")}-01`;
}

before(async () => {
  await db.connect();
  const dir = (await db.query("show data_directory")).rows[0].data_directory;
  assert.match(
    dir,
    /lifecompass-pg14\/data$/,
    "budget tests require the disposable check database",
  );
  uid = randomUUID();
  await db.query(
    "insert into users(id,email,password_hash) values($1,$2,'synthetic')",
    [uid, `${uid}@example.test`],
  );
  await db.query(
    "insert into compass_plans(user_id,model_opt_in) values($1,true)",
    [uid],
  );
  for (const name of [
    "COACH_ALLOWED_USERS",
    "COACH_BASE_URL",
    "COACH_MONTHLY_CAP_MICROS",
  ]) {
    savedEnv[name] = process.env[name];
  }
  process.env.COACH_ALLOWED_USERS = uid;
  process.env.COACH_BASE_URL = "http://127.0.0.1:35197/v1";
  process.env.COACH_MONTHLY_CAP_MICROS = "100000";
  await db.query("delete from coach_budget_reservations");
  await db.query("delete from coach_budget_charges");
  await db.query("delete from coach_budget_months");
});

after(async () => {
  await db.query("delete from users where id=$1", [uid]);
  for (const name of [
    "COACH_ALLOWED_USERS",
    "COACH_BASE_URL",
    "COACH_MONTHLY_CAP_MICROS",
  ]) {
    if (savedEnv[name] === undefined) delete process.env[name];
    else process.env[name] = savedEnv[name];
  }
  await db.end();
});

test("reservations hold across timeout, charge known usage despite invalid content, and are concurrent/idempotent", async () => {
  const first = await reserve(uid, request);
  assert.equal(first.month, monthString());
  assert.ok(first.reservedMicros > 0);
  const status = await budgetStatus(uid);
  assert.equal(status.reservedMicros, first.reservedMicros);
  assert.equal(status.spentMicros, first.reservedMicros);
  // A timeout has no trustworthy usage, so the whole reservation remains held.
  await settle(first, undefined);

  const retry = await reserve(uid, request);
  const held = retry;
  await db.query(
    `create or replace function synthetic_budget_settle_failure() returns trigger language plpgsql as $$
     begin raise exception 'synthetic settlement failure'; end; $$`,
  );
  await db.query(
    "create trigger synthetic_budget_settle_failure before update on coach_budget_months for each row execute function synthetic_budget_settle_failure()",
  );
  await assert.rejects(
    settle(held, { prompt_tokens: 12, completion_tokens: 3 }),
  );
  const heldRow = (
    await db.query(
      "select settled_micros from coach_budget_reservations where id=$1",
      [held.id],
    )
  ).rows[0];
  assert.equal(heldRow.settled_micros, null);
  await db.query(
    "drop trigger synthetic_budget_settle_failure on coach_budget_months",
  );
  await db.query("drop function synthetic_budget_settle_failure()");
  const settled = await settle(retry, {
    prompt_tokens: 12,
    completion_tokens: 3,
    content: "malformed model content is irrelevant to provider usage",
  });
  assert.equal(settled.idempotent, false);
  assert.ok(settled.chargedMicros < retry.reservedMicros);
  assert.deepEqual(
    await settle(retry, { prompt_tokens: 12, completion_tokens: 3 }),
    {
      id: retry.id,
      chargedMicros: settled.chargedMicros,
      idempotent: true,
    },
  );

  const concurrent = await Promise.allSettled([
    reserve(uid, request),
    reserve(uid, request),
  ]);
  assert.equal(concurrent.filter((r) => r.status === "fulfilled").length, 1);
  assert.equal(concurrent.filter((r) => r.status === "rejected").length, 1);
  const blocked = concurrent.find((r) => r.status === "rejected").reason;
  assert.ok(blocked instanceof CoachLimitError);
  assert.match(blocked.resetAt, /^\d{4}-\d\d-01T00:00:00\.000Z$/);
  const accepted = concurrent.find((r) => r.status === "fulfilled").value;
  const conservative = await settle(accepted, undefined);
  assert.equal(conservative.chargedMicros, accepted.reservedMicros);
  assert.equal(
    (await settle(accepted, { prompt_tokens: 1, completion_tokens: 0 }))
      .idempotent,
    true,
  );
  await assert.rejects(
    settle(randomUUID(), { prompt_tokens: 12, completion_tokens: 3 }),
  );
});

test("consent is checked in the reservation transaction and previous month does not roll over", async () => {
  const previous = monthString(-1);
  await db.query(
    "insert into coach_budget_months(month,cap_micros,spent_micros) values($1,100000,777) on conflict(month) do update set spent_micros=777,reserved_micros=0",
    [previous],
  );
  await db.query(
    "update compass_plans set model_opt_in=false where user_id=$1",
    [uid],
  );
  await assert.rejects(reserve(uid, request), CoachAccessError);
  await db.query(
    "update compass_plans set model_opt_in=true where user_id=$1",
    [uid],
  );
  const status = await budgetStatus(uid);
  assert.ok(status);
  assert.equal(
    status.resetAt,
    new Date(
      Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth() + 1, 1),
    ).toISOString(),
  );
  const prior = (
    await db.query(
      "select spent_micros from coach_budget_months where month=$1",
      [previous],
    )
  ).rows[0];
  assert.equal(Number(prior.spent_micros), 777);
});

test("operator approval is one-shot and scoring charges are idempotent", async () => {
  const operatorUid = randomUUID();
  await db.query(
    "insert into users(id,email,password_hash) values($1,$2,'synthetic')",
    [operatorUid, `${operatorUid}@example.test`],
  );
  await db.query("insert into compass_plans(user_id) values($1)", [
    operatorUid,
  ]);
  const env = { ...process.env, COACH_ALLOWED_USERS: operatorUid };
  const run = (script, args) =>
    execFileSync(process.execPath, [script, ...args], {
      env,
      encoding: "utf8",
    }).trim();
  assert.equal(
    run("scripts/coach-approve.mjs", ["--user", operatorUid]),
    "approved",
  );
  assert.equal(
    run("scripts/coach-approve.mjs", ["--user", operatorUid]),
    "already-approved",
  );
  const plan = (
    await db.query(
      "select revision,model_opt_in from compass_plans where user_id=$1",
      [operatorUid],
    )
  ).rows[0];
  assert.equal(Number(plan.revision), 1);
  assert.equal(plan.model_opt_in, true);
  assert.equal(
    (
      await db.query(
        "select count(*) from owner_activity where user_id=$1 and action='coach-operator-approval'",
        [operatorUid],
      )
    ).rows[0].count,
    "1",
  );
  await db.query(
    "update compass_plans set model_opt_in=false where user_id=$1",
    [operatorUid],
  );
  assert.throws(
    () => run("scripts/coach-approve.mjs", ["--user", operatorUid]),
    /Operator approval cannot re-enable coaching/,
  );

  const oldMonth = monthString(-1).slice(0, 7);
  const key = "synthetic-score-" + randomUUID();
  const chargeArgs = ["--month", oldMonth, "--micros", "1000", "--id", key];
  assert.equal(run("scripts/coach-charge.mjs", chargeArgs), "charged");
  assert.equal(run("scripts/coach-charge.mjs", chargeArgs), "already-charged");
  assert.throws(
    () =>
      run("scripts/coach-charge.mjs", [
        "--month",
        oldMonth,
        "--micros",
        "1001",
        "--id",
        key,
      ]),
    /different values/,
  );
  await db.query("delete from users where id=$1", [operatorUid]);
});

test("authenticated HTTP and MCP requests stop at the cap before the fake model", async (t) => {
  assert.ok(process.env.BASE_URL, "scripts/check must supply BASE_URL");
  const { session, issue, client } = await import("./mcp-client.mjs");
  const modelUid = "00000000-0000-4000-8000-000000000010";
  const token = randomBytes(32).toString("hex");
  const tokenHash = createHash("sha256").update(token).digest("hex");
  await db.query("delete from users where id=$1", [modelUid]);
  await db.query(
    "insert into users(id,email,password_hash) values($1,'model10@example.test','synthetic')",
    [modelUid],
  );
  await db.query("insert into compass_plans(user_id) values($1)", [modelUid]);
  await db.query(
    `insert into sessions(token_hash,user_id,expires_at,last_seen_at)
     values($1,$2,clock_timestamp()+interval '1 hour',clock_timestamp())`,
    [tokenHash, modelUid],
  );
  const user = { email: "model10@example.test", cookie: "lc_session=" + token };
  const planResponse = await session(user, "plan");
  const plan = await planResponse.json();
  const consent = await session(user, "plan", {
    revision: plan.revision,
    kind: "consent",
    value: true,
  });
  assert.equal(consent.status, 200);
  const month = monthString();
  await db.query(
    `insert into coach_budget_months(month,cap_micros,spent_micros,reserved_micros)
     values($1,15000000,14999999,0)
     on conflict(month) do update set cap_micros=15000000,spent_micros=14999999,reserved_micros=0`,
    [month],
  );
  let calls = 0;
  let refusal;
  const endpoint = new URL(savedEnv.COACH_BASE_URL);
  assert.equal(endpoint.hostname, "127.0.0.1");
  assert.equal(endpoint.protocol, "http:");
  const fake = createServer((_req, res) => {
    calls++;
    if (refusal) {
      res.writeHead(429, { "Content-Type": "application/json" });
      res.end(JSON.stringify(refusal));
      return;
    }
    res.end(JSON.stringify({ choices: [{ message: { content: "{}" } }] }));
  });
  fake.listen(Number(endpoint.port), endpoint.hostname);
  await once(fake, "listening");
  t.after(() => fake.close());
  try {
    const response = await session(user, "coach", {
      revision: plan.revision + 1,
      today: "2026-12-29",
      useModel: true,
    });
    assert.equal(response.status, 429);
    assert.match(await response.text(), /Monthly coaching limit reached.*UTC/);
    assert.equal(calls, 0);

    const grant = await issue(user, [
      "drift:read",
      "plan:read",
      "reviews:read",
      "coaching:read",
    ]);
    const agent = client(grant);
    await agent.initialize();
    const result = await agent.call("check_drift", {
      revision: plan.revision + 1,
      today: "2026-12-29",
    });
    assert.equal(result.isError, true);
    assert.match(result.content[0].text, /Monthly coaching limit reached.*UTC/);
    assert.equal(calls, 0);
    assert.ok(modelUid);

    // Now the local budget has room, but the proxy has reached its cap.
    await db.query("update coach_budget_months set spent_micros=0 where month=$1", [month]);
    const check = () => session(user, "coach", {
      revision: plan.revision + 1,
      today: "2026-12-29",
      useModel: true,
    });
    const total = async () => Number((await db.query(
      "select spent_micros + reserved_micros as total from coach_budget_months where month=$1",
      [month],
    )).rows[0].total);
    refusal = { code: "COACH_LIMIT" };
    const limit = await check();
    assert.equal(limit.status, 429);
    assert.match(await limit.text(), /Monthly coaching limit reached.*UTC/);
    assert.equal(calls, 1);
    assert.equal(await total(), 0);

    refusal = { code: "rate_limit" };
    assert.equal((await check()).status, 503);
    assert.equal(calls, 2);
    assert.ok((await total()) > 0);
  } finally {
    await db.query("delete from users where id=$1", [modelUid]);
  }
});
