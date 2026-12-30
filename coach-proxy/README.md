# Life Compass coach proxy

The app sends one authenticated POST to `https://lifecompass-coach-proxy.heraldplatforms.workers.dev/v1/chat/completions`. Only the Worker holds the OpenAI project key. The public handler checks a bearer token against its SHA-256 digest before reading any body, then reconstructs the two text messages and the adapter's standard settings. It accepts up to 128 KiB and 8,192 completion tokens. The app requests 4,096. There is no second route, fallback, stream or retry.

## Local verification

Run from the repository root with Node 22. The verifier should run this focused check in addition to the application's normal check. The pinned Miniflare tool is test-only. The Worker has no package dependencies. All upstream requests terminate at the in-process fake.

```sh
(
  set -eu
  tools=$(mktemp -d)
  trap 'rm -r -- "$tools"' EXIT
  npm install --prefix "$tools" --no-audit --no-fund --ignore-scripts miniflare@4.20250523.0
  NODE_PATH="$tools/node_modules" node --test --test-timeout=30000 coach-proxy/test.mjs
)
```

The tests exercise workerd and SQLite with a test-only clock and storage fixture. They cover authentication, allowlists, request parity, redirects, concurrent reservations, restart, month rollover, missing usage and ledger faults. The app tests in `tests/coach-v2.mjs` and `tests/coach-budget.mjs` cover the actual adapter request and local charge on refusal.

## Meter and recovery

One SQLite Durable Object named `global` holds only a UTC month and cumulative micro-dollars per row. Its two concurrent slots share a $15 limit. The initial December 2026 debit is **1,741,231** micro-dollars. The final record for each of 163 scoring IDs totals $1.7412305, rounded up once. Apply the same charge once in PostgreSQL. The two ledgers independently enforce the same ceiling.

Before dispatch the object commits the full output allowance at $10 per million tokens and the UTF-8 byte length of the rebuilt body plus 2,048 framing tokens at $2.50 per million. It waits for durable writes, then rechecks the UTC month. A rollover before dispatch cancels the request and returns that debit. Settlement always credits the original month. Uncertain outcomes, including redirects, upstream errors, malformed usage and interruptions, retain the full debit. Only the proxy's own budget refusal returns HTTP 429 with `{"code":"COACH_LIMIT"}`. The app releases its hold on that exact refusal.

Preserve the Worker name, namespace, class, migration history and object name across redeploys and rotations. Never recreate the ledger to resume service. If state or pricing is uncertain, disable access and reconcile both ledgers, outstanding holds, scoring and provider charges before reopening. Do not restore an older total or roll back to a direct-provider build. No reset or administrative endpoint exists.

## Release procedure for the operator

1. Obtain Worf's sign-off on the Worker and app together and the owner's release approval. Leave the app allowlist empty during setup. Confirm the Herald account and workers.dev subdomain, the exact model and rates, and that the Vaultwarden item is an OpenAI **project** key for the intended project with inference permission. Reject admin keys. Record `lifecompass-coach-proxy / OPENAI_API_KEY` as a consumer in the item's rotation record.
2. Generate a high-entropy random proxy token (32 random bytes or more, URL-safe text, no newline) directly into Vaultwarden. Use a separate item. Keep its only runtime copy in the app's sensitive **production-only** `COACH_PROXY_TOKEN`. Never expose it to previews, the client bundle or the Worker configuration. The Worker receives only the lowercase hexadecimal SHA-256 digest.
3. From this directory, use the authorized Wrangler and unlocked Vaultwarden CLI with tracing off. Set the item ID variables to the two item identifiers. Check the account before deploying. The first deployment refuses calls until both bindings exist. Pipe values through stdin without echoing or writing them to disk.

```sh
set +x
set -euo pipefail
wrangler whoami
wrangler deploy
bw get password "$PROJECT_KEY_ITEM" | node -e '
  const s = require("fs").readFileSync(0,"utf8").trim()
  if (!s.startsWith("sk-proj-") || /\s/.test(s)) process.exit(1)
  process.stdout.write(s)
' | wrangler secret put OPENAI_API_KEY
bw get password "$PROXY_TOKEN_ITEM" | node -e '
  const s = require("fs").readFileSync(0,"utf8").trim()
  if (s.length < 43 || /\s/.test(s)) process.exit(1)
  process.stdout.write(require("crypto").createHash("sha256").update(s).digest("hex"))
' | wrangler secret put PROXY_TOKEN_SHA256
```

4. Verify preview URLs, observability, Logpush and tail consumers are disabled. Do not enable tracing, request capture or tails. Confirm an unauthenticated POST is rejected. Configure the production app with the token, `COACH_MODEL=gpt-6.2-sol` and `COACH_BASE_URL=https://lifecompass-coach-proxy.heraldplatforms.workers.dev/v1`. Remove any legacy provider key. Follow the migration, scoring and one-time consent procedure in the release report before enabling the single approved UUID.
5. For rotation, disable coaching, replace the token in Vaultwarden, repeat the digest pipeline and replace the sensitive app token. Redeploy the app and confirm the retired token is rejected before resuming. To revoke immediately, run `wrangler secret delete PROXY_TOKEN_SHA256`, clear the allowlist and remove the app token. For project-key rotation, repeat the project check and first pipeline, update the consumer record and coordinate revocation with all other consumers. Never change the Durable Object identity during rotation.
