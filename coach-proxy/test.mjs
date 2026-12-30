import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

const { Miniflare, Response } = createRequire(import.meta.url)("miniflare");
const source = await readFile(new URL("./worker.mjs", import.meta.url), "utf8");
const endpoint = "https://proxy.test/v1/chat/completions";
const body = {
  model: "gpt-6.2-sol",
  messages: [
    { role: "system", content: "Return JSON." },
    {
      role: "user",
      content: JSON.stringify({ note: "A synthetic café.\n🌲" }),
    },
  ],
  max_completion_tokens: 4096,
  reasoning_effort: "medium",
  verbosity: "low",
  response_format: { type: "json_object" },
  service_tier: "default",
  store: false,
};
const hold =
  Math.ceil(
    (Buffer.byteLength(JSON.stringify(body)) + 2048) * 2.5,
  ) + 40960;
const scoring = 1741231;
const cap = 15000000;
const known = {
  usage: { prompt_tokens: 11, completion_tokens: 3 },
  choices: [],
};

// Only the local harness can set the clock, inspect SQLite or simulate an outage.
// The deployed entry point and Durable Object have no such routes or bindings.
const harness = `
import worker, { CoachLedger } from "./worker.mjs";
export default worker;
const RealDate = Date;
let now = "2026-12-31T23:59:59Z";
globalThis.Date = class extends RealDate {
  constructor(...args) { super(...(args.length ? args : [now])); }
};
export class Fixture extends CoachLedger {
  async fetch(req) {
    if (req.url !== "https://fixture.test/") return super.fetch(req);
    const { time, query, args } = await req.json();
    if (time) now = time;
    return Response.json(this.storage.sql.exec(query, ...args).toArray());
  }
}`;

async function fixture(t, upstream = () => Response.json(known), persist) {
  const calls = [];
  const mf = new Miniflare({
    host: "127.0.0.1",
    port: 0,
    compatibilityDate: "2025-05-23",
    modules: [
      { type: "ESModule", path: "fixture.mjs", contents: harness },
      { type: "ESModule", path: "worker.mjs", contents: source },
    ],
    bindings: {
      PROXY_TOKEN_SHA256: createHash("sha256")
        .update("synthetic")
        .digest("hex"),
      OPENAI_API_KEY: "fake-upstream",
    },
    durableObjects: { LEDGER: { className: "Fixture", useSQLite: true } },
    durableObjectsPersist: persist,
    outboundService: async (req) => {
      calls.push({
        url: req.url,
        headers: req.headers,
        body: await req.json(),
      });
      return upstream();
    },
  });
  let closing;
  const close = () => (closing ??= mf.dispose());
  t.after(close);
  const ns = await mf.getDurableObjectNamespace("LEDGER");
  const stub = ns.get(ns.idFromName("global"));
  async function sql(query, args = [], time) {
    const res = await stub.fetch("https://fixture.test/", {
      method: "POST",
      body: JSON.stringify({ query, args, time }),
    });
    return res.json();
  }
  function send(
    input = body,
    authorization = "Bearer synthetic",
    url = endpoint,
  ) {
    return mf.dispatchFetch(url, {
      method: "POST",
      headers: {
        authorization,
        "X-Client": "omit",
        "Content-Type": "application/json",
      },
      body: typeof input === "string" ? input : JSON.stringify(input),
    });
  }
  return {
    calls,
    mf,
    close,
    sql,
    send,
    totals: (time) => sql("SELECT * FROM months ORDER BY month", [], time),
  };
}

test("authenticate first, reject unrelated routes, extra fields, oversized or non-text input", async (t) => {
  const f = await fixture(t);
  for (const auth of ["", "Bearer wrong", "Basic synthetic"])
    assert.equal((await f.send("{", auth)).status, 401);
  assert.equal((await f.mf.dispatchFetch(endpoint)).status, 404);
  for (const suffix of ["/reset", "?model=other"])
    assert.equal(
      (await f.send(body, undefined, endpoint + suffix)).status,
      404,
    );
  for (const fields of [
    { tools: [] },
    { n: 2 },
    { stream: true },
    { model: "other" },
    { max_completion_tokens: 8193 },
    { max_completion_tokens: 0.1 },
    { reasoning_effort: "high" },
    { verbosity: "high" },
    { store: true },
    { service_tier: "priority" },
    { response_format: { type: "json_object", extra: 1 } },
    ...[
      { content: [] },
      { name: "extra" },
      { role: "tool" },
      { content: "x".repeat(131072) },
    ].map((fields) => ({
      messages: [body.messages[0], { ...body.messages[1], ...fields }],
    })),
  ])
    assert.equal((await f.send({ ...body, ...fields })).status, 400);
  assert.equal((await f.send("{")).status, 400);
  assert.equal(f.calls.length, 0);
  assert.deepEqual(await f.totals(), []);
});

test("reject explicit client n=1 with no upstream call or ledger charge", async (t) => {
  const f = await fixture(t);
  assert.equal((await f.send({ ...body, n: 1 })).status, 400);
  assert.equal(f.calls.length, 0);
  assert.deepEqual(await f.totals(), []);
});

test("forward only scored values, settle exact usage against December scoring once", async (t) => {
  const f = await fixture(t);
  for (let i = 1; i <= 2; i++) {
    const res = await f.send();
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), known);
    assert.deepEqual(await f.totals(), [
      { month: "2026-12", micros: scoring + i * 58 },
    ]);
  }
  const call = f.calls[0];
  assert.equal(call.url, "https://api.openai.com/v1/chat/completions");
  assert.deepEqual(call.body, body);
  assert.equal(call.headers.get("Authorization"), "Bearer fake-upstream");
  assert.equal(call.headers.has("X-Client"), false);
});

test("one remaining reservation is atomic across concurrent calls and persists after restart", async (t) => {
  const path = await mkdtemp(join(tmpdir(), "coach-ledger-"));
  try {
    const f = await fixture(t, () => Response.json({}), path);
    await f.sql("INSERT INTO months VALUES ('2026-12', ?)", [cap - hold]);
    const responses = await Promise.all([f.send(), f.send()]);
    assert.deepEqual(responses.map((r) => r.status).sort(), [200, 429]);
    assert.deepEqual(await responses.find((r) => r.status === 429).json(), {
      code: "COACH_LIMIT",
    });
    assert.equal(f.calls.length, 1);
    assert.deepEqual(await f.totals(), [{ month: "2026-12", micros: cap }]);
    await f.close();
    const next = await fixture(t, undefined, path);
    assert.equal((await next.send()).status, 429);
    assert.equal(next.calls.length, 0);
    await next.close();
  } finally {
    await rm(path, { recursive: true, force: true });
  }
});

test("two in-flight debits are visible before replies and settle in the dispatch month", async (t) => {
  const waiting = Promise.withResolvers();
  const ready = Promise.withResolvers();
  const f = await fixture(t, async () => {
    if (f.calls.length === 2) ready.resolve();
    await waiting.promise;
    return Response.json(known);
  });
  const pending = Promise.all([f.send(), f.send()]);
  try {
    await Promise.race([
      ready.promise,
      pending.then(() => assert.fail("dispatch failed")),
    ]);
    assert.deepEqual(await f.totals("2027-01-01T00:00:00Z"), [
      { month: "2026-12", micros: scoring + 2 * hold },
    ]);
    assert.equal((await f.send()).status, 503);
  } finally {
    waiting.resolve();
  }
  assert.deepEqual(
    (await pending).map((r) => r.status),
    [200, 200],
  );
  assert.equal((await f.send()).status, 200);
  assert.deepEqual(await f.totals(), [
    { month: "2026-12", micros: scoring + 116 },
    { month: "2027-01", micros: 58 },
  ]);
});

test("unknown usage, upstream errors and redirects keep the full debit and never relay a refusal", async (t) => {
  const replies = [
    Response.json({ usage: { prompt_tokens: 3, completion_tokens: -1 } }),
    Response.json({ code: "COACH_LIMIT" }, { status: 429 }),
    Response.redirect("https://other.test/"),
    new Response("invalid"),
    new Response(null, { status: 500 }),
  ];
  const f = await fixture(t, () => replies.shift());
  for (let i = 1; i <= 5; i++) {
    const r = await f.send();
    if (i > 1) assert.ok([502, 503].includes(r.status));
    assert.equal(f.calls.length, i);
    assert.deepEqual(await f.totals(), [
      { month: "2026-12", micros: scoring + i * hold },
    ]);
  }
});

test("ledger failure prevents dispatch or retains the committed debit", async (t) => {
  const f = await fixture(t);
  await f.sql(
    "CREATE TRIGGER fail BEFORE UPDATE ON months WHEN NEW.micros < OLD.micros BEGIN SELECT RAISE(ABORT, 'fixture'); END",
  );
  assert.equal((await f.send()).status, 503);
  assert.deepEqual(await f.totals(), [
    { month: "2026-12", micros: scoring + hold },
  ]);
  await f.sql(
    "CREATE TRIGGER refuse BEFORE UPDATE ON months BEGIN SELECT RAISE(ABORT, 'fixture'); END",
  );
  assert.equal((await f.send()).status, 503);
  assert.equal(f.calls.length, 1);
});
