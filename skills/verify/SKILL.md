---
name: verify
description: Verify Life Compass through authenticated HTTP and MCP only using synthetic accounts.
---

# API verification

Use the disposable local production server and loopback model configuration provisioned by scripts/check. The suite owns ports 35197, 35198 and 55498. Run scripts/check once, through the host's checkrun wrapper where provided. No real user records or production endpoints belong in verification.

The API-only step is the following command on that isolated server, with the model double port free and APP_ORIGIN equal to BASE_URL.

```sh
BASE_URL=http://localhost:35198 APP_ORIGIN=http://localhost:35198 \
  env -u DATABASE_URL -u COACH_API_KEY node --test tests/agent-v2.mjs
```

The driver creates two synthetic owners, issues separate reader, planner and blind grants through authenticated session requests, and uses /api/mcp for the agent workflows. It owns the test-only loopback model during the model case. It requires no browser, database connection or real provider. The app must be configured exclusively for the local test double. Do not use this command on an operator's normal instance.

Require six passing scenarios, including every entry of tests/capabilities.mjs. Check cadence and review rollups, alignment, cited actions, imports and exports, list length, immutable revisions, source withdrawal, blind access denial, missing scores, account isolation and agent performance. Inspect only counts and status. The full check separately verifies SQL immutability, the original nine tools and all published schemas, v1 migration compatibility and rendered workflows.
