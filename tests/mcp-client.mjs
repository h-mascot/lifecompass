import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

const base = new URL(process.env.BASE_URL).origin;
export const endpoint = new URL("/api/mcp", base);
export const scopes = [
  "reviews:read",
  "reviews:write",
  "coaching:read",
  "coaching:append",
];

export function session(user, action, body, origin = base) {
  return fetch(base + "/api/" + action, {
    method: body === undefined ? "GET" : "POST",
    headers: {
      cookie: user?.cookie || "",
      origin,
      "content-type": "application/json",
    },
    body: JSON.stringify(body),
  });
}

export async function signup(
  email = randomUUID() + "@example.test",
  password = randomUUID(),
) {
  const result = await session(null, "signup", {
    email,
    password,
  });
  assert.equal(result.status, 200);
  return { email, cookie: result.headers.get("set-cookie").split(";")[0] };
}

export async function issue(user, permissions = scopes, agent = "Coach") {
  const result = await session(user, "agent-tokens", {
    agent,
    scopes: permissions,
    days: 7,
  });
  assert.equal(result.status, 200);
  assert.match(result.headers.get("cache-control"), /no-store/);
  const grant = await result.json();
  assert.ok(/^lc_[a-f0-9]{64}$/.test(grant.token));
  return grant;
}

export function post(token, body, headers = {}) {
  return fetch(endpoint, {
    method: "POST",
    headers: {
      ...(token && { authorization: "Bearer " + token }),
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      ...headers,
    },
    body,
    duplex: "half",
  });
}

// Minimal stateless MCP client used by the offline production suite.
export function client({ token }, headers) {
  let seq = 0;
  async function send(method, params, notification = false) {
    const id = notification ? undefined : ++seq;
    const response = await post(
      token,
      JSON.stringify({ jsonrpc: "2.0", id, method, params }),
      headers,
    );
    assert.equal(response.status, notification ? 202 : 200, method);
    assert.match(response.headers.get("cache-control"), /no-store/);
    if (notification) return;
    const packet = await response.json();
    assert.equal(packet.jsonrpc, "2.0");
    assert.equal(packet.id, id);
    return packet;
  }
  const call = async (name, args = {}) => {
    const { result, error } = await send("tools/call", {
      name,
      arguments: args,
    });
    assert.equal(error, undefined);
    return result;
  };
  return {
    send,
    call,
    async initialize() {
      const { result } = await send("initialize", {
        protocolVersion: "2025-11-25",
        capabilities: {},
        clientInfo: { name: "production-check", version: "1" },
      });
      assert.equal(result.protocolVersion, "2025-11-25");
      assert.ok(result.capabilities.tools);
      await send("notifications/initialized", {}, true);
    },
    async listTools() {
      return (await send("tools/list", {})).result;
    },
    async callTool({ name, arguments: args }) {
      return call(name, args);
    },
    async ok(name, args) {
      return output(await call(name, args));
    },
    async denied(name, args, reason) {
      const result = await call(name, args);
      assert.equal(result.isError, true, name);
      assert.match(result.content[0].text, reason);
    },
  };
}

export function output(result) {
  assert.ok(!result.isError, result.isError ? result.content[0].text : "");
  assert.equal(result.content[0].type, "text");
  const data = JSON.parse(result.content[0].text);
  assert.deepEqual(data, result.structuredContent);
  return data;
}
