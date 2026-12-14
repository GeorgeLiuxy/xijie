#!/usr/bin/env bash
# First installation only, from a verified root-owned release. Never starts the public gateway.
set -euo pipefail
umask 077
cd -- "$(dirname -- "$0")"
release=$(cd ../.. && pwd -P)
[[ $EUID == 0 && $release =~ ^/opt/elynear-ops/releases/[0-9a-f]{16}$ ]]
[[ ! -e /opt/elynear-ops/current && ! -L /opt/elynear-ops/current ]]
[[ ! -e /etc/elynear-ops && ! -e /var/lib/elynear-ops && ! -e /etc/systemd/system/elynear-ops.service ]]
if id ely-ops >/dev/null 2>&1 || getent group ely-ops >/dev/null; then echo 'Unexpected service account'; exit 1; fi
[[ $(runuser -u postgres -- psql -XAtq -c "select count(*) from pg_roles where rolname='xijie_ops_reader'") == 0 ]]
[[ -z $(ss -H -ltn 'sport = :8793') ]]
for f in *.mjs; do /usr/local/bin/node --check "$f"; done
systemd-analyze verify "$PWD/elynear-ops.service"
useradd --system --user-group --home-dir /var/lib/elynear-ops --no-create-home --shell /usr/sbin/nologin ely-ops
install -d -o root -g ely-ops -m 0750 /etc/elynear-ops
install -d -o ely-ops -g ely-ops -m 0700 /var/lib/elynear-ops
# Keep a recoverable, postgres-only copy if setup fails half way through.
stage=$(mktemp -d /var/lib/postgresql/ops-XXXXXXXX)
chown postgres:postgres "$stage"
printf 'Reader staging directory: %s\n' "$stage"
runuser -u postgres -- bash "$PWD/business-setup.sh" "$stage/pgpass"
install -o ely-ops -g ely-ops -m 0600 "$stage/pgpass" /etc/elynear-ops/pgpass
cmp "$stage/pgpass" /etc/elynear-ops/pgpass
unlink "$stage/pgpass"
rmdir "$stage"
ln -s "$release" /opt/elynear-ops/current
runuser -u ely-ops -- env PGPASSFILE=/etc/elynear-ops/pgpass /usr/local/bin/node --input-type=module <<'NODE'
import {readBusiness} from './business.mjs'
for(const kind of ['users','orders']) {
  const {rows}=await readBusiness(kind,null)
  if(rows.length>20) throw new Error('Unexpected page size')
  if(rows.length && (await readBusiness(kind,rows[0].id)).rows.length!==1) throw new Error('Lookup failed')
  console.log(kind,'read-only PASS, returned',rows.length)
}
NODE
install -m 0644 elynear-ops.service /etc/systemd/system/elynear-ops.service
systemctl daemon-reload
systemctl enable --now elynear-ops
for i in {1..20}; do
  if curl -fs -o /dev/null -H 'Host: admin.reunion.chat' -H 'X-Forwarded-Proto: https' -H 'X-Ops-Client: 127.0.0.1' http://127.0.0.1:8793/; then
    echo 'Console ready on loopback only'; exit 0
  fi
  sleep .5
done
exit 1
