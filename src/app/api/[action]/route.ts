import {
  reviewData,
  savePerformance,
  prepareBuiltIn,
  changeSource,
  supplyEvidence,
} from "@/lib/agent/assessments";
import { putContext } from "@/lib/agent/context";
import { NextRequest, NextResponse } from "next/server";
import {
  readPlan,
  visibleHistory,
  requireCoach,
  changePlan,
  restorePlan,
  date,
  proposed,
} from "@/lib/planning";
import { coachInput, requireResult } from "@/lib/agent/plan-tools";
import { type Analysis } from "@/lib/plan";
import { configuredFor, evaluate } from "@/lib/coach/model.mjs";
import { isIP } from "node:net";
import {
  allow,
  currentPrefix,
  sessionCookieName,
  limit,
  prune,
  hashPassword,
  verify,
  transaction,
  random,
  digest,
} from "@/lib/auth";
import { normalize } from "@/lib/import";
import { readBody } from "@/lib/body";
import { changeToken, settings } from "@/lib/agent/settings";
import { coachingRecords } from "@/lib/agent/coaching";
import { budgetStatus } from "@/lib/coach/budget.mjs";
import { Failure, pool, journal } from "@/lib/database";
import { markdown } from "@/lib/export";
import type { Journal } from "@/lib/journal";
import type { PoolClient } from "pg";

export const dynamic = "force-dynamic";
export const maxDuration = 60;
const cookie = sessionCookieName();
const cookieOptions = {
  httpOnly: true,
  secure: process.env.NODE_ENV === "production" || cookie.startsWith("__Host-"),
  sameSite: "lax" as const,
  path: "/",
};
const origin = () =>
  process.env.APP_ORIGIN ||
  (process.env.NODE_ENV === "production"
    ? "https://lifecompass.heraldlab.si"
    : "http://localhost:3000");
const json = (v: unknown, status = 200) =>
  NextResponse.json(v, {
    status,
    headers: { "Cache-Control": "private, no-store" },
  });
async function login(
  action: string,
  req: NextRequest,
  old: string,
  raw: string,
) {
  const ip = req.headers.get("x-real-ip") || "";
  await limit(action + ":ip:" + (isIP(ip) ? ip : "shared"), 40);
  const body = JSON.parse(raw);
  await prune();
  if (action === "consume") {
    const hash = digest(String(body.token));
    const email = (
      await pool().query(
        "select email from users join magic_link_tokens on users.id=user_id where token_hash=$1",
        [hash],
      )
    ).rows[0]?.email;
    if (email) await limit("consume:email:" + email, 5);
    return transaction(async (db) => {
      const uid = (
        await db.query(
          "delete from magic_link_tokens where token_hash=$1 and expires_at>now() returning user_id",
          [hash],
        )
      ).rows[0]?.user_id;
      if (!uid) throw new Failure(401, "Invalid or expired link");
      return session(db, uid, old);
    });
  }
  const email = String(body.email || "")
    .trim()
    .toLowerCase();
  if (email.length > 254 || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email))
    throw new Failure(400, "Check your email address");
  await limit(action + ":email:" + email, 5);
  if (action === "magic") {
    const key = process.env.RESEND_API_KEY,
      from = process.env.MAIL_FROM;
    if (!key || !from)
      return json({
        message: "Email delivery is unavailable. Use your password.",
      });
    const token = random();
    if (await allow("cooldown:" + email, 1, 60)) {
      // pool.query resolves after the implicit transaction commits and releases its client.
      const result = await pool().query(
        `insert into magic_link_tokens(user_id,token_hash,expires_at)
 select id,$2,now()+interval '15 minutes' from users where email=$1
 on conflict(user_id) do update set token_hash=excluded.token_hash,expires_at=excluded.expires_at`,
        [email, digest(token)],
      );
      if (result.rowCount)
        void fetch("https://api.resend.com/emails", {
          method: "POST",
          headers: {
            Authorization: "Bearer " + key,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            from,
            to: [email],
            subject: "Life Compass sign-in",
            text:
              "Sign in within 15 minutes: " + origin() + "/auth#token=" + token,
          }),
          signal: AbortSignal.timeout(5000),
        })
          .then((r) => {
            if (!r.ok) console.error("Magic delivery failed");
          })
          .catch(() => console.error("Magic delivery failed"));
    }
    return json({
      message:
        "If registered, check your email for a link valid for 15 minutes.",
    });
  }
  const password = body.password;
  if (
    typeof password !== "string" ||
    password.length < 8 ||
    password.length > 1024
  )
    throw new Failure(400, "Use 8 to 1024 characters");
  if (action === "signup") {
    const hash = await hashPassword(password);
    return transaction(async (db) => {
      const uid = (
        await db.query(
          "insert into users(email,password_hash) values($1,$2) on conflict(email) do nothing returning id",
          [email, hash],
        )
      ).rows[0]?.id;
      if (!uid)
        throw new Failure(400, "Unable to create account. Try signing in.");
      await db.query("insert into profiles(user_id,email) values($1,$2)", [
        uid,
        email,
      ]);
      return session(db, uid, old);
    });
  }
  const account = (
    await pool().query("select id,password_hash from users where email=$1", [
      email,
    ])
  ).rows[0];
  if (!(await verify(password, account?.password_hash ?? "")) || !account)
    throw new Failure(401, "Check your sign-in details");
  const upgraded = !account.password_hash.startsWith(currentPrefix)
    ? await hashPassword(password)
    : null;
  return transaction(async (db) => {
    const current = await db.query(
      "select id from users where id=$1 and password_hash=$2 for update",
      [account.id, account.password_hash],
    );
    if (!current.rowCount) throw new Failure(401, "Check your sign-in details");
    if (upgraded)
      await db.query("update users set password_hash=$2 where id=$1", [
        account.id,
        upgraded,
      ]);
    return session(db, account.id, old);
  });
}
async function session(db: PoolClient, uid: string, old: string) {
  const token = random();
  await db.query("delete from sessions where token_hash=$1", [old]);
  await db.query(
    "insert into sessions(user_id,token_hash,expires_at) values($1,$2,now()+interval '30 days')",
    [uid, digest(token)],
  );
  const response = json({ ok: true });
  response.cookies.set(cookie, token, { ...cookieOptions, maxAge: 2592000 });
  return response;
}
async function audit(db: PoolClient, uid: string, action: string) {
  await db.query("insert into owner_activity(user_id,action) values($1,$2)", [
    uid,
    action,
  ]);
}
async function handle(
  db: PoolClient,
  req: NextRequest,
  action: string,
  uid: string,
  token: string,
  raw: string,
) {
  const api = journal(db, uid);
  if (req.method === "GET") {
    if (action === "review-data") return json(await reviewData(db, uid));
    if (action === "coaching-records")
      return json(await coachingRecords(db, uid));
    if (action === "plan") return json(await readPlan(db, uid));
    if (action === "agent-tokens") return json(await settings(db, uid));
    if (action === "search")
      return json(await api.search(req.nextUrl.searchParams));
    if (action === "journal" || action === "export") {
      const data = await api.read();
      if (action === "journal") return json(data);
      data.coaching_records = await coachingRecords(db, uid);
      data.agent_review = await reviewData(db, uid);
      const { plan } = await readPlan(db, uid);
      data.answer_history = (
        await db.query(
          `select reflection_id, question_id, previous_value, token_id, replaced_at
           from agent_answer_history where user_id=$1 order by id`,
          [uid],
        )
      ).rows;
      data.value_history = (
        await db.query(
          `select kind, item_key, previous_value, token_id, replaced_at
           from agent_value_history where user_id=$1 order by id`,
          [uid],
        )
      ).rows.map(visibleHistory);
      const md = req.nextUrl.searchParams.get("format") === "md";
      return new NextResponse(
        md
          ? markdown(data as unknown as Journal, plan)
          : JSON.stringify({ ...data, compass: { version: 2, plan } }, null, 2),
        {
          headers: {
            "Cache-Control": "private, no-store",
            "Content-Type": md
              ? "text/markdown; charset=utf-8"
              : "application/json",
            "Content-Disposition":
              'attachment; filename="life-compass.' +
              (md ? "md" : "json") +
              '"',
          },
        },
      );
    }
  } else if (req.method === "POST") {
    if (action === "rating-context")
      return json({ status: await putContext(db, uid, JSON.parse(raw)) });
    if (action === "review-sources")
      return json(await changeSource(db, uid, JSON.parse(raw)));
    if (action === "review-evidence")
      return json(await supplyEvidence(db, uid, JSON.parse(raw)));
    if (action === "agent-review")
      return json(await savePerformance(db, uid, JSON.parse(raw)));
    if (action === "plan")
      return json(await changePlan(db, uid, JSON.parse(raw)));
    if (action === "agent-tokens" || action === "revoke-agent-token")
      return json(await changeToken(db, uid, action, JSON.parse(raw)));
    if (action === "logout") {
      await db.query(
        "delete from sessions where user_id=$1 and token_hash=$2",
        [uid, token],
      );
      const response = json({ ok: true });
      response.cookies.set(cookie, "", { ...cookieOptions, maxAge: 0 });
      return response;
    }
    if (["save", "upgrade", "reflections"].includes(action)) {
      const body = JSON.parse(raw);
      if (action === "reflections") body.resume = true;
      const result = await api.write(action, body);
      if (result.reused) return json(result);
      if (body.contexts !== undefined) {
        if (
          !["save", "upgrade"].includes(action) ||
          !Array.isArray(body.contexts)
        )
          throw new Failure(400, "Invalid context");
        const entry = (
          await db.query(
            "select year from reflections where user_id=$1 and id=$2 for update",
            [uid, body.id],
          )
        ).rows[0];
        if (!entry) throw new Failure(404, "Review unavailable");
        for (const item of body.contexts)
          await putContext(db, uid, { ...item, year: entry.year });
      }
      return json(result);
    }
  } else if (req.method === "DELETE" && action === "reflections")
    return json(await api.write("delete", JSON.parse(raw)));
  throw new Failure(404, "Unknown endpoint");
}
// Inference runs outside a transaction. Revalidate the initiating session
// and serialize the final write or response with logout.
async function requireSession(db: PoolClient, uid: string, hash: string) {
  const current = await db.query(
    `select 1 from sessions where user_id=$1 and token_hash=$2
      and expires_at>clock_timestamp()
      and last_seen_at>clock_timestamp()-interval '7 days' for share`,
    [uid, hash],
  );
  if (!current.rowCount) throw new Failure(401, "Sign in to continue");
}

async function route(
  req: NextRequest,
  { params }: { params: { action: string } },
) {
  if (req.method !== "GET" && req.headers.get("origin") !== origin())
    return json({ error: "Invalid origin" }, 403);
  try {
    const action = params.action;
    const token = req.cookies.get(cookie)?.value;
    const auth =
      req.method === "POST" &&
      ["signup", "login", "magic", "consume"].includes(action);
    if (!auth && !token) throw new Failure(401, "Sign in to continue");
    const hash = digest(token || "");
    if (auth)
      return await login(action, req, hash, await readBody(req, action));
    const uid = (
      await pool().query(
        `update sessions set last_seen_at=now() where token_hash=$1 and expires_at>now() and last_seen_at>now()-interval '7 days' returning user_id`,
        [hash],
      )
    ).rows[0]?.user_id;
    if (!uid) throw new Failure(401, "Sign in to continue");
    if (req.method === "GET" && action === "coach-budget")
      return json(configuredFor(uid) ? await budgetStatus(uid) : null);
    const raw = await readBody(req, action);
    if (req.method === "POST" && action === "run-assessment") {
      const infer = await transaction((db) =>
        prepareBuiltIn(db, uid, JSON.parse(raw)),
      );
      const save = await infer();
      return await transaction(async (db) => {
        await requireSession(db, uid, hash);
        const assessment = await save(db);
        await audit(db, uid, action);
        return json(assessment);
      });
    }
    if (req.method === "POST" && action === "coach") {
      const body = JSON.parse(raw);
      const today = date(body.today);
      const proposal =
        body.proposal === undefined ? null : proposed(body.proposal);
      await limit("coach:" + uid, 40);
      // Browser checks append a new record. Read the latest plan for the
      // analysis and append to the latest locked plan after inference.
      const append = body.append === true;
      const { state, history } = await transaction(
        (db) => coachInput(db, uid, append ? null : body.revision, today),
        true,
      );
      // Never hold a database client while the optional inference request runs.
      if (append && body.useModel !== true)
        throw new Failure(403, "Model coaching is off for this request.");
      const analysis: Analysis = requireResult(
        await evaluate(
          { ...history, proposals: proposal ? [proposal] : [] },
          { uid, optIn: state.optIn },
        ),
      );
      return await transaction(async (db) => {
        await requireSession(db, uid, hash);
        if (!proposal) {
          const current = await readPlan(db, uid, true);
          requireCoach(current);
          return json({ analysis, state: current });
        }
        // changePlan rechecks consent under the plan lock before appending.
        const updated = await changePlan(
          db,
          uid,
          append
            ? { kind: "proposal", expected: null }
            : { kind: "proposal", revision: body.revision },
          { ...analysis.result.alignment[0], date: today, text: proposal.text },
        );
        await audit(db, uid, action);
        return json({ analysis, state: updated });
      });
    }
    if (req.method === "POST" && action === "import") {
      let dump;
      try {
        dump = normalize(raw);
      } catch {
        throw new Failure(400, "Invalid archive. Import one owner at a time.");
      }
      const compass = raw.trimStart().startsWith("{")
        ? JSON.parse(raw).compass
        : undefined;
      return json(
        await transaction(async (db) => {
          await audit(db, uid, action);
          const summary = await journal(db, uid).restore(dump);
          if (compass !== undefined) {
            if (compass?.version !== 2)
              throw new Failure(400, "Unsupported plan version");
            await restorePlan(db, uid, compass.plan);
          }
          return summary;
        }),
      );
    }
    return await transaction(async (db) => {
      const result = await handle(db, req, action, uid, hash, raw);
      if (req.method !== "GET") await audit(db, uid, action);
      return result;
    }, req.method === "GET");
  } catch (e) {
    if (e instanceof Failure) return json({ error: e.message }, e.status);
    const code = (e as { code?: string }).code;
    if (code === "23505") return json({ error: "Record already exists" }, 409);
    if (
      e instanceof SyntaxError ||
      e instanceof TypeError ||
      /^2[23]/.test(code || "")
    )
      return json({ error: "Invalid input or missing parent record" }, 400);
    return json({ error: "Journal unavailable. Retry shortly." }, 503);
  }
}
export { route as GET, route as POST, route as DELETE };
