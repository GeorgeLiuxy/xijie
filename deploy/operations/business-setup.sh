#!/usr/bin/env bash
# Run as postgres, with an absolute path in a private 0700 postgres-owned directory.
# On upgrades stage the existing pgpass file at that path. A mismatch fails closed.
set -euo pipefail
umask 077
export PATH=/usr/bin:/usr/local/bin:/bin
[[ $(id -un) == postgres && $# == 1 && $1 == /* && ! -L $1 ]] || exit 2
target=$1
dir=$(cd -- "$(dirname -- "$0")" && pwd -P)
[[ $(stat -c '%U:%a' "$(dirname -- "$target")") == postgres:700 ]] || exit 2
psql_local() {
  env -i PATH="$PATH" psql -X -w -qAt -v ON_ERROR_STOP=1 -h /var/run/postgresql -p 5432 -U postgres -d postgres "$@"
}
exists=$(psql_local -c "SELECT count(*) FROM pg_catalog.pg_roles WHERE rolname='xijie_ops_reader'")
if [[ $exists == 0 ]]; then
  [[ ! -e $target ]] || { echo 'Reader absent but credential exists. Refusing replacement.' >&2; exit 1; }
  # Generate a PostgreSQL SCRAM verifier locally. No plaintext password in
  # argv, SQL text, console output or environment variables.
  verifier=$(node --input-type=module - "$target" <<'NODE'
import { randomBytes, createHash, createHmac, pbkdf2Sync } from 'node:crypto'
import { writeFileSync } from 'node:fs'
const secret = randomBytes(32).toString('hex')
const salt = randomBytes(16), iterations = 32768
const salted = pbkdf2Sync(secret, salt, iterations, 32, 'sha256')
const key = label => createHmac('sha256',salted).update(label).digest()
const stored = createHash('sha256').update(key('Client Key')).digest('base64')
const pgpass = ['xijie_identity','xijie_gifts'].map(db => '127.0.0.1:5432:'+db+':xijie_ops_reader:'+secret+'\n').join('')
writeFileSync(process.argv[2], pgpass, {flag:'wx', mode:0o600})
console.log('SCRAM-SHA-256$'+iterations+':'+salt.toString('base64')+'$'+stored+':'+key('Server Key').toString('base64'))
NODE
  )
  psql_local <<SQL
BEGIN;
CREATE ROLE xijie_ops_reader LOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS
  CONNECTION LIMIT 2 PASSWORD '$verifier';
COMMENT ON ROLE xijie_ops_reader IS 'elynear:operations:reader:v1';
ALTER ROLE xijie_ops_reader SET default_transaction_read_only=on;
ALTER ROLE xijie_ops_reader SET statement_timeout='2s';
ALTER ROLE xijie_ops_reader SET lock_timeout='300ms';
ALTER ROLE xijie_ops_reader SET idle_in_transaction_session_timeout='5s';
ALTER ROLE xijie_ops_reader SET search_path=pg_catalog;
COMMIT;
SQL
  unset verifier
elif [[ $exists != 1 || ! -f $target || $(stat -c '%U:%a' "$target") != postgres:600 ]]; then
  echo 'Existing reader requires its original pgpass file. No password reset was attempted.' >&2
  exit 1
fi
psql_local -f "$dir/business-grants.sql"
for db in xijie_identity xijie_gifts; do
  [[ $(env -i PATH="$PATH" PGPASSFILE="$target" PGCONNECT_TIMEOUT=3 PGSSLMODE=disable psql -X -w -qAt -v ON_ERROR_STOP=1 \
    -h 127.0.0.1 -p 5432 -U xijie_ops_reader -d "$db" -c 'SHOW transaction_read_only') == on ]] || exit 1
done
echo 'Verified restricted reader for identity and gifts.'
