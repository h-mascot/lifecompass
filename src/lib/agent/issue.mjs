import { createHash, randomBytes } from "node:crypto";
import { z } from "zod";

const scope = z.enum([
  "reviews:read",
  "reviews:write",
  "coaching:read",
  "coaching:append",
]);
const options = z.strictObject({
  agent: z
    .string()
    .trim()
    .min(1)
    .max(80)
    .regex(/^[^\p{Cc}]+$/u),
  scopes: z.array(scope).min(1).max(4),
  days: z.int().min(1).max(365),
});

// Shared by the signed-in panel and the operator CLI. Only the digest reaches SQL.
export async function issueToken(db, user, input) {
  const { agent, scopes, days } = options.parse(input);
  const token = "lc_" + randomBytes(32).toString("hex");
  const hash = createHash("sha256").update(token).digest("hex");
  const { rows } = await db.query(
    `with issued as (
       insert into agent_tokens(user_id, agent, token_hash, scopes, expires_at)
       values ($1, $2, $3, $4, now() + make_interval(days => $5))
       returning user_id, id, agent, expires_at
     ), logged as (
       insert into agent_activity(user_id, token_id, agent, tool, outcome)
       select user_id, id, agent, 'issue', 'ok' from issued
     ) select id, expires_at from issued`,
    [user, agent, hash, [...new Set(scopes)], days],
  );
  return { ...rows[0], token };
}
