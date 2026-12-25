import { NextRequest, NextResponse } from "next/server";
import { randomBytes, createHash, scrypt, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";
import { Failure, pool, journal } from "@/lib/database";
import { markdown } from "@/lib/export";
import type { Journal } from "@/lib/journal";
import type { PoolClient } from "pg";

export const dynamic = "force-dynamic";
const random = () => randomBytes(32).toString("hex");
const digest = (s: string) => createHash("sha256").update(s).digest("hex");
const derive = async (p: string, s: string) =>
  (await promisify(scrypt)(p, s, 64)) as Buffer;
const cookie = "lc_session";
const cookieOptions = {
  httpOnly: true,
  secure: process.env.NODE_ENV === "production",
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
  db: PoolClient,
  action: string,
  req: NextRequest,
  old: string,
) {
  const body = await req.json();
  const email = String(body.email || "")
    .trim()
    .toLowerCase();
  let uid: string;
  if (action === "consume") {
    uid = (
      await db.query(
        "delete from magic_link_tokens where token_hash=$1 and expires_at>now() returning user_id",
        [digest(String(body.token))],
      )
    ).rows[0]?.user_id;
    if (!uid) throw new Failure(401, "Invalid or expired link");
  } else {
    if (!/^\S+@\S+\.\S+$/.test(email) || email.length > 254)
      throw new Failure(400, "Check your email address");
    if (action === "magic") {
      const key = process.env.RESEND_API_KEY,
        from = process.env.MAIL_FROM;
      if (!key || !from)
        return json({
          message: "Email delivery is unavailable. Use your password.",
        });
      const token = random();
      const result = await db.query(
        "insert into magic_link_tokens(user_id,token_hash,expires_at) select id,$2,now()+interval '15 minutes' from users where email=$1 returning user_id",
        [email, digest(token)],
      );
      if (result.rowCount)
        await fetch("https://api.resend.com/emails", {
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
        }).catch(() => null);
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
      throw new Failure(400, "Use 8–1024 characters");
    if (action === "signup") {
      const salt = random();
      const hash = salt + ":" + (await derive(password, salt)).toString("hex");
      uid = (
        await db.query(
          "insert into users(email,password_hash) values($1,$2) returning id",
          [email, hash],
        )
      ).rows[0].id;
      await db.query("insert into profiles(user_id,email) values($1,$2)", [
        uid,
        email,
      ]);
    } else {
      const account = (
        await db.query("select id,password_hash from users where email=$1", [
          email,
        ])
      ).rows[0];
      const [salt, hash] = (
        account?.password_hash ?? random() + ":" + "0".repeat(128)
      ).split(":");
      if (
        !timingSafeEqual(
          await derive(password, salt),
          Buffer.from(hash, "hex"),
        ) ||
        !account
      )
        throw new Failure(401, "Check your sign-in details");
      uid = account.id;
    }
  }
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
async function handle(db: PoolClient, req: NextRequest, action: string) {
  const token = digest(req.cookies.get(cookie)?.value || "");
  if (
    req.method === "POST" &&
    ["signup", "login", "magic", "consume"].includes(action)
  )
    return login(db, action, req, token);
  const uid = (
    await db.query(
      "select user_id from sessions where token_hash=$1 and expires_at>now()",
      [token],
    )
  ).rows[0]?.user_id;
  if (!uid) throw new Failure(401, "Sign in to continue");
  const api = journal(db, uid);
  if (req.method === "GET") {
    if (action === "search")
      return json(await api.search(req.nextUrl.searchParams));
    if (action === "journal" || action === "export") {
      const data = await api.read();
      if (action === "journal") return json(data);
      const md = req.nextUrl.searchParams.get("format") === "md";
      return new NextResponse(
        md
          ? markdown(data as unknown as Journal)
          : JSON.stringify(data, null, 2),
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
    if (action === "logout") {
      await db.query(
        "delete from sessions where user_id=$1 and token_hash=$2",
        [uid, token],
      );
      const response = json({ ok: true });
      response.cookies.set(cookie, "", { ...cookieOptions, maxAge: 0 });
      return response;
    }
    if (action === "import") return json(await api.restore(await req.text()));
    if (["save", "upgrade", "reflections"].includes(action))
      return json(await api.write(action, await req.json()));
  } else if (req.method === "DELETE" && action === "reflections")
    return json(await api.write("delete", await req.json()));
  throw new Failure(404, "Unknown endpoint");
}
async function route(
  req: NextRequest,
  { params }: { params: { action: string } },
) {
  if (req.method !== "GET" && req.headers.get("origin") !== origin())
    return json({ error: "Invalid origin" }, 403);
  let db;
  try {
    db = await pool().connect();
    await db.query(
      req.method === "GET"
        ? "begin isolation level repeatable read read only"
        : "begin",
    );
    const result = await handle(db, req, params.action);
    await db.query("commit");
    return result;
  } catch (e) {
    await db?.query("rollback").catch(() => {});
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
  } finally {
    db?.release();
  }
}
export { route as GET, route as POST, route as DELETE };
