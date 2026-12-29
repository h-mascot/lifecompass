import { z } from "zod";
import { ModelCall } from "./tool";
import { Failure } from "../database";
import { definitions, tools, type Context } from "./tools";

export const versions = ["2025-11-25", "2025-06-18", "2025-03-26"];
const request = z.object({
  jsonrpc: z.literal("2.0"),
  id: z.union([z.string(), z.int()]).optional(),
  method: z.string(),
  params: z.record(z.string(), z.unknown()).optional(),
});

export type Trace = {
  tool: string;
  targets: string[];
  id: string | number | null;
};

export class RpcError extends Error {
  constructor(
    public code: number,
    message: string,
  ) {
    super(message);
  }
}

export function json(body: unknown, status = 200) {
  const headers = new Headers({ "Cache-Control": "private, no-store" });
  if (status === 401)
    headers.set("WWW-Authenticate", 'Bearer realm="Life Compass"');
  if (status === 429) headers.set("Retry-After", "60");
  return Response.json(body, { status, headers });
}

export function errorResponse(trace: Trace, error: unknown) {
  const { id } = trace;
  if (error instanceof RpcError)
    return json({
      jsonrpc: "2.0",
      id,
      error: { code: error.code, message: error.message },
    });
  if (error instanceof Failure) {
    if (tools.has(trace.tool))
      return json({
        jsonrpc: "2.0",
        id,
        result: {
          isError: true,
          content: [{ type: "text", text: error.message }],
        },
      });
    return json({ error: error.message }, error.status);
  }
  return json({ error: "Journal unavailable. Retry shortly." }, 503);
}

export function parse(raw: string) {
  let value;
  try {
    value = JSON.parse(raw);
  } catch {
    throw new RpcError(-32700, "Parse error");
  }
  const parsed = request.safeParse(value);
  if (!parsed.success) throw new RpcError(-32600, "Invalid request");
  return parsed.data;
}

export function toolResult(id: Trace["id"], output: object) {
  return json({
    jsonrpc: "2.0",
    id,
    result: {
      content: [{ type: "text", text: JSON.stringify(output) }],
      structuredContent: output,
    },
  });
}

export async function dispatch(
  { id, method, params = {} }: z.infer<typeof request>,
  context: Context,
  trace: Trace,
) {
  // Only fixed method and registry names enter the audit. Never copy arbitrary strings.
  if (id === undefined) {
    trace.tool =
      method === "notifications/initialized" ? method : "notification";
    return new Response(null, {
      status: 202,
      headers: { "Cache-Control": "no-store" },
    });
  }
  trace.id = id;
  const result = (data: object) => json({ jsonrpc: "2.0", id, result: data });
  switch (method) {
    case "initialize":
      trace.tool = method;
      const version = params.protocolVersion;
      return result({
        protocolVersion:
          typeof version === "string" && versions.includes(version)
            ? version
            : versions[0],
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: "life-compass", version: "1.0.0" },
      });
    case "ping":
      trace.tool = method;
      return result({});
    case "tools/list":
      trace.tool = method;
      return result({ tools: definitions });
    case "tools/call": {
      const tool = typeof params.name === "string" && tools.get(params.name);
      if (!tool) throw new RpcError(-32602, "Unknown tool");
      trace.tool = tool.definition.name;
      const output = await tool.run(
        context,
        params.arguments === undefined ? {} : params.arguments,
      );
      return output instanceof ModelCall ? output : toolResult(id, output);
    }
    default:
      throw new RpcError(-32601, "Method not found");
  }
}
