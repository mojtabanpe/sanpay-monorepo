#!/bin/sh
set -eu
url=${GRAFANA_ROOT_URL:-https://monitoring.sanpai.ir}
# Only a public origin. Never copy credentials, query strings or paths to the UI.
if ! printf '%s' "$url" | grep -Eq '^https://[a-zA-Z0-9.-]+(:[0-9]{1,5})?/?$' || [ "$(printf '%s' "$url" | wc -l)" -ne 0 ]; then
  echo 'Invalid Grafana origin' >&2
  exit 1
fi
printf '{"grafanaUrl":"%s"}\n' "$url" > /usr/share/nginx/html/monitoring.json
