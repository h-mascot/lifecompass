#!/usr/bin/env bash
set -euo pipefail
umask 077
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
dump() {
  python3 - <<'PYTHON' 2>"$work/error"
import os, urllib.parse as url
db=url.urlsplit(os.environ["DATABASE_URL"])
assert db.scheme in ("postgres","postgresql") and db.hostname and db.path
params=dict(host=db.hostname,port=str(db.port or 5432),user=db.username,password=db.password,database=db.path[1:])
for key,value in params.items():
    if value is not None: os.environ["PG"+key.upper()]=url.unquote(value)
for key,value in url.parse_qsl(db.query):
    if key == "channel_binding":
        os.environ["PGCHANNELBINDING"]=value
    elif key in ("sslmode","sslcert","sslkey","sslrootcert","connect_timeout"):
        os.environ["PG"+key.upper()]=value
os.execvp("pg_dump",["pg_dump","--format=custom"])
PYTHON
}
if [[ ${1:-} == --dry-run ]]; then
  export BACKUP_KEY=$(openssl rand -hex 32)
  printf 'Life Compass' > "$work/sample"
  if [[ -n ${DATABASE_URL:-} ]]; then
    dump > "$work/sample"
  fi
else
  : "${DATABASE_URL:?}" "${BACKUP_KEY:?}" "${GLACIER_BACKUP_BUCKET:?}"
fi
encrypt() { openssl enc -aes-256-cbc -salt -pbkdf2 -iter 600000 -pass env:BACKUP_KEY "$@"; }
if [[ ${1:-} == --dry-run ]]; then
  encrypt < "$work/sample" | encrypt -d | cmp - "$work/sample"
  echo 'Backup round trip passed. No upload.'
else
  dump 2>"$work/error" | encrypt > "$work/archive.enc"
  aws s3 cp "$work/archive.enc" "s3://$GLACIER_BACKUP_BUCKET/lifecompass/$(date -u +%Y%m%dT%H%M%SZ).dump.enc" --storage-class DEEP_ARCHIVE --only-show-errors
fi
