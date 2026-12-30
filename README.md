# Life Compass

Private multi-year reflection journal for lifecompass.heraldlab.si. Next.js runs on Node and uses a shared pool of up to five PostgreSQL connections per process. Use an always-on PostgreSQL service without idle suspension and budget connections across replicas. For serverless deployments use a provider pool endpoint for the app and the direct database endpoint for backups.

## Local verification

Use Node 22+ with npm, Python 3, OpenSSL, PostgreSQL 14 and curl. Run `npm ci`, `npx playwright install chromium`, then `scripts/check`. Set PG14_BIN if PG14 is outside the Homebrew path. The check owns /tmp/lifecompass-pg14 and loopback ports 55498 and 35198 for its lifetime. It refuses to replace an existing cluster. Screenshots use synthetic journals in /tmp/lifecompass-*.png.

## Run

Copy .env.example to .env.local for development. Use a new database and load db/migrations/*.sql in order with psql and ON_ERROR_STOP=1. The old supabase directory is a historical import reference only. Run `npm run dev` locally or `npm run build && npm run start` with host-managed environment variables in production. Set APP_ORIGIN to https://lifecompass.heraldlab.si without a trailing slash and use a DATABASE_URL with sslmode=verify-full and trusted CA. Serve behind HTTPS. Apply request limits at the gateway, especially for login, email and import.

Have the trusted HTTPS proxy overwrite X-Real-IP with the canonical client IP and block direct origin access. Missing or invalid addresses share one bucket. Each auth action permits 40 attempts per IP and five per normalized address in ten minutes. Consume resolves the address from a valid token. Magic requests have a one-minute cooldown and replace the previous link. Delivery is best effort after commit and needs a persistent Node process. Signup hashes both new and duplicate requests. Immediate sign-in still reveals whether registration succeeded. Sessions expire after seven idle days or 30 days total.

Configure RESEND_API_KEY and MAIL_FROM for magic links to existing accounts. Without them use passwords. A link requires confirmation and expires after 15 minutes. Journal profile email is archival metadata, separate from login identity.

Export JSON before importing. Use one owner's data at a time. Import parses literal SQL records without executing SQL. Matching reflection IDs, answers by reflection and prompt, achievement types and profile fields are updated in one transaction. Other entries remain. Earlier upgrade versions stay available in the timeline and export. Each year and period has one current reflection. Today and Timeline offer Resume when that period exists. Upgrade inside the editor to carry answers into a longer version. Opening an existing upgrade keeps its own answers. A blank entry cannot displace a populated one. Earlier versions stay editable. Annual evidence uses only current versions and counts repeated wins once. Keyword matches are a reading aid and do not prove completion.

Today, Plan, Reviews and the journal compare each changed field with its saved value. An unrelated save in another tab leaves the draft usable. Independent months and life area scores merge across tabs. When the same control changed elsewhere, compare the saved value with your draft, choose which to keep and save again. The same protection applies to evidence, agent performance and rating notes. A note belongs to one year and life area across all periods and versions. Scores belong to individual reflections. If another tab upgraded a reflection while you were writing, Save, Finish and saving on departure ask which version should receive your changes. You can also keep editing. Opening a specific earlier version from the timeline lets you save directly to it. Drafts live only in the open tab.

Empty optional answers clear the saved text. Clearing a saved evidence excerpt and saving withdraws it from future assessments. Earlier citations remain on record. Each commitment check and token submission creates its own record, even if the text or agent name matches another submission.

## Planning and coaching

Apply `db/migrations/004_compass.sql` after the three journal migrations. A returning user can copy answers into a purpose and a longer aim under Plan. Link a yearly goal, then a quarterly goal. Logging a quarter on Today also counts toward its year. Reviews shows the underlying days and the yearly view includes quarterly decisions. Timeline keeps the original guided reflections.

Coaching is off by default. Apply all ordered migrations before enabling it. Set server-only `COACH_BASE_URL=https://lifecompass-coach-proxy.heraldplatforms.workers.dev/v1`, `COACH_MODEL=gpt-6.2-sol`, `COACH_PROXY_TOKEN` and `COACH_ALLOWED_USERS` with one exact account UUID. A missing or multiple-account allowlist disables OpenAI requests. Only local tests and scoring use HTTP loopback. Vercel rejects loopback. Use only a revocable proxy token in Vercel production. See [proxy operations](coach-proxy/README.md) for the Worker, scoring charge and rotation procedures.

The owner can enable or turn off model coaching in Coach. Agent tokens and imports cannot grant consent. Ordinary saves never call OpenAI. An explicit check sends a bounded selection of plan and journal evidence. Built-in assessments use enabled evidence excerpts. Both share one deployment-wide $15 UTC calendar month limit. Coach shows the amount charged, including outstanding reservations. A failed request with unknown usage keeps its full reservation. If the next reservation would exceed the limit, the request stops before inference and reports the reset date. Rule-based advice stays hidden.

JSON retains schema version 1 for journal readers and adds `compass.version = 2` and `compass.plan`. Import merges by aim and goal ID, day, review period, proposal ID and action text. Export excludes model consent. Older checks retain proposal text. Imported records cannot claim a model verdict. Accepted steps remain actionable. Journal import still has a 5 MiB limit. Markdown includes the plan for reading.

Use synthetic histories only for evaluation. The CLI uses the product evaluator and returns no advice when model access is off. The local check uses a disposable database and a loopback test double. It never forwards fixtures to the operator's endpoint.

## Agent access and independent reviews

Apply all SQL files in `db/migrations` in order. Sign in and use Settings to grant permissions to one agent at a time. Enable only approved evidence sources. Open a Timeline reflection in Agent mode for comparisons or Reviews → Year for the agent performance overview. The [connection guide](docs/agent-access.md) covers the 32 MCP tools, the counts-only context importer, longer lists and the separate assessor role. See [llms.txt](llms.txt) for scheduling and [the verification skill](skills/verify/SKILL.md) for API testing.

## Nightly backup

Schedule `scripts/backup-to-glacier.sh` nightly, for example `15 2 * * * cd /srv/lifecompass && scripts/backup-to-glacier.sh` in a scheduler providing DATABASE_URL, BACKUP_KEY (high entropy, escrow separately), GLACIER_BACKUP_BUCKET (bucket name) and an AWS role with upload access. Install AWS CLI and a pg_dump version compatible with the database. Monitor exit status. Node streams AES-256-GCM archives (LC01, 16-byte salt, 12-byte nonce, ciphertext, 16-byte tag) with PBKDF2-SHA256 at 600,000 iterations. The dry run checks round trip and tamper rejection without AWS. Legacy CBC files are incompatible.

After Glacier retrieval, set BACKUP_KEY and use a trusted temporary filesystem with space for the dump. The script withholds output until authentication succeeds. Restore only to an isolated empty database.

```bash
set -o pipefail
scripts/backup-to-glacier.sh --decrypt archive.enc | pg_restore --exit-on-error --dbname="$RESTORE_DATABASE_URL"
```

Restrict backup access and test restores regularly.
