import { randomBytes, createHash, scrypt, timingSafeEqual } from "node:crypto";
import { Failure, pool } from "./database";
import type { PoolClient } from "pg";

export const random = () => randomBytes(32).toString("hex");
export const digest = (s: string) =>
  createHash("sha256").update(s).digest("hex");
const cost = { N: 65536, r: 8, p: 2 };
export function sessionCookieName(origin = process.env.APP_ORIGIN || "") {
  const local = /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?\/?$/i.test(origin);
  return !local &&
    (process.env.NODE_ENV === "production" || origin.startsWith("https://"))
    ? "__Host-lc_session"
    : "lc_session";
}
export const currentPrefix = `scrypt$${cost.N}$${cost.r}$${cost.p}$`;
function derive(password: string, salt: string, params = cost) {
  return new Promise<Buffer>((resolve, reject) =>
    scrypt(
      password,
      salt,
      64,
      {
        ...params,
        maxmem: 128 * 1024 * 1024,
      },
      (error, key) => (error ? reject(error) : resolve(key)),
    ),
  );
}
export async function hashPassword(password: string) {
  const salt = random();
  return (
    currentPrefix + salt + "$" + (await derive(password, salt)).toString("hex")
  );
}
export async function verify(password: string, stored: string) {
  const legacy = /^([a-f0-9]{64}):([a-f0-9]{128})$/.exec(stored);
  const versioned =
    /^scrypt\$([1-9]\d{0,5})\$([1-9]\d?)\$([1-9]\d?)\$([a-f0-9]{64})\$([a-f0-9]{128})$/.exec(
      stored,
    );
  if (!legacy && !versioned) {
    await derive(password, random());
    return false;
  }
  const { N, r, p } = versioned
    ? {
        N: Number(versioned[1]),
        r: Number(versioned[2]),
        p: Number(versioned[3]),
      }
    : { N: 16384, r: 8, p: 1 };
  if (
    N < 2 ||
    (N & (N - 1)) !== 0 ||
    N > 65536 ||
    r > 8 ||
    p > 4 ||
    N * r * p > 1048576 ||
    (r === 1 && N >= 65536)
  )
    return false;
  const [salt, hex] = (legacy ?? versioned)!.slice(-2);
  const key = await derive(password, salt, { N, r, p });
  return timingSafeEqual(key, Buffer.from(hex, "hex"));
}

export async function transaction<T>(
  work: (db: PoolClient) => Promise<T>,
  readOnly = false,
) {
  const db = await pool().connect();
  try {
    await db.query(
      readOnly ? "begin isolation level repeatable read read only" : "begin",
    );
    const result = await work(db);
    await db.query("commit");
    return result;
  } catch (error) {
    await db.query("rollback").catch(() => {});
    throw error;
  } finally {
    db.release();
  }
}

export async function allow(
  bucket: string,
  max: number,
  seconds = 600,
  db: Pick<PoolClient, "query"> = pool(),
) {
  const result = await db.query(
    `insert into auth_limits as a values($1,1,now()+make_interval(secs=>$2))
 on conflict(bucket) do update set
 hits=case when a.expires_at<=now() then 1 else a.hits+1 end,
 expires_at=case when a.expires_at<=now() then excluded.expires_at else a.expires_at end
 where a.expires_at<=now() or a.hits<$3 returning hits`,
    [digest(bucket), seconds, max],
  );
  return !!result.rowCount;
}
export async function limit(bucket: string, max: number, db?: PoolClient) {
  if (!(await allow(bucket, max, 600, db)))
    throw new Failure(429, "Too many attempts. Try again later.");
}
export async function prune() {
  await pool().query("delete from auth_limits where expires_at<=now()");
  await pool().query(
    "delete from sessions where expires_at<=now() or last_seen_at<=now()-interval '7 days'",
  );
  await pool().query("delete from magic_link_tokens where expires_at<=now()");
}
