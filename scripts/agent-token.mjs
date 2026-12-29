#!/usr/bin/env node
import { parseArgs } from "node:util";
import { Client } from "pg";
import { issueToken } from "../src/lib/agent/issue.mjs";

async function main() {
  if (process.stdout.isTTY || !process.env.DATABASE_URL) {
    throw Error();
  }
  const { values } = parseArgs({
    options: {
      email: { type: "string" },
      agent: { type: "string" },
      scopes: { type: "string" },
      days: { type: "string" },
    },
  });
  const db = new Client({ connectionString: process.env.DATABASE_URL });
  try {
    await db.connect();
    const { rows } = await db.query("select id from users where email=$1", [
      values.email.trim().toLowerCase(),
    ]);
    if (!rows.length) throw Error();
    const { token } = await issueToken(db, rows[0].id, {
      agent: values.agent,
      scopes: values.scopes.split(","),
      days: Number(values.days),
    });
    process.stdout.write(token + "\n");
  } finally {
    await db.end();
  }
}

main().catch(() => {
  console.error(
    "Issuance failed. Check DATABASE_URL and --email, --agent, --scopes (comma separated), --days (1–365). Redirect stdout to a private destination.",
  );
  process.exitCode = 1;
});
