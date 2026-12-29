# Life Compass agent interface (shared contract for the MCP and v2 lanes)

Endpoint: POST /api/mcp, MCP Streamable HTTP, stateless JSON-RPC. `Authorization: Bearer <token>`.
Migration: db/migrations/010_agent_access.sql (v2 uses 004-009).
Tools in the first release: list_questions, list_reviews, get_review, create_review, save_answers, search_answers, export_journal, append_coaching_record, list_coaching_records.
Coaching record: {id, kind: "commitment"|"session_note"|"follow_up"|"proposed_plan", occurred_on: "YYYY-MM-DD", due_on?: "YYYY-MM-DD", title, body, source: "where it came from", relates_to?: [record ids], external_id?: "caller idempotency key"}. The server sets author (the token's agent name) and created_at.
Scopes: reviews:read, reviews:write, coaching:read, coaching:append.

## Give an agent access

Sign in, open **Settings**, enter an agent name and select the permissions and lifetime. Choose **Create token** and copy the value directly into the client's secret store. **Done** dismisses the only display of the secret. The token list shows names, short IDs, scopes and expiry. **Refresh** updates the latest 30 activity entries. **Revoke** ends future use of that token.

An operator with an existing `DATABASE_URL` can issue a token for a registered login email. Use a private destination for stdout. This example uses a synthetic account and a new file.

```sh
umask 077
destination=$(mktemp)
node scripts/agent-token.mjs --email owner@example.test --agent "Walking coach" \
  --scopes reviews:read,coaching:append --days 7 > "$destination"
```

The command refuses a terminal and writes only the new token and a newline on success. Transfer it to the intended client’s secret store and remove the temporary copy. Names are trimmed, case sensitive and limited to 80 characters. Use a distinct name for each agent. Select at least one scope and an integer lifetime of 1–365 days. Reissuing a token with the same name preserves the agent’s coaching retry keys. Revoke old tokens separately.

## Connect

Send one JSON-RPC 2.0 message per POST with `Content-Type: application/json`, `Accept: application/json, text/event-stream` and the bearer header. Supply the negotiated `MCP-Protocol-Version` on subsequent requests. The supported versions are `2025-11-25`, `2025-06-18` and `2025-03-26`. There is no session ID or persistent event stream. If the client sends an Origin, it must match the app. Cookies confer no MCP access.

Send the following messages separately, in order. The initialized notification receives HTTP 202 with an empty body.

```jsonl
{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-11-25","capabilities":{},"clientInfo":{"name":"walking-coach","version":"1"}}}
{"jsonrpc":"2.0","method":"notifications/initialized"}
{"jsonrpc":"2.0","id":2,"method":"tools/list","params":{}}
{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"list_questions","arguments":{"mode":"quick"}}}
```

Read `result.structuredContent` or parse the same JSON from `result.content[0].text`. Check `result.isError` before parsing. Tool failures such as a missing scope, unavailable review or overwrite conflict return `isError: true` and a short message. Malformed JSON, invalid requests, unknown methods and unknown tools return JSON-RPC errors. HTTP 401 covers missing, expired, revoked or unknown credentials. HTTP 413 means the request exceeded 16 KiB. HTTP 429 means this token exhausted 60 requests in 60 seconds, including discovery and notifications. Respect `Retry-After`.

## Tool examples and result shapes

The examples below are `tools/call` params. Replace sample IDs with IDs returned by the server. The token selects the owner on every call.

| Tool | Required scope | Successful structured result |
| --- | --- | --- |
| `list_questions` | `reviews:read` | `{questions: Question[]}` with all prompts or just the requested mode |
| `list_reviews` | `reviews:read` | `{reviews: Review[]}` in timeline order, including previous versions |
| `get_review` | `reviews:read` | `{review: Review & {answers: Record<question_id, value>}}` |
| `create_review` | `reviews:write` | `{review_id: string}` for a new review on each call |
| `save_answers` | `reviews:write` | `{review_id: string, saved: string[]}` with saved question IDs |
| `search_answers` | `reviews:read` | `{matches: Match[]}` using the journal keyword search |
| `export_journal` | `reviews:read` | `{schemaVersion: 1, reflections: Review[], responses: Response[], achievements: Achievement[], coaching_records?: CoachingRecord[]}` |
| `append_coaching_record` | `coaching:append` | `{record: CoachingRecord}` with `coaching:read`. Otherwise `{record: {id, author, created_at}}` |
| `list_coaching_records` | `coaching:read` | `{records: CoachingRecord[]}` in reverse creation order |

```jsonl
{"name":"list_questions","arguments":{"mode":"deep"}}
{"name":"list_reviews","arguments":{}}
{"name":"create_review","arguments":{"year":2026,"period":"year_end","mode":"deep"}}
{"name":"get_review","arguments":{"review_id":"fe506720-f1dc-4277-8b14-97073ece276f"}}
{"name":"save_answers","arguments":{"review_id":"fe506720-f1dc-4277-8b14-97073ece276f","answers":{"calendar":{"May":"First hike"},"year_title":"New trails","three_words":["steady","kind","curious"],"gratitude":"Time outside","life_areas_past":{"health_fitness":8},"word_of_year":"Patience"}}}
{"name":"save_answers","arguments":{"review_id":"fe506720-f1dc-4277-8b14-97073ece276f","answers":{"word_of_year":"Focus"},"overwrite":true}}
{"name":"search_answers","arguments":{"q":"hike","year":2026,"period":"year_end","mode":"deep"}}
{"name":"append_coaching_record","arguments":{"kind":"commitment","occurred_on":"2026-12-29","due_on":"2027-01-05","title":"Morning walk","body":"Walk for ten minutes on Tuesday.","source":"December check-in","external_id":"walk-01"}}
{"name":"append_coaching_record","arguments":{"kind":"follow_up","occurred_on":"2027-01-05","title":"Check in","body":"Ask how the walk went.","source":"Weekly check-in","relates_to":["980edc42-bde9-4bcc-bb52-55578d46d440"],"external_id":"walk-02"}}
{"name":"list_coaching_records","arguments":{}}
{"name":"export_journal","arguments":{}}
```

- `Question` includes string `id`, `title`, `prompt`, a `past` or `future` section, `type`, `modes` and optional `listCount`, `quote` and `placeholder`. Use IDs returned for the review’s mode. Text and textarea answers are strings, a word is a single non-whitespace string, and lists contain one through `listCount` strings. Calendar and rating objects accept nonempty subsets of the keys below.
- `Review.id` is the `review_id` argument. Imported IDs may be non-UUID strings. Reviews include `year`, `period`, `period_label`, `mode`, `progress`, `completed`, `upgraded_from`, `started_at`, `completed_at`, `created_at` and `updated_at`. Labels, predecessor IDs and some dates may be null. Timestamps are ISO strings. Journal rows can include imported metadata.
- A save changes only the named questions and replaces a whole value, including a list or object. Identical values are accepted. If any previous value differs, the entire save rolls back unless `overwrite` is explicitly true. Check the existing review before choosing to replace an answer. There is no delete tool.
- `Match` has `reflection_id`, `question_id`, `value`, `year`, `period` and `mode`. A journal `Response` has `id`, `reflection_id`, `question_id`, `value`, `created_at` and `updated_at`. An `Achievement` has `id`, `type` and `unlocked_at`.
- A `CoachingRecord` has the fields in the shared contract plus server-generated UUID `id`, string `author` and timestamp `created_at`. Dates are calendar dates from year 0001. Related IDs must be distinct records belonging to this owner. Each distinct owner, agent name and `external_id` identifies one immutable record, even across concurrent calls or token rotation. A retry returns the original record or the same restricted receipt. Omitting `external_id` creates a new record each time. Coaching never updates a review.
- When an agent replaces an answer, even with an empty string, the same transaction records the previous value before the change. If recording fails, the entire save fails. First saves, unchanged values and edits made by the owner do not create history.
- The signed-in owner’s JSON download includes `answer_history` with `reflection_id`, `question_id`, `previous_value`, `token_id` (the public ID) and `replaced_at` (ISO timestamp). Markdown lists the same entries under “Answers replaced by agents”. Deleting the review or account removes its history. Revoking a token preserves it.
- The MCP export omits answer history and account profiles. It includes `coaching_records` only with `coaching:read`. The signed-in user’s JSON and Markdown downloads include coaching. The journal importer ignores coaching and answer history, so a re-import cannot edit or forge either. Use database backups for full recovery.

## Input schemas

This JSON object maps each tool name to its complete `inputSchema` from `tools/list`. Mode membership, ownership, related record existence, permissions and overwrite checks use live data.

```json
{
  "list_questions": {
    "$schema": "https://json-schema.org/draft/2020-12/schema",
    "type": "object",
    "properties": {"mode": {"type": "string", "enum": ["quick", "ok", "deep"]}},
    "additionalProperties": false
  },
  "list_reviews": {
    "$schema": "https://json-schema.org/draft/2020-12/schema",
    "type": "object",
    "properties": {},
    "additionalProperties": false
  },
  "get_review": {
    "$schema": "https://json-schema.org/draft/2020-12/schema",
    "type": "object",
    "properties": {"review_id": {"type": "string", "minLength": 1, "maxLength": 256}},
    "required": ["review_id"],
    "additionalProperties": false
  },
  "create_review": {
    "$schema": "https://json-schema.org/draft/2020-12/schema",
    "type": "object",
    "properties": {
      "year": {"type": "integer", "minimum": 1, "maximum": 9999},
      "period": {"type": "string", "enum": ["q1", "mid_year", "year_end"]},
      "mode": {"type": "string", "enum": ["quick", "ok", "deep"]}
    },
    "required": ["year", "period", "mode"],
    "additionalProperties": false
  },
  "save_answers": {
    "$schema": "https://json-schema.org/draft/2020-12/schema",
    "type": "object",
    "properties": {
      "review_id": {"type": "string", "minLength": 1, "maxLength": 256},
      "answers": {
        "type": "object",
        "properties": {
          "calendar": {
            "type": "object",
            "properties": {
              "January": {"type": "string"},
              "February": {"type": "string"},
              "March": {"type": "string"},
              "April": {"type": "string"},
              "May": {"type": "string"},
              "June": {"type": "string"},
              "July": {"type": "string"},
              "August": {"type": "string"},
              "September": {"type": "string"},
              "October": {"type": "string"},
              "November": {"type": "string"},
              "December": {"type": "string"}
            },
            "additionalProperties": false,
            "minProperties": 1
          },
          "year_title": {"type": "string"},
          "three_words": {"minItems": 1, "maxItems": 3, "type": "array", "items": {"type": "string"}},
          "best_moments": {"type": "string"},
          "accomplishments": {"minItems": 1, "maxItems": 3, "type": "array", "items": {"type": "string"}},
          "challenges": {"minItems": 1, "maxItems": 3, "type": "array", "items": {"type": "string"}},
          "important_people": {"minItems": 1, "maxItems": 3, "type": "array", "items": {"type": "string"}},
          "wisest_decisions": {"minItems": 1, "maxItems": 3, "type": "array", "items": {"type": "string"}},
          "lessons": {"minItems": 1, "maxItems": 3, "type": "array", "items": {"type": "string"}},
          "gratitude": {"type": "string"},
          "life_areas_past": {
            "type": "object",
            "properties": {
              "personal_growth": {"type": "integer", "minimum": 1, "maximum": 10},
              "work_career": {"type": "integer", "minimum": 1, "maximum": 10},
              "health_fitness": {"type": "integer", "minimum": 1, "maximum": 10},
              "relationships": {"type": "integer", "minimum": 1, "maximum": 10},
              "fun_recreation": {"type": "integer", "minimum": 1, "maximum": 10},
              "finances": {"type": "integer", "minimum": 1, "maximum": 10},
              "spirituality": {"type": "integer", "minimum": 1, "maximum": 10}
            },
            "additionalProperties": false,
            "minProperties": 1
          },
          "forgiveness": {"type": "string"},
          "letting_go": {"type": "string"},
          "daydream": {"type": "string"},
          "dreams": {"minItems": 1, "maxItems": 3, "type": "array", "items": {"type": "string"}},
          "word_of_year": {"type": "string", "pattern": "^\\S+$"},
          "special_because": {"type": "string"},
          "self_advice": {"type": "string"},
          "life_area_goals": {"minItems": 1, "maxItems": 7, "type": "array", "items": {"type": "string"}},
          "secret_wish": {"type": "string"},
          "commitment": {"type": "string"}
        },
        "additionalProperties": false,
        "minProperties": 1
      },
      "overwrite": {"type": "boolean"}
    },
    "required": ["review_id", "answers"],
    "additionalProperties": false
  },
  "search_answers": {
    "$schema": "https://json-schema.org/draft/2020-12/schema",
    "type": "object",
    "properties": {
      "year": {"type": "integer", "minimum": 1, "maximum": 9999},
      "period": {"type": "string", "enum": ["q1", "mid_year", "year_end"]},
      "mode": {"type": "string", "enum": ["quick", "ok", "deep"]},
      "q": {"type": "string", "maxLength": 500, "pattern": "\\S"}
    },
    "required": ["q"],
    "additionalProperties": false
  },
  "export_journal": {
    "$schema": "https://json-schema.org/draft/2020-12/schema",
    "type": "object",
    "properties": {},
    "additionalProperties": false
  },
  "append_coaching_record": {
    "$schema": "https://json-schema.org/draft/2020-12/schema",
    "type": "object",
    "properties": {
      "kind": {"type": "string", "enum": ["commitment", "session_note", "follow_up", "proposed_plan"]},
      "occurred_on": {
        "type": "string",
        "format": "date",
        "pattern": "^(?:(?:\\d\\d[2468][048]|\\d\\d[13579][26]|\\d\\d0[48]|[02468][048]00|[13579][26]00)-02-29|\\d{4}-(?:(?:0[13578]|1[02])-(?:0[1-9]|[12]\\d|3[01])|(?:0[469]|11)-(?:0[1-9]|[12]\\d|30)|(?:02)-(?:0[1-9]|1\\d|2[0-8])))$"
      },
      "due_on": {
        "type": "string",
        "format": "date",
        "pattern": "^(?:(?:\\d\\d[2468][048]|\\d\\d[13579][26]|\\d\\d0[48]|[02468][048]00|[13579][26]00)-02-29|\\d{4}-(?:(?:0[13578]|1[02])-(?:0[1-9]|[12]\\d|3[01])|(?:0[469]|11)-(?:0[1-9]|[12]\\d|30)|(?:02)-(?:0[1-9]|1\\d|2[0-8])))$"
      },
      "title": {"type": "string", "maxLength": 300, "pattern": "\\S"},
      "body": {"type": "string", "pattern": "\\S"},
      "source": {"type": "string", "maxLength": 500, "pattern": "\\S"},
      "relates_to": {
        "maxItems": 50,
        "type": "array",
        "items": {
          "type": "string",
          "format": "uuid",
          "pattern": "^([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[1-8][0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}|00000000-0000-0000-0000-000000000000|ffffffff-ffff-ffff-ffff-ffffffffffff)$"
        }
      },
      "external_id": {"type": "string", "maxLength": 200, "pattern": "\\S"}
    },
    "required": ["kind", "occurred_on", "title", "body", "source"],
    "additionalProperties": false
  },
  "list_coaching_records": {
    "$schema": "https://json-schema.org/draft/2020-12/schema",
    "type": "object",
    "properties": {},
    "additionalProperties": false
  }
}
```
