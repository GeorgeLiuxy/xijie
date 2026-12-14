#!/usr/bin/env bash
# Publish this one hostname through the pre-existing Elynear IPv4 edge.
set -euo pipefail
umask 077
cd -- "$(dirname -- "$0")"
conf=/etc/elynear/edge/Caddyfile
[[ $EUID == 0 && $1 =~ ^/var/backups/elynear/ops-[a-f0-9]{16}$ && -d $1 ]]
backup=$1
[[ $(getent ahostsv4 admin.reunion.chat|awk '{print $1}'|sort -u) == 88.135.152.54 ]]
! grep -q 'admin.reunion.chat' "$conf" || exit 1
systemctl is-active -q elynear-ops
cmp "$conf" "$backup/Caddyfile"
bash probe.sh > "$backup/before-edge"
diff -u "$backup/before" "$backup/before-edge"
next=$(mktemp /etc/elynear/edge/ops-XXXXXXXX)
cat "$conf" > "$next"
printf '\n' >> "$next"
cat admin.caddy >> "$next"
chown root:ely-edge "$next"
chmod 0640 "$next"
runuser -u ely-edge -- /usr/bin/caddy validate --adapter caddyfile --config "$next"
cmp "$conf" "$backup/Caddyfile"
cp "$next" "$backup/with-admin"
restore() {
  trap - ERR INT TERM
  if cmp -s "$conf" "$backup/with-admin"; then
    install -m 0640 -o root -g ely-edge "$backup/Caddyfile" "$next"
    mv -T "$next" "$conf"
    systemctl reload elynear-edge
    echo 'Restored original public gateway.'
  fi
  exit 1
}
trap restore ERR INT TERM
mv -T "$next" "$conf"
systemctl reload elynear-edge
for i in {1..60}; do
  if curl --max-time 4 -fs -o /dev/null https://admin.reunion.chat/; then break; fi
  sleep 2
done
curl --max-time 8 -fsS https://admin.reunion.chat/ | cmp - console.html
curl --max-time 8 -fsSI https://admin.reunion.chat/ | grep -i "content-security-policy: default-src 'none'"
for item in 'admin/session 401' 'admin/users 401' 'admin/orders 401' 'admin/audit 401' 'v1/operations/activity 404' 'editor.js 404' 'admin/publish 404' 'admin/state 404'; do
  result=$(curl --max-time 7 -sS -o /dev/null -w '%{response_code}' "https://admin.reunion.chat/$(cut -d' ' -f1 <<<"$item")")
  test "$result" = "$(cut -d' ' -f2 <<<"$item")"
done
bash probe.sh > "$backup/after"
diff -u "$backup/before" "$backup/after"
trap - ERR INT TERM
echo 'Verified admin TLS, anonymous access isolation, original process IDs and application probes.'
