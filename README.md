# Life Compass

Private multi-year reflection journal for lifecompass.heraldlab.si. Next.js runs on Node and uses a shared pool of up to five PostgreSQL connections per process. Use an always-on PostgreSQL service without idle suspension and budget connections across replicas. For serverless deployments use a provider pool endpoint for the app and the direct database endpoint for backups.

## Local verification

Use Node 22+ with npm, Python 3, OpenSSL with PBKDF2, PostgreSQL 14 and curl. Run `npm ci`, `npx playwright install chromium`, then `scripts/check`. Set PG14_BIN if PG14 is outside the Homebrew path. The check owns /tmp/lifecompass-pg14 and loopback ports 55498 and 35198 for its lifetime. It refuses to replace an existing cluster. Screenshots use synthetic journals in /tmp/lifecompass-*.png.

## Run

Copy .env.example to .env.local for development. Use a new database and load db/migrations/*.sql in order with psql and ON_ERROR_STOP=1. The old supabase directory is a historical import reference only. Run `npm run dev` locally or `npm run build && npm run start` with host-managed environment variables in production. Set APP_ORIGIN to https://lifecompass.heraldlab.si without a trailing slash and use a DATABASE_URL with sslmode=verify-full and trusted CA. Serve behind HTTPS. Apply request limits at the gateway, especially for login, email and import.

Configure RESEND_API_KEY and MAIL_FROM for magic links to existing accounts. Without them use passwords. A link requires confirmation and expires after 15 minutes. Journal profile email is archival metadata, separate from login identity.

Export JSON before importing. Use one owner's data at a time. Import parses literal SQL records without executing SQL. Matching reflection IDs, answers by reflection and prompt, achievement types and profile fields are updated in one transaction. Other entries remain. Earlier upgrade versions stay available in the timeline and export. Annual evidence uses only the latest versions. Keyword matches are a reading aid and do not prove completion.

## Nightly backup

Schedule `scripts/backup-to-glacier.sh` nightly, for example `15 2 * * * cd /srv/lifecompass && scripts/backup-to-glacier.sh` in a scheduler providing DATABASE_URL, BACKUP_KEY (high entropy, escrow separately), GLACIER_BACKUP_BUCKET (bucket name) and an AWS role with upload access. Install AWS CLI and a pg_dump version compatible with the database. Monitor exit status. The dry run uses a temporary key and verifies decryption locally without AWS. After a Glacier retrieval, decrypt with `openssl enc -d -aes-256-cbc -pbkdf2 -iter 600000 -pass env:BACKUP_KEY -in archive.enc` and pipe into pg_restore against an isolated empty database. Restrict backup access and test restores regularly.
