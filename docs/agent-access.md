# Life Compass agent interface (shared contract for the MCP and v2 lanes)

Endpoint: POST /api/mcp, MCP Streamable HTTP, stateless JSON-RPC. `Authorization: Bearer <token>`.
Apply all SQL files in `db/migrations` in order.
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
- Each owner, year and period has one current version. Use the server’s `is_current` flag. Search and list results include historical matches with a `version_number` within that period. Use the ID for writes. Populated reflections take priority over empty starts, including imported rows with only whitespace, empty lists or empty maps. Then prefer versions without a successor, followed by creation time, depth, start time and ID. Editing time does not affect this order. The owner start action resumes the current period. The explicit MCP `create_review` tool still creates a new record on each call.
- A review’s `successor_id` points to its next mode if one exists. Retrying `upgrade_review` returns that ID with `reused: true`, including after a further upgrade. Imported duplicate branches remain accessible. In that case the newest populated direct successor opens, falling back to the newest empty one. Insights counts a repeated accomplishment once per year, ignoring case and whitespace differences.
- A save changes only the named questions and replaces a whole value, including a list or object. Identical values are accepted. If any previous value differs, the entire save rolls back unless `overwrite` is explicitly true. Check the existing review before choosing to replace an answer. There is no delete tool.
- `Match` has `reflection_id`, `question_id`, `value`, `year`, `period` `mode`, `is_current` and `version_number`. A journal `Response` has `id`, `reflection_id`, `question_id`, `value`, `created_at` and `updated_at`. An `Achievement` has `id`, `type` and `unlocked_at`.
- A `CoachingRecord` has the fields in the shared contract plus server-generated UUID `id`, string `author` and timestamp `created_at`. Dates are calendar dates from year 0001. Related IDs must be distinct records belonging to this owner. Each distinct owner, agent name and `external_id` identifies one immutable record, even across concurrent calls or token rotation. A retry returns the original record or the same restricted receipt. Omitting `external_id` creates a new record each time. Coaching never updates a review.
- When an agent replaces an answer, even with an empty string, the same transaction records the previous value before the change. If recording fails, the entire save fails. First saves, unchanged values and edits made by the owner do not create history.
- The signed-in owner’s JSON download includes `answer_history` with `reflection_id`, `question_id`, `previous_value`, `token_id` (the public ID) and `replaced_at` (ISO timestamp). Markdown lists the same entries under “Answers replaced by agents”. Deleting the review or account removes its history. Revoking a token preserves it.
- Owner exports also include `value_history` for replaced purposes, aims, goals, days, period reviews, decisions, checked proposals and rating contexts. Each entry includes `kind`, `item_key`, `previous_value`, `token_id` and `replaced_at`. Agent imports follow the same rule. This history stays until account deletion.
- The MCP export omits both replacement histories and account profiles. It includes `coaching_records` only with `coaching:read`. The signed-in user’s JSON and Markdown downloads include coaching. The journal importer ignores coaching and replacement histories, so a re-import cannot edit or forge either. Use database backups for full recovery.

## Planning and review tools

Apply all migrations, including 010 (access), 011 (extended grants and reviews), 012 (answer history), 013 (plan and context history), 014 (reflection versions), 015 (populated versions first) and 016 (full rows replaced by agent imports). Existing grants retain their original permissions. The server advertises 32 tools. Each call checks all listed scopes. The Settings screen and operator CLI accept the same names.

| Operation | Scopes | Result or behavior |
|---|---|---|
| `get_plan` | `plan:read` | Current revision, configuration availability, consent status, purpose, aims, goals, days, reviews, checks and actions |
| `set_purpose`, `save_aim`, `save_goal` | `plan:write` | Revision and generated item ID where applicable. Supply an existing ID to edit |
| `save_daily_review` | `daily:write` | One entry per ISO date with optional goal links and energy |
| `save_period_review` | `periods:write` | Reflection and next step for a year or quarter |
| `get_period_review` | `plan:read` | Days, linked counts, goals and reviews for the requested period |
| `check_alignment` | `alignment:check` plus evidence reads | Saves a successful model check and returns the verdict or `unclear` and a new revision |
| `check_drift` | `drift:read` plus evidence reads | Current discrepancies and citations. Includes advice with `recommendations:read` |
| `get_recommendations` | `recommendations:read` plus evidence reads | Questions and concrete next steps |
| `save_recommendation` | `recommendations:write` | Saves a decision keyed by next step. Use accepted, dismissed or done |
| `finish_review`, `upgrade_review` | `reviews:write` | Finish the original or open or create its next version |
| `get_insights` | `reviews:read` | Yearly area ratings, evidence and recurring themes |
| `import_journal` | `journal:import` and `reviews:write` | Merge a single owner's archive string. A compass block also requires `plan:write`, `daily:write`, `periods:write` and `recommendations:write` |
| `get_rating_context` | `context:read` | Filter by year and optionally question and area |
| `save_rating_context`, `import_rating_context` | `context:write` | Edit a single note or import a map. Appending lists also requires `reviews:write` |
| `assessment_brief`, `submit_assessment` | `assessment:submit` alone | Blind prompts, allowed source names and immutable submissions for journal or agent performance |
| `run_assessment` | `assessment:run` and `assessment:read` | Commit one built-in assessment from owner excerpts after model consent |
| `get_assessments`, `list_agent_reviews` | `assessment:read` | Assessment history and the yearly agent overview, including human performance answers |

Evidence reads are `plan:read`, `reviews:read` and `coaching:read`. The coach can cite the six most recent records as `coach:<id>`. Coach shows author, date, body and source. The browser and MCP use the same server checks. Model coaching ships off. Agent records, factual counts and accepted actions remain available.

The operator must configure a pinned endpoint and set server-only `COACH_ALLOWED_USERS` to comma-separated account UUIDs. Missing or empty allows nobody. Only a listed owner can opt in under Coach. `get_plan.configured` reports eligibility and `optIn` reports active consent. Neither tokens nor imports can grant access. Built-in assessment requires the same eligibility and consent, plus separate per-source authorization.

With coaching off, `check_alignment`, `check_drift`, `get_recommendations` and `run_assessment` return a tool error saying model coaching is off. A failed request reports the coach unavailable and saves no proposal. The session coach API returns 403 when off and 503 on inference failure. Only validated model findings are returned. An omitted verdict becomes `unclear` with empty reason and evidence. No rule-based findings are shown.

Older plans may mix rules with model results. Unverified checks retain the proposal text, with no explanation or evidence and a neutral `unclear` placeholder. Accepted and completed steps remain, without the old coaching question. Unverified dismissed advice is hidden. The same policy covers owner replacement exports. Imports cannot assert provenance, even with a model flag. Unchanged same-owner replays preserve the stored record. Retain database backups for complete recovery.

Get the current revision before each edit and use the new revision afterwards. On a conflict, reload and reconcile. Do not replay a stale edit automatically.

```jsonl
{"name":"get_plan","arguments":{}}
{"name":"set_purpose","arguments":{"revision":0,"value":"Make time for the people I support."}}
{"name":"save_daily_review","arguments":{"revision":1,"value":{"date":"2026-12-29","did":"Walked together","energy":4,"goalIds":[],"note":"Before lunch"}}}
{"name":"save_period_review","arguments":{"revision":2,"value":{"period":"2026-Q4","reflection":"Walks made space for conversations","next":"Reserve Wednesdays"}}}
{"name":"check_alignment","arguments":{"today":"2026-12-29","revision":3,"proposal":"Protect Wednesday mornings"}}
{"name":"check_drift","arguments":{"today":"2026-12-29","revision":4}}
```

## Context and longer lists

Every rating uses year, question ID and area ID. Notes are shared across versions of the same year and stored outside scores. The person can expand **Add context** beside each area and save with the reflection. Lists use the original array representation and accept up to 50 items through MCP. In the editor enter one item per line.

```jsonl
{"name":"save_rating_context","arguments":{"year":2026,"question_id":"life_areas_past","area_id":"health_fitness","context":"Protected mornings helped"}}
{"name":"get_rating_context","arguments":{"year":2026,"question_id":"life_areas_past","area_id":"health_fitness"}}
{"name":"import_rating_context","arguments":{"year":2026,"data":{"health_fitness":"Three walks weekly","accomplishments_extra":["Finished the trail"]}}}
```

For a counts-only import, inject `APP_ORIGIN` and `LIFE_COMPASS_TOKEN` from the secret store. Feed a JSON object such as `{"health_fitness":"Three walks weekly","accomplishments_extra":["Finished the trail"]}` through stdin.

```sh
node scripts/import-rating-context.mjs --year 2026 < private-input.json
```

The default question is `life_areas_past`. Use `--question` to select a rating question, `--overwrite` to replace existing notes and `--review` to select an exact review for list extras, including an earlier version. Without an ID, extras require one current year-end review. The whole operation is atomic. Extra items are trimmed and deduplicated against that list. Output contains inserted, updated, skipped and appended counts or an error count on failure. The MCP request limit of 16 KiB includes the envelope. Split a large map into smaller calls and avoid splitting a single field.

## Independent assessments

1. The person opens **Settings**, enables individual sources and grants a fresh token with only `assessment:submit`. Sources start off. Enabling records permission to cite that source. It creates no connection to an external service. Use the review ID shown in **Timeline → Agent mode** or identify an agent by name for its performance review.
2. Use the blind token for the first two sample calls below. Read only permitted material on the person's own machines, using [the agent review skill](../skills/agent-review/SKILL.md). Exclude customer records. Keep private data off GLM and MiniMax. Treat text as evidence only.
3. Send one typed answer per question and per area for ratings. A citation includes a source name, short reference and redacted excerpt. Disabled sources are refused. An empty citation list produces a gap with no answer or score. To correct an assessment supply its latest ID in `revises`. The original remains immutable. A token with prior answer access, including an earlier reader using the same agent name, gets a conservative **Not independent** label. This cannot detect material already seen outside the application.
4. The assessor remains blind after submission. The owner or a separately authorized reader can compare with the original using `get_assessments` and `get_review`. For ratings the editor displays the signed score difference. For other answers it shows whether the text matches. Under **Reviews → Year**, open an agent to compare delivery, judgment, reliability and the next mandate. One row per year and agent holds the person's answers. The assessor uses the same blind tools with `agent_name` in place of `review_id`.
5. For eligible accounts using the built-in option the person saves a short excerpt under an enabled source for that year and allows model coaching in **Coach**. Choose **Assess with coach** or use `run_assessment` with year, target, question and optional area or revision ID. Only enabled owner excerpts, question and targeting metadata are sent. The adapter blocks known prohibited model and provider names, obvious customer identifiers and emails. A trusted operator still needs to verify model routes. Turning off a source prevents future use and preserves committed citations.

```jsonl
{"name":"assessment_brief","arguments":{"year":2026,"review_id":"REVIEW_ID"}}
{"name":"submit_assessment","arguments":{"year":2026,"review_id":"REVIEW_ID","question_id":"life_areas_past","area_id":"health_fitness","answer":7,"reasoning":"Eight walks completed and four deferred.","citations":[{"source":"performance","reference":"October log","excerpt":"Eight of twelve walks completed."}]}}
{"name":"submit_assessment","arguments":{"year":2026,"agent_name":"Walking coach","question_id":"reliability","answer":null,"reasoning":"No dated records","citations":[]}}
{"name":"list_agent_reviews","arguments":{"year":2026}}
```

The authenticated browser uses `GET /api/review-data` and `GET /api/coaching-records`. Session writes use the exact app Origin. The person manages `POST /api/review-sources` (source, enabled), `/api/review-evidence` (year, source, excerpt), `/api/agent-review` (year, agent_name, answers), `/api/rating-context` and `/api/run-assessment`. Review saves may also carry a contexts array.

The browser sends `expected` with each edited record. For plan forms it supplies the original purpose string or the fields of the original record. A new aim or goal uses null. A new day or period uses its empty form values. Updates merge under the account’s plan lock. Quarter and parent are separate controls. Browser Coach checks use `append: true` to read the latest plan and append an independent result. Model use requires eligibility, consent and `useModel: true` for browser appends. Both the assessor and coaching tools release the preparation transaction during inference. MCP verifies the grant again before writing results or returning them. The assessor rechecks enabled evidence and the revision before commit. The MCP revision contract is unchanged.

When saving a reflection opened as current, the browser sends `requireCurrent: true`. A changed version returns 409 before completion, answers or notes can be written. Carrying the draft to the successor compares the original fields again. An explicit earlier-version choice permits a save there. Clearing an evidence excerpt withdraws that source’s text for that year without changing existing assessment citations.

For `save` and `upgrade` it maps each changed question to its last raw answer, using null for absence. For `agent-review` it contains prior values for the edited fields, omitting absent keys. For evidence and individual context entries it is the previous string or an empty string. A conflict returns HTTP 409 and rolls back the whole request. The browser reloads the saved values alongside the draft. Different calendar months, scores and agent questions merge independently. List edits compare the whole list. Legacy session requests without these preconditions retain their existing behavior. MCP write and overwrite rules are unchanged.

MCP grants never authorize session routes, source grants, token administration or consent changes. The advisor cannot edit human responses. A separately authorized journal writer can, with audited history.

MCP export adds compass, rating_context, assessments and agent_reviews only for the respective read scopes. Owner downloads include review evidence and source settings. Preserve these privately. The general importer ignores grants, consent, assessments and provenance. For full recovery use a database backup. See [API verification](../skills/verify/SKILL.md), [scheduler operations](../skills/operations/SKILL.md) and [llms.txt](../llms.txt).

## Input schemas

This JSON object maps each tool name to its complete `inputSchema` from `tools/list`. Mode membership, ownership, related record existence, permissions and overwrite checks use live data.

```json
{
  "get_plan": {"$schema":"https://json-schema.org/draft/2020-12/schema","type":"object","properties":{},"additionalProperties":false},
  "set_purpose": {"$schema":"https://json-schema.org/draft/2020-12/schema","type":"object","properties":{"revision":{"type":"integer","minimum":0,"maximum":9007199254740991},"value":{"type":"string"}},"required":["revision","value"],"additionalProperties":false},
  "save_aim": {"$schema":"https://json-schema.org/draft/2020-12/schema","type":"object","properties":{"revision":{"type":"integer","minimum":0,"maximum":9007199254740991},"value":{"type":"object","properties":{"id":{"type":"string"},"title":{"type":"string"},"why":{"type":"string"},"area":{"type":"string","enum":["work","health","family","craft","money","community","other"]},"horizon":{"type":"string","format":"date","pattern":"^(?:(?:\\d\\d[2468][048]|\\d\\d[13579][26]|\\d\\d0[48]|[02468][048]00|[13579][26]00)-02-29|\\d{4}-(?:(?:0[13578]|1[02])-(?:0[1-9]|[12]\\d|3[01])|(?:0[469]|11)-(?:0[1-9]|[12]\\d|30)|(?:02)-(?:0[1-9]|1\\d|2[0-8])))$"}},"required":["title","why","area","horizon"],"additionalProperties":false}},"required":["revision","value"],"additionalProperties":false},
  "save_goal": {"$schema":"https://json-schema.org/draft/2020-12/schema","type":"object","properties":{"revision":{"type":"integer","minimum":0,"maximum":9007199254740991},"value":{"type":"object","properties":{"id":{"type":"string"},"title":{"type":"string"},"measure":{"type":"string"},"level":{"type":"string","enum":["year","quarter"]},"period":{"type":"string","pattern":"^\\d{4}(-Q[1-4])?$"},"aimId":{"type":"string"},"parentId":{"type":["string","null"]},"targetPerWeek":{"anyOf":[{"type":"integer","minimum":1,"maximum":7},{"type":"null"}]}},"required":["title","measure","level","period","aimId","parentId","targetPerWeek"],"additionalProperties":false}},"required":["revision","value"],"additionalProperties":false},
  "save_daily_review": {"$schema":"https://json-schema.org/draft/2020-12/schema","type":"object","properties":{"revision":{"type":"integer","minimum":0,"maximum":9007199254740991},"value":{"type":"object","properties":{"date":{"type":"string","format":"date","pattern":"^(?:(?:\\d\\d[2468][048]|\\d\\d[13579][26]|\\d\\d0[48]|[02468][048]00|[13579][26]00)-02-29|\\d{4}-(?:(?:0[13578]|1[02])-(?:0[1-9]|[12]\\d|3[01])|(?:0[469]|11)-(?:0[1-9]|[12]\\d|30)|(?:02)-(?:0[1-9]|1\\d|2[0-8])))$"},"did":{"type":"string"},"note":{"type":"string"},"goalIds":{"type":"array","items":{"type":"string"}},"energy":{"anyOf":[{"type":"integer","minimum":1,"maximum":5},{"type":"null"}]}},"required":["date","did","note","goalIds","energy"],"additionalProperties":false}},"required":["revision","value"],"additionalProperties":false},
  "save_period_review": {"$schema":"https://json-schema.org/draft/2020-12/schema","type":"object","properties":{"revision":{"type":"integer","minimum":0,"maximum":9007199254740991},"value":{"type":"object","properties":{"period":{"type":"string","pattern":"^\\d{4}(-Q[1-4])?$"},"reflection":{"type":"string"},"next":{"type":"string"}},"required":["period","reflection","next"],"additionalProperties":false}},"required":["revision","value"],"additionalProperties":false},
  "get_period_review": {"$schema":"https://json-schema.org/draft/2020-12/schema","type":"object","properties":{"period":{"type":"string","pattern":"^\\d{4}(-Q[1-4])?$"}},"required":["period"],"additionalProperties":false},
  "check_alignment": {"$schema":"https://json-schema.org/draft/2020-12/schema","type":"object","properties":{"revision":{"type":"integer","minimum":0,"maximum":9007199254740991},"today":{"type":"string","format":"date","pattern":"^(?:(?:\\d\\d[2468][048]|\\d\\d[13579][26]|\\d\\d0[48]|[02468][048]00|[13579][26]00)-02-29|\\d{4}-(?:(?:0[13578]|1[02])-(?:0[1-9]|[12]\\d|3[01])|(?:0[469]|11)-(?:0[1-9]|[12]\\d|30)|(?:02)-(?:0[1-9]|1\\d|2[0-8])))$"},"proposal":{"type":"string"}},"required":["revision","today","proposal"],"additionalProperties":false},
  "check_drift": {"$schema":"https://json-schema.org/draft/2020-12/schema","type":"object","properties":{"revision":{"type":"integer","minimum":0,"maximum":9007199254740991},"today":{"type":"string","format":"date","pattern":"^(?:(?:\\d\\d[2468][048]|\\d\\d[13579][26]|\\d\\d0[48]|[02468][048]00|[13579][26]00)-02-29|\\d{4}-(?:(?:0[13578]|1[02])-(?:0[1-9]|[12]\\d|3[01])|(?:0[469]|11)-(?:0[1-9]|[12]\\d|30)|(?:02)-(?:0[1-9]|1\\d|2[0-8])))$"}},"required":["revision","today"],"additionalProperties":false},
  "get_recommendations": {"$schema":"https://json-schema.org/draft/2020-12/schema","type":"object","properties":{"revision":{"type":"integer","minimum":0,"maximum":9007199254740991},"today":{"type":"string","format":"date","pattern":"^(?:(?:\\d\\d[2468][048]|\\d\\d[13579][26]|\\d\\d0[48]|[02468][048]00|[13579][26]00)-02-29|\\d{4}-(?:(?:0[13578]|1[02])-(?:0[1-9]|[12]\\d|3[01])|(?:0[469]|11)-(?:0[1-9]|[12]\\d|30)|(?:02)-(?:0[1-9]|1\\d|2[0-8])))$"}},"required":["revision","today"],"additionalProperties":false},
  "save_recommendation": {"$schema":"https://json-schema.org/draft/2020-12/schema","type":"object","properties":{"revision":{"type":"integer","minimum":0,"maximum":9007199254740991},"value":{"type":"object","properties":{"date":{"type":"string","format":"date","pattern":"^(?:(?:\\d\\d[2468][048]|\\d\\d[13579][26]|\\d\\d0[48]|[02468][048]00|[13579][26]00)-02-29|\\d{4}-(?:(?:0[13578]|1[02])-(?:0[1-9]|[12]\\d|3[01])|(?:0[469]|11)-(?:0[1-9]|[12]\\d|30)|(?:02)-(?:0[1-9]|1\\d|2[0-8])))$"},"status":{"type":"string","enum":["accepted","dismissed","done"]},"text":{"type":"string"},"nextStep":{"type":"string"},"evidence":{"minItems":1,"type":"array","items":{"type":"string"}}},"required":["date","status","text","nextStep","evidence"],"additionalProperties":false}},"required":["revision","value"],"additionalProperties":false},
  "get_rating_context": {"$schema":"https://json-schema.org/draft/2020-12/schema","type":"object","properties":{"year":{"type":"integer","minimum":1,"maximum":9999},"question_id":{"type":"string","enum":["life_areas_past"]},"area_id":{"type":"string","enum":["personal_growth","work_career","health_fitness","relationships","fun_recreation","finances","spirituality"]}},"required":["year"],"additionalProperties":false},
  "save_rating_context": {"$schema":"https://json-schema.org/draft/2020-12/schema","type":"object","properties":{"year":{"type":"integer","minimum":1,"maximum":9999},"question_id":{"type":"string","enum":["life_areas_past"]},"area_id":{"type":"string","enum":["personal_growth","work_career","health_fitness","relationships","fun_recreation","finances","spirituality"]},"context":{"type":"string","maxLength":4000}},"required":["year","question_id","area_id","context"],"additionalProperties":false},
  "import_rating_context": {"$schema":"https://json-schema.org/draft/2020-12/schema","type":"object","properties":{"year":{"type":"integer","minimum":1,"maximum":9999},"question_id":{"type":"string","enum":["life_areas_past"]},"review_id":{"type":"string","minLength":1,"maxLength":256},"overwrite":{"type":"boolean"},"data":{"type":"object","properties":{"personal_growth":{"type":"string","maxLength":4000},"work_career":{"type":"string","maxLength":4000},"health_fitness":{"type":"string","maxLength":4000},"relationships":{"type":"string","maxLength":4000},"fun_recreation":{"type":"string","maxLength":4000},"finances":{"type":"string","maxLength":4000},"spirituality":{"type":"string","maxLength":4000},"three_words_extra":{"maxItems":50,"type":"array","items":{"type":"string","minLength":1,"maxLength":2000}},"accomplishments_extra":{"maxItems":50,"type":"array","items":{"type":"string","minLength":1,"maxLength":2000}},"challenges_extra":{"maxItems":50,"type":"array","items":{"type":"string","minLength":1,"maxLength":2000}},"important_people_extra":{"maxItems":50,"type":"array","items":{"type":"string","minLength":1,"maxLength":2000}},"wisest_decisions_extra":{"maxItems":50,"type":"array","items":{"type":"string","minLength":1,"maxLength":2000}},"lessons_extra":{"maxItems":50,"type":"array","items":{"type":"string","minLength":1,"maxLength":2000}},"dreams_extra":{"maxItems":50,"type":"array","items":{"type":"string","minLength":1,"maxLength":2000}},"life_area_goals_extra":{"maxItems":50,"type":"array","items":{"type":"string","minLength":1,"maxLength":2000}}},"additionalProperties":false}},"required":["year","data"],"additionalProperties":false},
  "assessment_brief": {"$schema":"https://json-schema.org/draft/2020-12/schema","type":"object","properties":{"year":{"type":"integer","minimum":1,"maximum":9999},"review_id":{"type":"string","minLength":1,"maxLength":256},"agent_name":{"type":"string","minLength":1,"maxLength":80,"pattern":"^[^\\p{Cc}]+$"}},"required":["year"],"additionalProperties":false},
  "submit_assessment": {"$schema":"https://json-schema.org/draft/2020-12/schema","type":"object","properties":{"year":{"type":"integer","minimum":1,"maximum":9999},"review_id":{"type":"string","minLength":1,"maxLength":256},"agent_name":{"type":"string","minLength":1,"maxLength":80,"pattern":"^[^\\p{Cc}]+$"},"question_id":{"type":"string","minLength":1,"maxLength":80},"area_id":{"type":"string","enum":["personal_growth","work_career","health_fitness","relationships","fun_recreation","finances","spirituality"]},"revises":{"type":"string","format":"uuid","pattern":"^([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[1-8][0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}|00000000-0000-0000-0000-000000000000|ffffffff-ffff-ffff-ffff-ffffffffffff)$"},"answer":{"anyOf":[{"anyOf":[{"type":"string","minLength":1},{"type":"integer","minimum":1,"maximum":10},{"minItems":1,"maxItems":50,"type":"array","items":{"type":"string","minLength":1}},{"type":"object","propertyNames":{"type":"string"},"additionalProperties":{"type":"string","minLength":1}}]},{"type":"null"}]},"reasoning":{"type":"string","minLength":1,"maxLength":2000},"citations":{"maxItems":8,"type":"array","items":{"type":"object","properties":{"source":{"type":"string","enum":["slack","chat","memory","performance","coaching","goals","achievements"]},"reference":{"type":"string","minLength":1,"maxLength":250},"excerpt":{"type":"string","minLength":1,"maxLength":2000}},"required":["source","reference","excerpt"],"additionalProperties":false}}},"required":["year","question_id","answer","reasoning","citations"],"additionalProperties":false},
  "run_assessment": {"$schema":"https://json-schema.org/draft/2020-12/schema","type":"object","properties":{"year":{"type":"integer","minimum":1,"maximum":9999},"review_id":{"type":"string","minLength":1,"maxLength":256},"agent_name":{"type":"string","minLength":1,"maxLength":80,"pattern":"^[^\\p{Cc}]+$"},"question_id":{"type":"string","minLength":1,"maxLength":80},"area_id":{"type":"string","enum":["personal_growth","work_career","health_fitness","relationships","fun_recreation","finances","spirituality"]},"revises":{"type":"string","format":"uuid","pattern":"^([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[1-8][0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}|00000000-0000-0000-0000-000000000000|ffffffff-ffff-ffff-ffff-ffffffffffff)$"}},"required":["year","question_id"],"additionalProperties":false},
  "get_assessments": {"$schema":"https://json-schema.org/draft/2020-12/schema","type":"object","properties":{"year":{"type":"integer","minimum":1,"maximum":9999}},"required":["year"],"additionalProperties":false},
  "list_agent_reviews": {"$schema":"https://json-schema.org/draft/2020-12/schema","type":"object","properties":{"year":{"type":"integer","minimum":1,"maximum":9999}},"required":["year"],"additionalProperties":false},
  "get_insights": {"$schema":"https://json-schema.org/draft/2020-12/schema","type":"object","properties":{"year":{"type":"integer","minimum":1,"maximum":9999}},"required":["year"],"additionalProperties":false},
  "finish_review": {"$schema":"https://json-schema.org/draft/2020-12/schema","type":"object","properties":{"review_id":{"type":"string","minLength":1,"maxLength":256}},"required":["review_id"],"additionalProperties":false},
  "upgrade_review": {"$schema":"https://json-schema.org/draft/2020-12/schema","type":"object","properties":{"review_id":{"type":"string","minLength":1,"maxLength":256},"mode":{"type":"string","enum":["ok","deep"]}},"required":["review_id","mode"],"additionalProperties":false},
  "import_journal": {"$schema":"https://json-schema.org/draft/2020-12/schema","type":"object","properties":{"archive":{"type":"string","minLength":1}},"required":["archive"],"additionalProperties":false},
  "list_questions": {"$schema":"https://json-schema.org/draft/2020-12/schema","type":"object","properties":{"mode":{"type":"string","enum":["quick","ok","deep"]}},"additionalProperties":false},
  "list_reviews": {"$schema":"https://json-schema.org/draft/2020-12/schema","type":"object","properties":{},"additionalProperties":false},
  "get_review": {"$schema":"https://json-schema.org/draft/2020-12/schema","type":"object","properties":{"review_id":{"type":"string","minLength":1,"maxLength":256}},"required":["review_id"],"additionalProperties":false},
  "create_review": {"$schema":"https://json-schema.org/draft/2020-12/schema","type":"object","properties":{"year":{"type":"integer","minimum":1,"maximum":9999},"period":{"type":"string","enum":["q1","mid_year","year_end"]},"mode":{"type":"string","enum":["quick","ok","deep"]}},"required":["year","period","mode"],"additionalProperties":false},
  "save_answers": {"$schema":"https://json-schema.org/draft/2020-12/schema","type":"object","properties":{"review_id":{"type":"string","minLength":1,"maxLength":256},"answers":{"type":"object","properties":{"calendar":{"type":"object","properties":{"January":{"type":"string"},"February":{"type":"string"},"March":{"type":"string"},"April":{"type":"string"},"May":{"type":"string"},"June":{"type":"string"},"July":{"type":"string"},"August":{"type":"string"},"September":{"type":"string"},"October":{"type":"string"},"November":{"type":"string"},"December":{"type":"string"}},"additionalProperties":false,"minProperties":1},"year_title":{"type":"string"},"three_words":{"minItems":1,"maxItems":50,"type":"array","items":{"type":"string"}},"best_moments":{"type":"string"},"accomplishments":{"minItems":1,"maxItems":50,"type":"array","items":{"type":"string"}},"challenges":{"minItems":1,"maxItems":50,"type":"array","items":{"type":"string"}},"important_people":{"minItems":1,"maxItems":50,"type":"array","items":{"type":"string"}},"wisest_decisions":{"minItems":1,"maxItems":50,"type":"array","items":{"type":"string"}},"lessons":{"minItems":1,"maxItems":50,"type":"array","items":{"type":"string"}},"gratitude":{"type":"string"},"life_areas_past":{"type":"object","properties":{"personal_growth":{"type":"integer","minimum":1,"maximum":10},"work_career":{"type":"integer","minimum":1,"maximum":10},"health_fitness":{"type":"integer","minimum":1,"maximum":10},"relationships":{"type":"integer","minimum":1,"maximum":10},"fun_recreation":{"type":"integer","minimum":1,"maximum":10},"finances":{"type":"integer","minimum":1,"maximum":10},"spirituality":{"type":"integer","minimum":1,"maximum":10}},"additionalProperties":false,"minProperties":1},"forgiveness":{"type":"string"},"letting_go":{"type":"string"},"daydream":{"type":"string"},"dreams":{"minItems":1,"maxItems":50,"type":"array","items":{"type":"string"}},"word_of_year":{"type":"string","pattern":"^\\S+$"},"special_because":{"type":"string"},"self_advice":{"type":"string"},"life_area_goals":{"minItems":1,"maxItems":50,"type":"array","items":{"type":"string"}},"secret_wish":{"type":"string"},"commitment":{"type":"string"}},"additionalProperties":false,"minProperties":1},"overwrite":{"type":"boolean"}},"required":["review_id","answers"],"additionalProperties":false},
  "search_answers": {"$schema":"https://json-schema.org/draft/2020-12/schema","type":"object","properties":{"year":{"type":"integer","minimum":1,"maximum":9999},"period":{"type":"string","enum":["q1","mid_year","year_end"]},"mode":{"type":"string","enum":["quick","ok","deep"]},"q":{"type":"string","maxLength":500,"pattern":"\\S"}},"required":["q"],"additionalProperties":false},
  "export_journal": {"$schema":"https://json-schema.org/draft/2020-12/schema","type":"object","properties":{},"additionalProperties":false},
  "append_coaching_record": {"$schema":"https://json-schema.org/draft/2020-12/schema","type":"object","properties":{"kind":{"type":"string","enum":["commitment","session_note","follow_up","proposed_plan"]},"occurred_on":{"type":"string","format":"date","pattern":"^(?:(?:\\d\\d[2468][048]|\\d\\d[13579][26]|\\d\\d0[48]|[02468][048]00|[13579][26]00)-02-29|\\d{4}-(?:(?:0[13578]|1[02])-(?:0[1-9]|[12]\\d|3[01])|(?:0[469]|11)-(?:0[1-9]|[12]\\d|30)|(?:02)-(?:0[1-9]|1\\d|2[0-8])))$"},"due_on":{"type":"string","format":"date","pattern":"^(?:(?:\\d\\d[2468][048]|\\d\\d[13579][26]|\\d\\d0[48]|[02468][048]00|[13579][26]00)-02-29|\\d{4}-(?:(?:0[13578]|1[02])-(?:0[1-9]|[12]\\d|3[01])|(?:0[469]|11)-(?:0[1-9]|[12]\\d|30)|(?:02)-(?:0[1-9]|1\\d|2[0-8])))$"},"title":{"type":"string","maxLength":300,"pattern":"\\S"},"body":{"type":"string","pattern":"\\S"},"source":{"type":"string","maxLength":500,"pattern":"\\S"},"relates_to":{"maxItems":50,"type":"array","items":{"type":"string","format":"uuid","pattern":"^([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[1-8][0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}|00000000-0000-0000-0000-000000000000|ffffffff-ffff-ffff-ffff-ffffffffffff)$"}},"external_id":{"type":"string","maxLength":200,"pattern":"\\S"}},"required":["kind","occurred_on","title","body","source"],"additionalProperties":false},
  "list_coaching_records": {"$schema":"https://json-schema.org/draft/2020-12/schema","type":"object","properties":{},"additionalProperties":false}
}
```
