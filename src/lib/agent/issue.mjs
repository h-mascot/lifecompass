import { createHash, randomBytes } from "node:crypto";
import { z } from "zod";

import { permissions } from "./permissions.mjs";
const scope = z.enum(Object.keys(permissions));
const legacy = new Set([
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
  scopes: z.array(scope).min(1).max(scope.options.length),
  days: z.int().min(1).max(365),
});

// Shared by the signed-in panel and the operator CLI. Only the digest reaches SQL.
export async function issueToken(db, user, input) {
  const { agent, scopes, days } = options.parse(input);
  const token = "lc_" + randomBytes(32).toString("hex");
  const extended = scopes.some((s) => !legacy.has(s));
  const selected = [...new Set(scopes)];
  if (selected.includes("assessment:submit") && selected.length !== 1)
    throw new z.ZodError([
      {
        code: "custom",
        path: ["scopes"],
        message: "Issue an exclusive assessor token",
      },
    ]);
  const hash = createHash("sha256")
    .update(extended ? "v2:" + token : token)
    .digest("hex");
  const { rows } = await db.query(
    `with issued as (
       insert into agent_tokens(user_id, agent, token_hash, scopes, permissions, expires_at)
       values ($1, $2, $3, $4, $6, now() + make_interval(days => $5))
       returning user_id, id, agent, expires_at
     ), logged as (
       insert into agent_activity(user_id, token_id, agent, tool, outcome)
       select user_id, id, agent, 'issue', 'ok' from issued
     ) select id, expires_at from issued`,
    [
      user,
      agent,
      hash,
      extended ? ["reviews:read"] : selected,
      days,
      extended ? selected : null,
    ],
  );
  return { ...rows[0], token };
}
