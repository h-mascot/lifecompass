#!/usr/bin/env node
import pg from "pg";

const { Client } = pg;
const args = process.argv.slice(2);
const value = (name) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : "";
};
const month = value("--month");
const idempotencyKey = value("--id");
const micros = value("--micros");
if (
  !process.env.DATABASE_URL ||
  !/^\d{4}-(0[1-9]|1[0-2])$/.test(month) ||
  !/^\d+$/.test(micros) ||
  Number(micros) < 1 ||
  Number(micros) > 15_000_000 ||
  !idempotencyKey ||
  idempotencyKey.length > 200
) {
  console.error(
    "Usage: DATABASE_URL=... node scripts/coach-charge.mjs --month YYYY-MM --micros INTEGER --id STABLE_KEY",
  );
  process.exit(2);
}
const amount = Number(micros);
const monthDate = `${month}-01`;
const configuredCap = Math.min(
  15_000_000,
  /^\d+$/.test(process.env.COACH_MONTHLY_CAP_MICROS || "")
    ? Number(process.env.COACH_MONTHLY_CAP_MICROS)
    : 15_000_000,
);
const db = new Client({ connectionString: process.env.DATABASE_URL });
try {
  await db.connect();
  await db.query("begin");
  await db.query(
    `insert into coach_budget_months(month,cap_micros)
     values($1,$2) on conflict(month) do nothing`,
    [monthDate, configuredCap],
  );
  const budget = (
    await db.query(
      "select cap_micros,spent_micros,reserved_micros from coach_budget_months where month=$1 for update",
      [monthDate],
    )
  ).rows[0];
  if (!budget) throw new Error("Budget month unavailable");
  const prior = (
    await db.query(
      "select to_char(month,'YYYY-MM-DD') as month,amount_micros from coach_budget_charges where idempotency_key=$1 for update",
      [idempotencyKey],
    )
  ).rows[0];
  if (prior) {
    if (prior.month !== monthDate || Number(prior.amount_micros) !== amount)
      throw new Error("Charge key was already used with different values");
    await db.query("commit");
    console.log("already-charged");
  } else {
    if (
      Number(budget.spent_micros) + Number(budget.reserved_micros) + amount >
      Number(budget.cap_micros)
    )
      throw new Error("Charge exceeds the monthly coaching cap");
    await db.query(
      "insert into coach_budget_charges(idempotency_key,month,amount_micros) values($1,$2,$3)",
      [idempotencyKey, monthDate, amount],
    );
    await db.query(
      `update coach_budget_months
       set spent_micros=spent_micros+$2,updated_at=clock_timestamp()
       where month=$1`,
      [monthDate, amount],
    );
    await db.query("commit");
    console.log("charged");
  }
} catch (error) {
  await db.query("rollback").catch(() => {});
  const message = error instanceof Error ? error.message : "";
  const safe = new Set([
    "Charge key was already used with different values",
    "Budget month unavailable",
    "Charge exceeds the monthly coaching cap",
  ]);
  console.error(safe.has(message) ? message : "Operator charge failed");
  process.exitCode = 1;
} finally {
  await db.end().catch(() => {});
}
