#!/usr/bin/env bash
# Run from the verified private release backup, after staging the two allowlisted bundles.
set -euo pipefail
umask 077
backup=$(pwd -P)
[[ $EUID == 0 && $backup =~ ^/var/backups/elynear/phase3-[0-9a-f]{16}$ ]]
ver=$(basename "$backup" | cut -d- -f2)
base=/opt/elynear-ops/releases/$ver
ops=$base/deploy/operations
web=/srv/elynear/web/ops-3-20261209
oldweb=/srv/elynear/web/75ee9279eb2b5924ddf12166d5ff4d211b87a639
site=/etc/elynear/edge/Caddyfile
themeUnit=/etc/systemd/system/elynear-world-themes.service
staffUnit=/etc/systemd/system/elynear-ops.service
deliveryUnit=/etc/systemd/system/elynear-delivery.service
previous=$(cat previous)
[[ $previous =~ ^/opt/elynear-ops/releases/[0-9a-f]{16}$ ]]
switch_dir() {
  ln -s "$1" /opt/elynear-ops/.phase3-next
  mv -Tf /opt/elynear-ops/.phase3-next /opt/elynear-ops/current
}
edge() {
  local next
  next=$(mktemp /etc/elynear/edge/ops-XXXXXXXX)
  install -m 0640 -o root -g ely-edge "$1" "$next"
  mv -T "$next" "$site"
  systemctl reload elynear-edge
}
revert() {
  trap - ERR INT TERM
  if cmp -s candidate "$site"; then edge Caddyfile; else cmp Caddyfile "$site"; fi
  switch_dir "$previous"
  install -m 0644 old-theme.service "$themeUnit"
  install -m 0644 old-ops.service "$staffUnit"
  systemctl daemon-reload
  systemctl restart elynear-world-themes elynear-ops
  systemctl disable --now elynear-delivery || :
  echo 'Restored phase 2 gateway, staff and theme services. Retained data.'
}
if [[ ${1:-} == rollback ]]; then revert; exit 0; fi
cmp Caddyfile "$site"
cmp "$staffUnit" old-ops.service
cmp "$themeUnit" old-theme.service
test "$(readlink /opt/elynear-ops/current)" = "$previous"
test -f "$web/index.html"
python3 phase3-edge.py Caddyfile "$ops" "$oldweb" "$web" > candidate
next=$(mktemp /etc/elynear/edge/ops-XXXXXXXX)
install -m 0640 -o root -g ely-edge candidate "$next"
runuser -u ely-edge -- caddy validate --adapter caddyfile --config "$next" > validate.log 2>&1 || { tail validate.log; exit 1; }
unlink "$next"
sed -E "s@^WorkingDirectory=/srv/elynear/admin/[0-9a-f]+/deploy/world-themes@WorkingDirectory=$base/deploy/world-themes@" old-theme.service > elynear-world-themes.service
grep -Fx "WorkingDirectory=$base/deploy/world-themes" elynear-world-themes.service
printf '\n[Service]\nMemoryMax=1536M\nCPUQuota=90%%\n' >> elynear-world-themes.service
systemd-analyze verify "$ops/elynear-ops.service" "$ops/elynear-delivery.service" "$backup/elynear-world-themes.service"
for f in "$ops"/*.mjs "$base"/deploy/world-themes/*.mjs; do /usr/local/bin/node --check "$f"; done
if [[ ${1:-} == check ]]; then echo 'Preflight passed'; exit 0; fi
[[ -z $(ss -H -ltn 'sport = :8792') ]]
db=/var/lib/elynear-delivery/operations.sqlite
if [[ ${1:-} == retry ]]; then
  cmp "$deliveryUnit" "$ops/elynear-delivery.service"
  [[ $(stat -c '%U:%G:%a' /var/lib/elynear-delivery) == ely-delivery:ely-delivery:2770 ]]
  test "$(systemctl is-active elynear-delivery || :)" = inactive
  for part in "$db" "$db-wal" "$db-shm"; do
    if [[ -e $part ]]; then
      [[ -f $part && ! -L $part && $(stat -c '%G' "$part") == ely-delivery ]]
      chmod 0660 "$part"
    fi
  done
else
  test ! -e /var/lib/elynear-delivery
  test ! -e "$deliveryUnit"
  if getent passwd ely-delivery >/dev/null || getent group ely-delivery >/dev/null; then exit 1; fi
  useradd --system --user-group --home-dir /var/lib/elynear-delivery --no-create-home --shell /usr/sbin/nologin ely-delivery
  install -d -m 2770 -o ely-delivery -g ely-delivery /var/lib/elynear-delivery
  # SQLite derives WAL and SHM modes from the database when it first opens.
  install -m 0660 -o ely-delivery -g ely-delivery /dev/null "$db"
fi
trap 'revert; exit 1' ERR INT TERM
switch_dir "$base"
install -m 0644 "$ops/elynear-ops.service" "$staffUnit"
install -m 0644 "$ops/elynear-delivery.service" "$deliveryUnit"
install -m 0644 elynear-world-themes.service "$themeUnit"
systemctl daemon-reload
systemctl enable --now elynear-delivery
sleep 1
systemctl is-active -q elynear-delivery
test -f /var/lib/elynear-delivery/operations.sqlite
test "$(stat -c '%G:%a' "$db-wal")" = ely-delivery:660
systemctl restart elynear-world-themes elynear-ops
sleep 1
systemctl is-active -q elynear-ops
systemctl is-active -q elynear-world-themes
curl -fsS -H 'Host: admin.reunion.chat' -H 'X-Forwarded-Proto: https' -H 'X-Ops-Client: 127.0.0.1' http://127.0.0.1:8793/analytics | cmp - "$ops/editor.html"
cmp Caddyfile "$site"
edge candidate
sleep 2
curl -fsS --max-time 8 https://admin.reunion.chat/ | cmp - "$ops/console.html"
curl -fsS --max-time 8 https://app.reunion.chat/ | cmp - "$web/index.html"
curl -fsS --max-time 8 -H 'Origin: https://app.reunion.chat' -H 'Content-Type: application/json' --data '{"slot":"home.recommendation","platform":"web","locale":"zh","webRevision":"home-1"}' https://app.reunion.chat/v1/operations/resolve | grep -Fx '{"campaign":null}'
test "$(curl -sS --max-time 8 -o /dev/null -w '%{http_code}' https://admin.reunion.chat/admin/themes/state)" = 401
bash "$ops/probe.sh" > after
diff -u <(grep -vE '^(elynear-world-themes pid|app HTML)' before) <(grep -vE '^(elynear-world-themes pid|app HTML)' after)
trap - ERR INT TERM
echo PHASE3_SWITCH_PASS
