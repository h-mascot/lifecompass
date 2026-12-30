#!/usr/bin/env node
import pg from "pg";

const { Client } = pg;
const args = process.argv.slice(2);
const userAt = args.indexOf("--user");
const uid = userAt >= 0 ? args[userAt + 1] : "";
const allowed = String(process.env.COACH_ALLOWED_USERS || "")
  .split(",")
  .map((id) => id.trim())
  .filter(Boolean);
if (
  !process.env.DATABASE_URL ||
  allowed.length !== 1 ||
  allowed[0] !== uid ||
  !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
    uid,
  )
) {
  console.error(
    "Usage: DATABASE_URL=... node scripts/coach-approve.mjs --user UUID",
  );
  process.exit(2);
}

const db = new Client({ connectionString: process.env.DATABASE_URL });
try {
  await db.connect();
  await db.query("begin");
  const user = (
    await db.query("select id from users where id=$1 for update", [uid])
  ).rows[0];
  if (!user) throw new Error("User unavailable");
  await db.query(
    "insert into compass_plans(user_id) values($1) on conflict(user_id) do nothing",
    [uid],
  );
  const plan = (
    await db.query(
      "select model_opt_in from compass_plans where user_id=$1 for update",
      [uid],
    )
  ).rows[0];
  const approval = (
    await db.query(
      "select user_id from coach_operator_approvals where user_id=$1",
      [uid],
    )
  ).rows[0];
  if (approval && !plan.model_opt_in)
    throw new Error(
      "Operator approval cannot re-enable coaching after opt-out",
    );
  if (approval) {
    await db.query("commit");
    console.log("already-approved");
  } else {
    await db.query(
      "update compass_plans set model_opt_in=true,revision=revision+1 where user_id=$1",
      [uid],
    );
    await db.query("insert into coach_operator_approvals(user_id) values($1)", [
      uid,
    ]);
    await db.query(
      "insert into owner_activity(user_id,action) values($1,'coach-operator-approval')",
      [uid],
    );
    await db.query("commit");
    console.log("approved");
  }
} catch (error) {
  await db.query("rollback").catch(() => {});
  const message = error instanceof Error ? error.message : "";
  const safe = new Set([
    "User unavailable",
    "Operator approval cannot re-enable coaching after opt-out",
  ]);
  console.error(safe.has(message) ? message : "Operator approval failed");
  process.exitCode = 1;
} finally {
  await db.end().catch(() => {});
}
