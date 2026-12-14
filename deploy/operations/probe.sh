#!/usr/bin/env bash
# No credentials, mutations, response bodies or operator-supplied URLs.
set -euo pipefail
export LC_ALL=C
for unit in elynear-edge caddy elynear-world-themes elynear@{identity,people,conversations,memories,social,media,gifts}; do
  systemctl is-active -q "$unit"
  printf '%s pid=%s\n' "$unit" "$(systemctl show -p MainPID --value "$unit")"
done
for path in / /v1/auth/providers /v1/sessions/current /v1/persons /v1/conversations '/v1/search?scope=atlas&q=hello' /v1/feed /v1/media/00000000-0000-4000-8000-000000000000 /v1/wallet /world-themes/current.json /v1/policies/privacy /v1/policies/delete-account /admin /admin/users /v1/operations/activity /internal/v1/session-context; do
  curl -sS --max-time 8 -o /dev/null -w "%{response_code} app $path\n" "https://app.reunion.chat$path"
done
for path in / /oidc/.well-known/openid-configuration /oidc/jwks /console/; do
  curl -sS --max-time 8 -o /dev/null -w "%{response_code} auth $path\n" "https://auth.reunion.chat$path"
done
printf 'app HTML '
curl -fsS --max-time 8 https://app.reunion.chat/ | sha256sum
