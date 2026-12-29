import type { PoolClient } from "pg";
import { z } from "zod";
import { Failure } from "../database";
import type { permissions } from "./permissions.mjs";

export type Context = {
  db: PoolClient;
  user_id: string;
  id: string;
  agent: string;
  scopes: string[];
  targets: string[];
};
// The route releases the preparation client before inference, then supplies
// a fresh, authorized client for the result and its audit entry.
export class ModelCall {
  constructor(
    readonly run: () => Promise<(db: PoolClient) => Promise<object>>,
  ) {}
}

type Scope = keyof typeof permissions;
export function tool<T extends z.ZodObject>(
  name: string,
  scope: Scope | Scope[],
  description: string,
  schema: T,
  handle: (ctx: Context, input: z.infer<T>) => Promise<object>,
) {
  const required = Array.isArray(scope) ? scope : [scope];
  return {
    definition: {
      name,
      description: description + " Requires " + required.join(", ") + ".",
      inputSchema: z.toJSONSchema(schema),
    },
    async run(ctx: Context, raw: unknown) {
      if (
        ctx.scopes.includes("assessment:submit") &&
        !required.includes("assessment:submit")
      )
        throw new Failure(403, "Assessor cannot access this operation");
      for (const s of required)
        if (!ctx.scopes.includes(s)) throw new Failure(403, "Requires " + s);
      const parsed = schema.safeParse(raw);
      if (!parsed.success) throw new Failure(400, "Invalid tool arguments");
      return handle(ctx, parsed.data);
    },
  };
}
