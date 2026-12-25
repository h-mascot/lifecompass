import { randomBytes, createHash, scrypt, timingSafeEqual } from "node:crypto";
import { Failure, pool } from "./database";
import type { PoolClient } from "pg";

export const random = () => randomBytes(32).toString("hex");
export const digest = (s: string) =>
  createHash("sha256").update(s).digest("hex");
const cost = { N: 65536, r: 8, p: 2 };
const prefix = `scrypt$${cost.N}$${cost.r}$${cost.p}$`;
function derive(password: string, salt: string, legacy = false) {
  return new Promise<Buffer>((resolve, reject) =>
    scrypt(
      password,
      salt,
      64,
      {
        ...(legacy ? { N: 16384, r: 8, p: 1 } : cost),
        maxmem: 128 * 1024 * 1024,
      },
      (error, key) => (error ? reject(error) : resolve(key)),
    ),
  );
}
export async function hashPassword(password: string) {
  const salt = random();
  return prefix + salt + "$" + (await derive(password, salt)).toString("hex");
}
export async function verify(password: string, stored: string) {
  const legacy = /^[a-f0-9]{64}:[a-f0-9]{128}$/.test(stored);
  const [salt, hex] = legacy
    ? stored.split(":")
    : stored.slice(prefix.length).split("$");
  const key = await derive(password, salt || random(), legacy);
  return (
    (legacy || stored === prefix + salt + "$" + hex) &&
    /^[a-f0-9]{128}$/.test(hex) &&
    timingSafeEqual(key, Buffer.from(hex, "hex"))
  );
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

export async function allow(bucket: string, max: number, seconds = 600) {
  const result = await pool().query(
    `insert into auth_limits as a values($1,1,now()+make_interval(secs=>$2))
 on conflict(bucket) do update set
 hits=case when a.expires_at<=now() then 1 else a.hits+1 end,
 expires_at=case when a.expires_at<=now() then excluded.expires_at else a.expires_at end
 where a.expires_at<=now() or a.hits<$3 returning hits`,
    [digest(bucket), seconds, max],
  );
  return !!result.rowCount;
}
export async function limit(bucket: string, max: number) {
  if (!(await allow(bucket, max)))
    throw new Failure(429, "Too many attempts. Try again later.");
}
export async function prune() {
  await pool().query("delete from auth_limits where expires_at<=now()");
  await pool().query(
    "delete from sessions where expires_at<=now() or last_seen_at<=now()-interval '7 days'",
  );
  await pool().query("delete from magic_link_tokens where expires_at<=now()");
}
