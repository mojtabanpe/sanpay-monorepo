#!/usr/bin/env bash
set -Eeuo pipefail

readonly project_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
readonly compose_file="${project_root}/compose.production.yml"
readonly env_file="${project_root}/.env.production"

if [[ -e "${project_root}/.deploy/finance-maintenance" ]]; then
  echo 'Finance migration maintenance is active; deployment blocked.' >&2
  exit 1
fi

if [[ ! -f "${env_file}" ]]; then
  echo "Missing ${env_file}. Copy .env.production.example and fill in real values." >&2
  exit 1
fi

cd "${project_root}"

GATEWAY_CONFIG_HASH="$(sha256sum deploy/gateway.conf.template | cut -c1-16)"
export GATEWAY_CONFIG_HASH

compose_files=(-f "${compose_file}")
source deploy/observability.sh
prepare_observability
compose() {
  docker compose --env-file "${env_file}" "${compose_files[@]}" "$@"
}
compose config --quiet
compose build
# No application container or migration is started until this backup succeeds.
"${project_root}/deploy/backup-database.sh"
compose up -d --remove-orphans
# The gateway renders its config from deploy/gateway.conf.template at start.
# `up -d` recreates it when its hostnames (.env.production) or this checksum
# change; a plain reload is not enough, because `git reset` replaces the
# template with a new inode that a single-file bind mount does not follow.
compose exec -T gateway nginx -t
compose exec -T gateway nginx -s reload
compose ps
start_glitchtip
