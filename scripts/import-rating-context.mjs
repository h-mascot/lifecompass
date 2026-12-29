#!/usr/bin/env node
import { parseArgs } from "node:util";
import { readFileSync } from "node:fs";
async function run() {
  const { values: v } = parseArgs({
    options: {
      year: { type: "string" },
      question: { type: "string" },
      review: { type: "string" },
      overwrite: { type: "boolean" },
    },
  });
  const base = new URL(process.env.APP_ORIGIN);
  if (
    !process.env.LIFE_COMPASS_TOKEN ||
    base.username ||
    base.password ||
    (base.protocol !== "https:" &&
      !(
        base.protocol === "http:" &&
        ["localhost", "127.0.0.1", "[::1]"].includes(base.hostname)
      ))
  )
    throw Error();
  const data = JSON.parse(readFileSync(0, "utf8"));
  const response = await fetch(new URL("/api/mcp", base), {
    method: "POST",
    redirect: "error",
    signal: AbortSignal.timeout(15000),
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      authorization: "Bearer " + process.env.LIFE_COMPASS_TOKEN,
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: {
        name: "import_rating_context",
        arguments: {
          year: Number(v.year),
          question_id: v.question,
          review_id: v.review,
          overwrite: v.overwrite,
          data,
        },
      },
    }),
  });
  if (!response.ok) throw Error();
  const { inserted, updated, skipped, appended } = (await response.json())
    .result.structuredContent;
  if (![inserted, updated, skipped, appended].every(Number.isSafeInteger))
    throw Error();
  console.log(JSON.stringify({ inserted, updated, skipped, appended }));
}
run().catch(() => {
  console.error('{"errors":1}');
  process.exitCode = 1;
});
