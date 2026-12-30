import type { PoolClient } from "pg";
import { allow, digest, transaction } from "@/lib/auth";
import { readBody } from "@/lib/body";
import { Failure, pool } from "@/lib/database";
import {
  dispatch,
  errorResponse,
  json,
  parse,
  RpcError,
  versions,
  toolResult,
  type Trace,
} from "@/lib/agent/protocol";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

type Token = {
  id: string;
  user_id: string;
  agent: string;
  scopes: string[];
  active: boolean;
};

function audit(
  db: Pick<PoolClient, "query">,
  token: Token,
  trace: Trace,
  outcome: string,
) {
  return db.query(
    `insert into agent_activity(user_id,token_id,agent,tool,target_ids,outcome)
     values ($1,$2,$3,$4,$5,$6)`,
    [token.user_id, token.id, token.agent, trace.tool, trace.targets, outcome],
  );
}

async function handle(req: Request) {
  const bearer = /^Bearer (lc_[a-f0-9]{64})$/i.exec(
    req.headers.get("authorization") || "",
  );
  const unauthorized = new Failure(401, "Invalid or expired token");
  if (!bearer) return json({ error: unauthorized.message }, 401);
  const token = (
    await pool().query<Token>(
      `select id,user_id,agent,coalesce(permissions,scopes) as scopes, revoked_at is null and expires_at > now() as active
     from agent_tokens where (permissions is null and token_hash=$1) or (permissions is not null and token_hash=$2)`,
      [digest(bearer[1]), digest("v2:" + bearer[1])],
    )
  ).rows[0];
  if (!token?.active) return json({ error: unauthorized.message }, 401);
  if (!(await allow("mcp:" + token.id, 60, 60)))
    return json({ error: "Rate limit exceeded" }, 429);

  const trace: Trace = { tool: "request", targets: [], id: null };
  try {
    const origin = req.headers.get("origin");
    if (
      origin !== null &&
      origin !== (process.env.APP_ORIGIN || "https://lifecompass.heraldlab.si")
    )
      throw new Failure(403, "Invalid origin");
    const version = req.headers.get("mcp-protocol-version");
    if (version && !versions.includes(version))
      throw new Failure(400, "Unsupported protocol version");
    if (
      req.headers.get("content-type")?.split(";")[0].trim().toLowerCase() !==
      "application/json"
    )
      throw new Failure(415, "Expected application/json");
    const message = parse(await readBody(req, "mcp"));

    const authorize = async (db: PoolClient) => {
      // Don't hold a connection during upload. Serialize execution with revocation.
      // Bind the verified token to the answer history trigger for this transaction only.
      const current = await db.query(
        `select set_config('lifecompass.agent_token_id', id::text, true)
         from agent_tokens where id=$1 and user_id=$2
         and revoked_at is null and expires_at > clock_timestamp() for share`,
        [token.id, token.user_id],
      );
      if (!current.rowCount) throw unauthorized;
    };
    const prepared = await transaction(async (db) => {
      await authorize(db);
      const response = await dispatch(
        message,
        { ...token, db, targets: trace.targets },
        trace,
      );
      if (response instanceof Response) await audit(db, token, trace, "ok");
      return response;
    });
    if (prepared instanceof Response) return prepared;

    const finish = await prepared.run();
    return await transaction(async (db) => {
      await authorize(db);
      const response = toolResult(trace.id, await finish(db));
      await audit(db, token, trace, "ok");
      return response;
    });
  } catch (error) {
    // A rejected call must survive the rollback. Never include exception details.
    const outcome =
      error instanceof Failure
        ? error.status
        : error instanceof RpcError
          ? error.code
          : 503;
    await audit(pool(), token, trace, String(outcome));
    return errorResponse(trace, error);
  }
}

export async function POST(req: Request) {
  try {
    return await handle(req);
  } catch {
    return json({ error: "Journal unavailable. Retry shortly." }, 503);
  }
}
