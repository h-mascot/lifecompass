#!/usr/bin/env bash
set -euo pipefail
umask 077
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
archive="$(dirname "$0")/archive.mjs"
decrypt(){
  node "$archive" decrypt "$1" > "$work/plain" 2>"$work/error" || {
    echo "Archive authentication or decryption failed" >&2
    return 1
  }
  cat "$work/plain"
}
if [[ ${1:-} == --decrypt ]]; then
  decrypt "${2:?Provide an archive path}"
  exit
fi
dump() {
  if ! python3 - <<'PYTHON' 2>"$work/error"
import os, urllib.parse as url
for name in list(os.environ):
    if name.startswith("PG"): del os.environ[name]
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
  then
    echo "Database dump failed. Check DATABASE_URL and pg_dump." >&2
    return 1
  fi
}
if [[ ${1:-} == --dry-run ]]; then
  export BACKUP_KEY=$(openssl rand -hex 32)
  printf 'Life Compass' > "$work/sample"
  if [[ -n ${DATABASE_URL:-} ]]; then
    dump > "$work/sample"
  fi
else
  : "${DATABASE_URL:?}" "${BACKUP_KEY:?}" "${GLACIER_BACKUP_BUCKET:?}"
  if [[ ! $GLACIER_BACKUP_BUCKET =~ ^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$ || $GLACIER_BACKUP_BUCKET == *..* || $GLACIER_BACKUP_BUCKET =~ ^[0-9]+(\.[0-9]+){3}$ ]]; then
    echo "Invalid backup bucket" >&2
    exit 1
  fi
fi
if [[ ${1:-} == --dry-run ]]; then
  node "$archive" encrypt < "$work/sample" > "$work/archive.enc"
  decrypt "$work/archive.enc" | cmp - "$work/sample"
  python3 - "$work/archive.enc" <<'PYTHON'
import sys
with open(sys.argv[1],"r+b") as f:
    f.seek(32)
    byte=f.read(1)[0]
    f.seek(32)
    f.write(bytes([byte ^ 1]))
PYTHON
  if decrypt "$work/archive.enc" > "$work/rejected" 2>/dev/null || [[ -s "$work/rejected" ]]; then
    echo "Tamper check failed" >&2
    exit 1
  fi
  echo "Backup round trip passed. Tampering rejected. No upload."
else
  dump | node "$archive" encrypt > "$work/archive.enc"
  aws s3 cp "$work/archive.enc" "s3://$GLACIER_BACKUP_BUCKET/lifecompass/$(date -u +%Y%m%dT%H%M%SZ).dump.enc" --storage-class DEEP_ARCHIVE --only-show-errors
fi
