import { randomUUID } from "node:crypto";
import pg from "pg";

const { Pool } = pg;

export const MAX_CAP_MICROS = 15_000_000;
export const PRICE_INPUT_MICROS = 2_500_000;
export const PRICE_OUTPUT_MICROS = 10_000_000;
export const TOKENS_PER_MILLION = 1_000_000;
export const DEFAULT_INPUT_OVERHEAD_TOKENS = 2048;
export const DEFAULT_MAX_COMPLETION_TOKENS = 4096;

const shared = globalThis;

export class CoachLimitError extends Error {
  constructor(resetAt) {
    super(`Monthly coaching limit reached. Resets ${resetAt} UTC.`);
    this.name = "CoachLimitError";
    this.resetAt = resetAt;
    this.code = "COACH_LIMIT";
  }
}

export class CoachAccessError extends Error {
  constructor(message = "Model coaching is off.") {
    super(message);
    this.name = "CoachAccessError";
    this.code = "COACH_ACCESS";
  }
}

function dbPool() {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("Missing database");
  if (!shared.lifePool)
    shared.lifePool = new Pool({
      connectionString: url,
      max: 5,
      statement_timeout: 10000,
      idleTimeoutMillis: 10000,
      connectionTimeoutMillis: 5000,
      allowExitOnIdle: true,
    });
  return shared.lifePool;
}

async function transaction(work) {
  const db = await dbPool().connect();
  try {
    await db.query("begin");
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

function loopback(url) {
  try {
    const hostname = new URL(url || "").hostname;
    return ["127.0.0.1", "localhost", "::1", "[::1]"].includes(hostname);
  } catch {
    return false;
  }
}

function allowedUsers(env) {
  return String(
    env?.COACH_ALLOWED_USERS ?? process.env.COACH_ALLOWED_USERS ?? "",
  )
    .split(",")
    .map((id) => id.trim())
    .filter(Boolean);
}

function isAllowed(uid, env) {
  const users = allowedUsers(env);
  // Multiple production users would turn this deployment-global budget into
  // an accidental shared product. Loopback is reserved for synthetic tests.
  if (
    users.length > 1 &&
    !loopback(env?.COACH_BASE_URL ?? process.env.COACH_BASE_URL)
  )
    return false;
  return users.includes(uid);
}

function integerEnv(env, names, fallback) {
  for (const name of names) {
    const raw = env?.[name] ?? process.env[name];
    if (raw == null || raw === "") continue;
    if (/^\d+$/.test(String(raw))) return Number(raw);
    return fallback;
  }
  return fallback;
}

function capMicros(env) {
  return Math.min(
    MAX_CAP_MICROS,
    integerEnv(env, ["COACH_MONTHLY_CAP_MICROS"], MAX_CAP_MICROS),
  );
}

function currentMonth() {
  const now = new Date();
  return `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, "0")}-01`;
}

function monthDate(month) {
  const [year, mon, day = 1] = month.split("-").map(Number);
  return new Date(Date.UTC(year, mon - 1, day));
}

function resetAt(month) {
  return monthDate(month).toISOString();
}

function nextMonth(month) {
  const date = monthDate(month);
  date.setUTCMonth(date.getUTCMonth() + 1);
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, "0")}-01`;
}

async function utcMonth(db) {
  return String(
    (
      await db.query(
        "select to_char(clock_timestamp() at time zone 'UTC','YYYY-MM-01') as month",
      )
    ).rows[0].month,
  );
}

function micros(tokens, price) {
  if (!Number.isSafeInteger(tokens) || tokens < 0) return null;
  return Math.ceil((tokens * price) / TOKENS_PER_MILLION);
}

function actualMicros(usage, reserved) {
  if (!usage || typeof usage !== "object") return reserved;
  const input =
    Number.isSafeInteger(usage.prompt_tokens) && usage.prompt_tokens > 0
      ? usage.prompt_tokens
      : null;
  const output =
    Number.isSafeInteger(usage.completion_tokens) &&
    usage.completion_tokens >= 0
      ? usage.completion_tokens
      : null;
  if (input === null || input < 1 || output === null) return reserved;
  const inputCost = micros(input, PRICE_INPUT_MICROS);
  const outputCost = micros(output, PRICE_OUTPUT_MICROS);
  if (inputCost === null || outputCost === null) return reserved;
  const actual = inputCost + outputCost;
  // A provider response beyond the reservation is malformed. Keep the
  // conservative reservation rather than allowing a settlement to exceed it.
  return actual > reserved ? reserved : actual;
}

function reservationFields(reservation) {
  const id = typeof reservation === "string" ? reservation : reservation?.id;
  if (typeof id !== "string" || !/^[0-9a-f-]{36}$/i.test(id))
    throw new TypeError("Invalid coaching reservation");
  return id;
}

async function authorized(db, uid, env, requireConsent) {
  if (!uid || !isAllowed(uid, env)) throw new CoachAccessError();
  const row = (
    await db.query(
      `select p.model_opt_in
       from users u join compass_plans p on p.user_id=u.id
       where u.id=$1 for share of p`,
      [uid],
    )
  ).rows[0];
  if (!row || (requireConsent && row.model_opt_in !== true))
    throw new CoachAccessError();
  return row;
}

function reservationCost(bodyString) {
  if (typeof bodyString !== "string")
    throw new TypeError("Coach body must be text");
  let request;
  try {
    request = JSON.parse(bodyString);
  } catch {
    throw new TypeError("Coach request must be JSON");
  }
  if (
    request?.model !== "gpt-6.2-sol" ||
    !Number.isInteger(request?.max_completion_tokens) ||
    request.max_completion_tokens < 1 ||
    request.max_completion_tokens > DEFAULT_MAX_COMPLETION_TOKENS
  )
    throw new TypeError("Unsupported coach request");
  const bytes = Buffer.byteLength(bodyString, "utf8");
  const output = request.max_completion_tokens;
  const input = bytes + DEFAULT_INPUT_OVERHEAD_TOKENS;
  const inputCost = micros(input, PRICE_INPUT_MICROS);
  const outputCost = micros(output, PRICE_OUTPUT_MICROS);
  if (inputCost === null || outputCost === null)
    throw new Error("Invalid coach cost");
  return { input, output, reserved: inputCost + outputCost };
}

async function lockMonth(db, month, cap) {
  await db.query(
    `insert into coach_budget_months(month,cap_micros)
     values($1,$2) on conflict(month) do nothing`,
    [month, cap],
  );
  const row = (
    await db.query(
      `select month,cap_micros,spent_micros,reserved_micros
       from coach_budget_months where month=$1 for update`,
      [month],
    )
  ).rows[0];
  if (!row) throw new Error("Budget month unavailable");
  const effectiveCap = Math.min(Number(row.cap_micros), cap);
  if (effectiveCap !== Number(row.cap_micros)) {
    await db.query(
      "update coach_budget_months set cap_micros=$2,updated_at=clock_timestamp() where month=$1",
      [month, effectiveCap],
    );
    row.cap_micros = effectiveCap;
  }
  return row;
}

export async function reserve(uid, bodyString, env = process.env) {
  const cost = reservationCost(bodyString);
  const cap = capMicros(env);
  if (cost.reserved > cap)
    throw new CoachLimitError(resetAt(nextMonth(currentMonth())));
  return transaction(async (db) => {
    const month = await utcMonth(db);
    const reset = resetAt(nextMonth(month));
    await authorized(db, uid, env, true);
    const row = await lockMonth(db, month, cap);
    const current = await utcMonth(db);
    if (current !== month)
      throw new Error("Budget month rolled over; retry reservation");
    const spent = Number(row.spent_micros);
    const reserved = Number(row.reserved_micros);
    if (spent + reserved + cost.reserved > Number(row.cap_micros))
      throw new CoachLimitError(reset);
    const id = randomUUID();
    await db.query(
      `insert into coach_budget_reservations(id,month,reserved_micros)
       values($1,$2,$3)`,
      [id, month, cost.reserved],
    );
    await db.query(
      `update coach_budget_months
       set reserved_micros=reserved_micros+$2,updated_at=clock_timestamp()
       where month=$1`,
      [month, cost.reserved],
    );
    return {
      id,
      month,
      inputTokens: cost.input,
      maxCompletionTokens: cost.output,
      reservedMicros: cost.reserved,
      resetAt: reset,
    };
  });
}

const UNBILLED = Symbol("proxy declined before dispatch");

export function releaseUnbilled(reservation) {
  return settle(reservation, UNBILLED);
}

export async function settle(reservation, usage) {
  const id = reservationFields(reservation);
  return transaction(async (db) => {
    const locked = (
      await db.query(
        `select id,month,reserved_micros,settled_micros
         from coach_budget_reservations where id=$1 for update`,
        [id],
      )
    ).rows[0];
    if (!locked) throw new Error("Coaching reservation unavailable");
    if (locked.settled_micros !== null)
      return {
        id,
        chargedMicros: Number(locked.settled_micros),
        idempotent: true,
      };
    const reserved = Number(locked.reserved_micros);
    const charged = usage === UNBILLED ? 0 : actualMicros(usage, reserved);
    const month = (
      await db.query(
        "select month from coach_budget_months where month=$1 for update",
        [locked.month],
      )
    ).rows[0];
    if (!month) throw new Error("Budget month unavailable");
    const updated = await db.query(
      `update coach_budget_months
       set reserved_micros=reserved_micros-$2,
           spent_micros=spent_micros+$3,
           updated_at=clock_timestamp()
       where month=$1 and reserved_micros >= $2`,
      [locked.month, reserved, charged],
    );
    if (updated.rowCount !== 1) throw new Error("Budget reservation mismatch");
    await db.query(
      `update coach_budget_reservations
       set settled_micros=$2,settled_at=clock_timestamp() where id=$1`,
      [id, charged],
    );
    return { id, chargedMicros: charged, idempotent: false };
  });
}

export async function budgetStatus(uid) {
  const env = process.env;
  if (!uid || !isAllowed(uid, env)) return null;
  const cap = capMicros(env);
  return transaction(async (db) => {
    const month = await utcMonth(db);
    const row = (
      await db.query(
        `select u.id, b.spent_micros, b.reserved_micros, b.cap_micros
         from users u left join coach_budget_months b on b.month=$2
         where u.id=$1`,
        [uid, month],
      )
    ).rows[0];
    if (!row) return null;
    const effectiveCap = Math.min(Number(row.cap_micros ?? cap), cap);
    return {
      spentMicros:
        Number(row.spent_micros ?? 0) + Number(row.reserved_micros ?? 0),
      reservedMicros: Number(row.reserved_micros ?? 0),
      capMicros: effectiveCap,
      resetAt: resetAt(nextMonth(month)),
    };
  });
}
