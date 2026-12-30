const UPSTREAM = "https://api.openai.com/v1/chat/completions";
const CAP = 15_000_000;
const DECEMBER_SCORING = 1_741_231;
const encoder = new TextEncoder();
const headers = { "Cache-Control": "no-store" };
const failure = (status) => new Response(null, { status, headers });

async function authorized(request, expected) {
  const token = /^Bearer (\S+)$/.exec(
    request.headers.get("Authorization"),
  )?.[1];
  if (!token || !/^[a-f0-9]{64}$/.test(expected)) return false;
  const digest = await crypto.subtle.digest("SHA-256", encoder.encode(token));
  const bytes = Uint8Array.from(expected.match(/../g), (s) => parseInt(s, 16));
  return crypto.subtle.timingSafeEqual(digest, bytes);
}

async function readJson(message, limit) {
  if (!message.body || Number(message.headers.get("Content-Length")) > limit)
    throw Error();
  const bytes = new Uint8Array(limit);
  let offset = 0;
  for await (const part of message.body) {
    if (offset + part.length > limit) throw Error();
    bytes.set(part, offset);
    offset += part.length;
  }
  return JSON.parse(
    new TextDecoder("utf-8", { fatal: true }).decode(bytes.subarray(0, offset)),
  );
}

function only(value, fields) {
  return (
    value &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    Object.keys(value).every((key) => fields.includes(key))
  );
}

export function rebuild(input) {
  if (
    !only(input, [
      "model",
      "messages",
      "max_completion_tokens",
      "reasoning_effort",
      "verbosity",
      "response_format",
      "service_tier",
      "store",
    ]) ||
    input.model !== "gpt-6.2-sol" ||
    input.store !== false ||
    (input.service_tier !== undefined && input.service_tier !== "default") ||
    input.reasoning_effort !== "medium" ||
    input.verbosity !== "low" ||
    !Number.isInteger(input.max_completion_tokens) ||
    input.max_completion_tokens < 1 ||
    input.max_completion_tokens > 8192 ||
    !only(input.response_format, ["type"]) ||
    input.response_format.type !== "json_object" ||
    !Array.isArray(input.messages) ||
    input.messages.length !== 2 ||
    !input.messages.every(
      (m, i) =>
        only(m, ["role", "content"]) &&
        m.role === (i ? "user" : "system") &&
        typeof m.content === "string",
    )
  )
    throw Error();
  return {
    model: input.model,
    messages: input.messages.map(({ role, content }) => ({ role, content })),
    max_completion_tokens: input.max_completion_tokens,
    reasoning_effort: input.reasoning_effort,
    verbosity: input.verbosity,
    response_format: { type: input.response_format.type },
    store: false,
    service_tier: "default",
    n: 1,
  };
}

export default {
  async fetch(request, env) {
    try {
      const url = new URL(request.url);
      if (
        request.method !== "POST" ||
        url.pathname !== "/v1/chat/completions" ||
        url.search
      )
        return failure(404);
      if (!(await authorized(request, env.PROXY_TOKEN_SHA256)))
        return failure(401);
      if (!env.OPENAI_API_KEY?.trim()) return failure(503);
      let body;
      try {
        body = JSON.stringify(rebuild(await readJson(request, 128 * 1024)));
      } catch {
        return failure(400);
      }
      const ledger = env.LEDGER.get(env.LEDGER.idFromName("global"));
      return await ledger.fetch("https://ledger.internal/", {
        method: "POST",
        body,
      });
    } catch {
      return failure(503);
    }
  },
};

const monthNow = () => new Date().toISOString().slice(0, 7);
const cost = (input, output) => Math.ceil((input * 5) / 2) + output * 10;

export class CoachLedger {
  active = 0;

  constructor(state, env) {
    this.storage = state.storage;
    this.key = env.OPENAI_API_KEY;
    this.storage.sql.exec(`CREATE TABLE IF NOT EXISTS months (
      month TEXT PRIMARY KEY, micros INTEGER NOT NULL CHECK(micros BETWEEN 0 AND 15000000)
    )`);
  }

  async reserve(month, hold) {
    const sql = this.storage.sql;
    const accepted = this.storage.transactionSync(() => {
      sql.exec(
        "INSERT OR IGNORE INTO months VALUES (?, ?)",
        month,
        month === "2026-12" ? DECEMBER_SCORING : 0,
      );
      return (
        sql.exec(
          "UPDATE months SET micros = micros + ? WHERE month = ? AND micros + ? <= ?",
          hold,
          month,
          hold,
          CAP,
        ).rowsWritten === 1
      );
    });
    await this.storage.sync();
    return accepted;
  }

  async refund(month, amount) {
    const result = this.storage.sql.exec(
      "UPDATE months SET micros = micros - ? WHERE month = ?",
      amount,
      month,
    );
    if (result.rowsWritten !== 1) throw Error();
    await this.storage.sync();
  }

  async fetch(request) {
    if (this.active >= 2) return failure(503);
    this.active++;
    try {
      const body = await request.text();
      const output = JSON.parse(body).max_completion_tokens;
      const input = encoder.encode(body).length + 2048;
      const hold = cost(input, output);
      const month = monthNow();
      if (!(await this.reserve(month, hold)))
        return Response.json({ code: "COACH_LIMIT" }, { status: 429, headers });
      if (monthNow() !== month) {
        await this.refund(month, hold);
        return failure(503);
      }

      // Once dispatched, uncertain outcomes retain the entire committed debit.
      const response = await fetch(UPSTREAM, {
        method: "POST",
        redirect: "manual",
        signal: AbortSignal.timeout(45000),
        headers: {
          "Content-Type": "application/json",
          Authorization: "Bearer " + this.key,
        },
        body,
      });
      if (!response.ok) return failure(502);
      const result = await readJson(response, 65536);
      const { prompt_tokens: p, completion_tokens: c } = result.usage ?? {};
      if (
        Number.isSafeInteger(p) &&
        p > 0 &&
        p <= input &&
        Number.isSafeInteger(c) &&
        c >= 0 &&
        c <= output
      ) {
        await this.refund(month, hold - cost(p, c));
      }
      return Response.json(result, { headers });
    } catch {
      return failure(503);
    } finally {
      this.active--;
    }
  }
}
