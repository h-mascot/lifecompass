import type { PoolClient } from "pg";
import { z } from "zod";
import { Failure } from "../database";
import { issueToken } from "./issue.mjs";

export async function settings(db: PoolClient, user: string) {
  const tokens = await db.query(
    `select id, agent, coalesce(permissions,scopes) as scopes, created_at, expires_at, revoked_at,
            expires_at <= now() as expired
     from agent_tokens where user_id=$1 order by created_at desc`,
    [user],
  );
  const activity = await db.query(
    `select token_id, agent, tool, target_ids, outcome, happened_at
     from agent_activity where user_id=$1 order by happened_at desc limit 30`,
    [user],
  );
  return { tokens: tokens.rows, activity: activity.rows };
}

export async function changeToken(
  db: PoolClient,
  user: string,
  action: string,
  body: unknown,
) {
  if (action === "agent-tokens") {
    try {
      return await issueToken(db, user, body);
    } catch (err) {
      if (err instanceof z.ZodError)
        throw new Failure(
          400,
          err.issues[0].path[0] === "agent"
            ? "Check Agent name."
            : err.issues[0].path[0] === "days"
              ? "Check the token lifetime."
              : "Check the token permissions.",
        );
      throw err;
    }
  }
  const input = z.strictObject({ id: z.uuid() }).safeParse(body);
  if (!input.success) throw new Failure(400, "Invalid token ID");
  const result = await db.query(
    `with revoked as (
       update agent_tokens set revoked_at=now()
       where user_id=$1 and id=$2 and revoked_at is null returning id, agent
     ) insert into agent_activity(user_id, token_id, agent, tool, outcome)
       select $1, id, agent, 'revoke', 'ok' from revoked`,
    [user, input.data.id],
  );
  if (!result.rowCount) throw new Failure(404, "Token unavailable");
  return { ok: true };
}
