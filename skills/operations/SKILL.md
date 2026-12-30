---
name: life-compass-operations
description: Run or verify Life Compass backups from an owner-controlled scheduler.
---

# One-shot operations

Run from the owner's checked-out repo on a host with Node 22+, Python 3, OpenSSL, a compatible pg_dump, AWS CLI and a private temporary directory. Use the direct database URL with verified TLS. Inject credentials through the scheduler. Never write credentials, journal data or archive contents into logs.

- Configure Stardate or an equivalent scheduler for one run of scripts/backup-to-glacier.sh at 02:15 UTC each night. Supply DATABASE_URL, GLACIER_BACKUP_BUCKET, an upload-only AWS role and BACKUP_KEY. Escrow the key separately. Before enabling the schedule, verify scripts/backup-to-glacier.sh --dry-run. That command checks the local round trip and does not upload.
- Capture exit status, timestamp and archive presence. Look for the UTC-stamped dump under lifecompass/ in the configured bucket. Alert on a failed job, missing object or overdue run. Avoid overlapping runs. Confirm a successful archive before closing an alert.
- Verify retrieval periodically using an owner-approved archive and an isolated empty database. Follow the README restore command with pipefail. Apply ordered migrations, compare counts and verify a synthetic account can read its data. Keep temporary storage private. Never restore over active data.
- No periodic deploy, money transfer or model job is needed. Deploys, new access, deletion and spending require the appropriate human approval. For optional advisory monitoring schedule a read of get_plan followed by check_drift with revision and the local ISO day. Use the scopes in docs/agent-access.md. Respect consent and stop on revocation. Do not log the response.

The built-in OpenAI coach and assessments share one deployment-wide $15 UTC monthly limit. Stop automated checks on a limit message until the stated reset. Never retry an uncertain call automatically. A timeout can consume the full reservation. Leave consent to the owner. Before enabling coaching on a recovered database, reconcile spend against the latest ledger and include any pre-launch charges. Keep coaching off if the current total is uncertain.

State and timestamps reside in PostgreSQL. Changing the scheduler leaves all journal, consent and assessment state in place.
