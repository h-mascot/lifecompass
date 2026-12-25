import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname } from "node:path";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

const { sessionCookieName } = createRequire(import.meta.url)(
  dirname(process.env.INSIGHTS_MODULE) + "/auth",
);
test("home and API share the production session cookie", () => {
  assert.equal(
    sessionCookieName("https://lifecompass.heraldlab.si"),
    "__Host-lc_session",
  );
  assert.equal(sessionCookieName("http://localhost:3000"), "lc_session");
  assert.equal(sessionCookieName("http://127.0.0.1"), "lc_session");
  const home = readFileSync("src/app/page.tsx", "utf8");
  assert.match(home, /import { sessionCookieName } from ["']@\/lib\/auth["']/);
  assert.match(home, /cookies\(\)\.has\(sessionCookieName\(\)\)/);
});

const base = new URL(process.env.BASE_URL).origin;
const request = (
  path,
  cookie,
  body,
  method = body === undefined ? "GET" : "POST",
  origin = base,
) =>
  fetch(base + "/api/" + path, {
    method,
    headers: { origin, cookie, "content-type": "application/json" },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });

async function success(response) {
  assert.ok(
    response.ok,
    response.status +
      " " +
      response.url +
      (response.ok ? "" : " " + (await response.text())),
  );
  return response;
}

async function signup() {
  const credentials = {
    email: randomUUID() + "@example.test",
    password: randomUUID() + "Aa2!",
  };
  const result = await success(await request("signup", "", credentials));
  const header = result.headers.get("set-cookie");
  for (const pattern of [/HttpOnly/i, /SameSite=Lax/i, /Secure/i])
    assert.match(header, pattern);
  return { cookie: header.split(";")[0], credentials };
}
const read = async (cookie, path = "export") =>
  (await success(await request(path, cookie))).json();

function fixture() {
  const id = randomUUID();
  const stamp = "2020-03-04T03:02:01.123Z";
  const dates = { created_at: stamp, updated_at: stamp };
  const profiles = [
    {
      id,
      email: "legacy@example.test",
      full_name: "Ana O'Brien",
      avatar_url: "https://example.test/photo",
      theme: "calm",
      ...dates,
    },
  ];
  const achievements = [
    {
      id: randomUUID(),
      user_id: id,
      type: "first_journey",
      unlocked_at: stamp,
    },
  ];
  const reflections = [],
    responses = [];
  for (let year = 2021; year <= 2025; year++) {
    for (const [p, period] of ["q1", "mid_year", "year_end"].entries()) {
      const reflection_id = randomUUID();
      const completed = p !== 0;
      const started_at = year + "-0" + (p + 1) + "-01T00:00:00.000Z";
      reflections.push({
        id: reflection_id,
        user_id: id,
        year,
        period,
        period_label: "O'Brien, " + year + " " + period,
        mode: ["quick", "ok", "deep"][p],
        progress: completed ? 100 : 34,
        completed,
        started_at,
        completed_at: completed ? year + "-12-24T01:23:45.000Z" : null,
        upgraded_from: p ? reflections.at(-1).id : null,
        ...dates,
      });
      for (const [question_id, value] of Object.entries({
        commitment: "quartzriver " + year + "\nO'Brien\t😀 \\ test; (a,b)",
        dreams: ["travel", "draw", year.toString()],
        life_areas_past: { work_career: p + 3, finances: year - 2020 },
        calendar: { January: "Snow", February: "晴れ" },
        legacy_number: 0,
      }))
        responses.push({
          id: randomUUID(),
          reflection_id,
          question_id,
          value,
          ...dates,
        });
    }
  }
  return { profiles, reflections, responses, achievements };
}

function sql(data, copy) {
  return Object.entries(data)
    .map(([name, rows]) => {
      const table =
        "public." + name + " (" + Object.keys(rows[0]).join(", ") + ")";
      const values = rows.map((row) =>
        Object.entries(row)
          .map(([field, val]) => {
            if (val === null) return copy ? "\\N" : "NULL";
            if (typeof val === "boolean")
              return copy ? (val ? "t" : "f") : String(val);
            const text = field === "value" ? JSON.stringify(val) : String(val);
            if (copy)
              return text
                .replaceAll("\\", "\\\\")
                .replaceAll("\t", "\\t")
                .replaceAll("\n", "\\n");
            return typeof val === "number"
              ? text
              : "'" + text.replaceAll("'", "''") + "'";
          })
          .join(copy ? "\t" : ", "),
      );
      if (copy)
        return (
          "COPY " + table + " FROM stdin;\n" + values.join("\n") + "\n\\.\n"
        );
      return (
        "INSERT INTO " + table + " VALUES\n(" + values.join("),\n(") + ");\n"
      );
    })
    .join("\n");
}

function local(data) {
  const state = {
    theme: "calm",
    journeys: {},
    reflections: [],
    achievements: data.achievements.map((a) => ({
      id: a.id,
      type: a.type,
      unlockedAt: a.unlocked_at,
    })),
  };
  for (const r of data.reflections) {
    const entry = {
      id: r.id,
      year: r.year,
      mode: r.mode,
      progress: r.progress,
      completed: r.completed,
      startedAt: r.started_at,
      completedAt: r.completed_at,
      responses: Object.fromEntries(
        data.responses
          .filter((a) => a.reflection_id === r.id)
          .map((a) => [
            a.question_id,
            {
              questionId: a.question_id,
              value: a.value,
              updatedAt: a.updated_at,
            },
          ]),
      ),
    };
    if (r.period === "year_end") state.journeys[r.year] = entry;
    else
      state.reflections.push({
        ...entry,
        period: r.period,
        periodLabel: r.period_label,
        upgradedFrom: r.upgraded_from,
      });
  }
  return { state, version: 0 };
}

function checkFields(input, actual, isLocal) {
  assert.equal(actual.schemaVersion, 1);
  for (const [table, rows] of Object.entries(input)) {
    assert.equal(actual[table].length, rows.length, table);
    for (const row of rows) {
      const result = actual[table].find(
        (record) =>
          table === "profiles" ||
          (table === "responses"
            ? record.reflection_id === row.reflection_id &&
              record.question_id === row.question_id
            : record.id === row.id),
      );
      assert.ok(result, table + " " + row.id);
      for (const [key, value] of Object.entries(row)) {
        if (key === "user_id" || (table === "profiles" && key === "id"))
          continue;
        if (isLocal) {
          if (table === "profiles" && key !== "theme") continue;
          if (
            key === "created_at" ||
            (table === "responses" ? key === "id" : key === "updated_at")
          )
            continue;
          if (
            row.period === "year_end" &&
            ["period_label", "upgraded_from"].includes(key)
          )
            continue;
        }
        const field = result[key];
        if (key.endsWith("_at") && value !== null)
          assert.equal(new Date(field).toISOString(), value, table + "." + key);
        else assert.deepEqual(field, value, table + "." + key);
      }
    }
  }
}

for (const kind of ["Supabase JSON", "INSERT", "COPY", "Zustand"]) {
  test(
    kind +
      " • 5 years × 3 periods, duplicate replay and clean native restoration",
    async () => {
      const data = fixture();
      const input =
        kind === "Zustand"
          ? local(data)
          : kind === "Supabase JSON"
            ? data
            : sql(data, kind === "COPY");
      const { cookie } = await signup();
      await success(await request("import", cookie, input));
      const snapshot = await read(cookie);
      checkFields(data, snapshot, kind === "Zustand");
      const replay = await success(await request("import", cookie, input));
      const summary = await replay.json();
      assert.equal(summary.inserted, 0);
      assert.equal(summary.conflicts, Object.values(data).flat().length);
      assert.deepEqual(await read(cookie), snapshot);
      const other = await signup();
      await success(await request("import", other.cookie, snapshot));
      assert.deepEqual(await read(other.cookie), snapshot);
    },
  );
}

test("private routes require a session and validate mutation origin", async () => {
  const { cookie } = await signup();
  for (const [path, method] of [
    ["journal", "GET"],
    ["export", "GET"],
    ["search?q=test", "GET"],
    ["save", "POST"],
    ["import", "POST"],
    ["upgrade", "POST"],
    ["reflections", "DELETE"],
    ["reflections", "POST"],
    ["logout", "POST"],
  ]) {
    const body = method === "GET" ? undefined : {};
    assert.equal((await request(path, "", body, method)).status, 401, path);
    if (body)
      assert.equal(
        (await request(path, cookie, body, method, "https://elsewhere.test"))
          .status,
        403,
        path,
      );
  }
});

test("same email login rotates the session, logout revokes it", async () => {
  const { cookie, credentials } = await signup();
  assert.equal(
    (await request("login", "", { ...credentials, password: randomUUID() }))
      .status,
    401,
  );
  const login = await success(await request("login", cookie, credentials));
  const rotated = login.headers.get("set-cookie").split(";")[0];
  assert.notEqual(rotated, cookie);
  assert.equal((await request("journal", cookie)).status, 401);
  await success(await request("logout", rotated, {}));
  assert.equal((await request("journal", rotated)).status, 401);
});

test("tenant queries, imports, edits, upgrades and deletes never cross accounts", async () => {
  const a = await signup(),
    b = await signup();
  const data = fixture();
  await success(await request("import", b.cookie, data));
  const original = await read(b.cookie);
  const id = data.reflections[0].id;
  const owner = data.profiles[0].id;
  for (const path of ["journal", "export"]) {
    const empty = await read(
      a.cookie,
      path + "?user_id=" + owner + "&id=" + id,
    );
    for (const table of ["reflections", "responses", "achievements"])
      assert.deepEqual(empty[table], []);
    assert.ok(!JSON.stringify(empty).includes(data.profiles[0].email));
  }
  const query = "search?q=quartzriver&year=2021&period=q1&mode=quick";
  assert.equal((await read(b.cookie, query)).length, 1);
  assert.deepEqual(await read(a.cookie, query + "&user_id=" + owner), []);
  for (const [path, method] of [
    ["save", "POST"],
    ["upgrade", "POST"],
    ["reflections", "DELETE"],
  ]) {
    const response = await request(
      path,
      a.cookie,
      {
        id,
        user_id: owner,
        question_id: "commitment",
        value: "changed",
        mode: "ok",
      },
      method,
    );
    assert.ok(
      [403, 404].includes(response.status),
      path + " " + response.status,
    );
  }
  data.responses[0].value = "mine";
  await success(await request("import", a.cookie, data));
  assert.equal(
    (await read(a.cookie)).responses.find((r) => r.id === data.responses[0].id)
      .value,
    "mine",
  );
  assert.deepEqual(await read(b.cookie), original);
});

test("mixed-owner and invalid late rows leave the complete journal unchanged", async () => {
  const { cookie } = await signup();
  const initial = await read(cookie);
  const mixed = fixture();
  mixed.achievements[0].user_id = randomUUID();
  const invalid = fixture();
  invalid.reflections.at(-1).progress = 101;
  for (const input of [mixed, invalid]) {
    const result = await request("import", cookie, input);
    assert.ok(
      result.status >= 400 && result.status < 500,
      "expected client error, got " + result.status,
    );
    assert.deepEqual(await read(cookie), initial);
  }
});

test("magic links are private, expiring and atomic under concurrent consumption", async () => {
  const { credentials, cookie } = await signup();
  const message = async (email) =>
    (await success(await request("magic", "", { email }))).json();
  const started = performance.now();
  assert.deepEqual(
    await message(credentials.email),
    await message("none@example.test"),
  );
  const { Client } = await import("pg");
  const { createHash } = await import("node:crypto");
  const db = new Client({ connectionString: process.env.DATABASE_URL });
  await db.connect();
  try {
    assert.ok(
      performance.now() - started < 2000,
      "response waited for delivery",
    );
    const tokens = async () =>
      (
        await db.query(
          "select token_hash from magic_link_tokens join users on users.id=user_id where email=$1",
          [credentials.email],
        )
      ).rows;
    const first = await tokens();
    assert.equal(first.length, 1);
    await message(credentials.email);
    assert.deepEqual(await tokens(), first);
    await db.query("update auth_limits set expires_at=now() where bucket=$1", [
      createHash("sha256")
        .update("cooldown:" + credentials.email)
        .digest("hex"),
    ]);
    await message(credentials.email);
    const replaced = await tokens();
    assert.equal(replaced.length, 1);
    assert.notDeepEqual(replaced, first);
    await db.query("delete from magic_link_tokens where token_hash=$1", [
      replaced[0].token_hash,
    ]);
    const issue = async (minutes) => {
      const token = randomUUID();
      await db.query(
        "insert into magic_link_tokens(user_id,token_hash,expires_at) select id,$2,now()+make_interval(mins=>$3) from users where email=$1",
        [
          credentials.email,
          createHash("sha256").update(token).digest("hex"),
          minutes,
        ],
      );
      return token;
    };
    const consume = (token) => request("consume", "", { token });
    assert.equal((await consume(await issue(-1))).status, 401);
    const token = await issue(10);
    const responses = await Promise.all([consume(token), consume(token)]);
    assert.deepEqual(responses.map((r) => r.status).sort(), [200, 401]);
    const session = responses
      .find((r) => r.ok)
      .headers.get("set-cookie")
      .split(";")[0];
    assert.deepEqual(await read(session), await read(cookie));
  } finally {
    await db.end();
  }
});

test("secure response headers, draft precedence and long-range recall data", async () => {
  const { cookie } = await signup();
  const r = await request("journal", cookie);
  for (const [name, value] of Object.entries({
    "x-content-type-options": "nosniff",
    "x-frame-options": "DENY",
    "referrer-policy": "strict-origin-when-cross-origin",
  }))
    assert.equal(r.headers.get(name), value);
  const entry = {
    id: "draft",
    year: 2038,
    period: "q1",
    mode: "ok",
    responses: {
      dreams: { value: ["old"] },
      word_of_year: { value: "precise" },
    },
  };
  const state = {
    reflections: [entry],
    currentReflection: entry,
    currentYear: 2038,
    mode: "ok",
    responses: { dreams: { value: ["new"] } },
  };
  await success(
    await request("import", cookie, {
      "lifecompass-storage": JSON.stringify({ state }),
    }),
  );
  const data = await read(cookie);
  assert.equal(data.reflections.length, 1);
  assert.deepEqual(
    data.responses.map((a) => a.value),
    [["new"], "precise"],
  );
});
test("upgrade applies draft to successor only and blank structured answers do not count", async () => {
  const { cookie } = await signup();
  const write = async (path, body) =>
    (await success(await request(path, cookie, body))).json();
  const { id } = await write("reflections", {
    year: 2024,
    mode: "quick",
    period: "mid_year",
  });
  await write("save", {
    id,
    answers: { dreams: ["   "], word_of_year: "old" },
    completed: true,
  });
  const next = await write("upgrade", {
    id,
    mode: "ok",
    answers: { word_of_year: "new" },
  });
  const deep = await write("upgrade", {
    id: next.id,
    mode: "deep",
    answers: { calendar: { January: "" }, word_of_year: "" },
  });
  const data = await read(cookie);
  const word = (key) =>
    data.responses.find(
      (a) => a.reflection_id === key && a.question_id === "word_of_year",
    ).value;
  assert.equal(word(id), "old");
  assert.equal(word(next.id), "new");
  const last = data.reflections.find((r) => r.id === deep.id);
  assert.equal(last.progress, 0);
  assert.equal(last.upgraded_from, next.id);
});

test("full Supabase dump isolates unrelated data and decodes typed literals", async () => {
  const data = fixture();
  const { profiles, reflections, ...rest } = data;
  const input =
    String.raw`
CREATE TABLE audit$old$archive (id integer);
CREATE TABLE public."owner's ""notes"" $$" (id integer);
COPY auth.users (encrypted_password) FROM stdin;
$2a$10$abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0
\.
COPY auth.audit_log_entries (payload) FROM stdin;
{"message":"INSERT INTO profiles VALUES (1); /* $$"}
\.
COPY storage.objects (name) FROM stdin;
it's /* a file
\.
INSERT INTO auth.audit_log_entries VALUES ('it''s /* $$', E'can\'t INSERT INTO profiles');
` +
    sql({ profiles, reflections }, false)
      .replace(
        "'Ana O''Brien'",
        String.raw`E'Caf\u00e9 \U0001F600'::character varying`,
      )
      .replace("'2020-03-04T03:02:01.123Z'", "$&::timestamp with time zone")
      .replace(", 34,", ", 34::double precision,") +
    sql(rest, true) +
    "COPY auth.users (encrypted_password) FROM stdin;\n$2a$10$anotherhash\n\\.\n";
  profiles[0].full_name = "Café 😀";
  const { cookie } = await signup();
  await success(await request("import", cookie, input));
  checkFields(data, await read(cookie), false);
});

test("explicit JSON nulls use stable defaults on replay", async () => {
  const data = fixture();
  const entry = data.reflections[2];
  entry.period = null;
  const answer = data.responses.find((r) => r.reflection_id === entry.id);
  answer.id = data.achievements[0].id = null;
  const { cookie } = await signup();
  await success(await request("import", cookie, data));
  const snapshot = await read(cookie);
  assert.equal(
    snapshot.reflections.find((r) => r.id === entry.id).period,
    "year_end",
  );
  assert.ok(
    snapshot.responses.find(
      (r) =>
        r.reflection_id === entry.id && r.question_id === answer.question_id,
    ).id,
  );
  assert.ok(snapshot.achievements[0].id);
  await success(await request("import", cookie, data));
  assert.deepEqual(await read(cookie), snapshot);
});

test("search finds textarea words after newline, tab and carriage return", async () => {
  const data = fixture();
  data.responses[0].value = "first\nO'Brien\tmoonstone\rriverbend";
  const { cookie } = await signup();
  await success(await request("import", cookie, data));
  for (const word of ["O'Brien", "moonstone", "riverbend"]) {
    const hits = await read(
      cookie,
      "search?q=" +
        encodeURIComponent(word) +
        "&year=2021&period=q1&mode=quick",
    );
    assert.equal(hits.length, 1, word);
  }
});

test("production headers and streaming limits", async () => {
  const { headers } = await fetch(base + "/auth");
  assert.equal(headers.get("x-powered-by"), null);
  assert.match(headers.get("strict-transport-security"), /max-age=63072000/);
  const policy = headers.get("content-security-policy");
  for (const directive of [
    "object-src 'none'",
    "frame-ancestors 'none'",
    "base-uri 'none'",
    "form-action 'self'",
    "'nonce-",
  ])
    assert.ok(policy.includes(directive), policy);
  const { cookie } = await signup();
  assert.ok(cookie.startsWith(sessionCookieName(base) + "="));
  for (const [action, size] of [
    ["login", 16384],
    ["save", 524288],
    ["upgrade", 524288],
    ["import", 5242880],
  ]) {
    const response = await fetch(base + "/api/" + action, {
      method: "POST",
      headers: { origin: base, cookie },
      duplex: "half",
      body: (async function* () {
        yield "a".repeat(size);
        yield "b";
      })(),
    });
    assert.equal(response.status, 413, action);
  }
  const { id } = await (
    await success(
      await request("reflections", cookie, {
        year: 2025,
        mode: "quick",
        period: "q1",
      }),
    )
  ).json();
  for (const answers of ["bad", [], null])
    assert.equal((await request("save", cookie, { id, answers })).status, 400);
  await success(
    await request("upgrade", cookie, {
      id,
      mode: "ok",
      answers: { dreams: "x".repeat(20000) },
    }),
  );
});

test("password upgrade, idle expiry, pruning and auth limits", async () => {
  const { Client } = await import("pg");
  const { scryptSync, randomBytes } = await import("node:crypto");
  const db = new Client({ connectionString: process.env.DATABASE_URL });
  await db.connect();
  try {
    const { cookie, credentials } = await signup();
    const { email, password } = credentials;
    const { id, password_hash } = (
      await db.query("select * from users where email=$1", [email])
    ).rows[0];
    const format = /^scrypt\$65536\$8\$2\$[a-f0-9]{64}\$[a-f0-9]{128}$/;
    assert.match(password_hash, format);
    await db.query(
      "update sessions set last_seen_at=now()-interval '8 days' where user_id=$1",
      [id],
    );
    assert.equal((await request("journal", cookie)).status, 401);
    const salt = randomBytes(32).toString("hex");
    await db.query("update users set password_hash=$2 where id=$1", [
      id,
      salt + ":" + scryptSync(password, salt, 64).toString("hex"),
    ]);
    await success(await request("login", "", credentials));
    assert.match(
      (await db.query("select password_hash from users where id=$1", [id]))
        .rows[0].password_hash,
      format,
    );
    assert.equal(
      (await db.query("select * from sessions where user_id=$1", [id]))
        .rowCount,
      1,
    );
    const old =
      "scrypt$16384$8$1$" +
      salt +
      "$" +
      scryptSync(password, salt, 64).toString("hex");
    await db.query("update users set password_hash=$2 where id=$1", [id, old]);
    await success(await request("login", "", credentials));
    assert.match(
      (await db.query("select password_hash from users where id=$1", [id]))
        .rows[0].password_hash,
      format,
    );
    const duplicate = await request("signup", "", credentials);
    assert.equal(duplicate.status, 400);
    assert.equal(duplicate.headers.get("set-cookie"), null);
    for (let i = 0; i < 5; i++)
      await success(await request("magic", "", { email }));
    assert.equal(
      (await request("magic", "", { email: email.toUpperCase() })).status,
      429,
    );
    for (let i = 0; i <= 40; i++) {
      const r = await fetch(base + "/api/login", {
        method: "POST",
        headers: { origin: base, "x-real-ip": "192.0.2.5" },
        body: "{}",
      });
      assert.equal(r.status, i === 40 ? 429 : 400);
    }
  } finally {
    await db.end();
  }
});

test("invalid session is rejected before reading an oversized write", async () => {
  const response = await request(
    "save",
    sessionCookieName(base) + "=dummy",
    "x".repeat(524289),
  );
  assert.equal(response.status, 401);
});
