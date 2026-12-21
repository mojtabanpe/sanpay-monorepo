# Sourced by deploy.sh from the repository root, under the deployment lock.
glitchtip_compose() {
  docker compose --env-file .deploy/glitchtip/runtime.env -p sanpay-glitchtip \
    -f deploy/glitchtip/compose.yml "$@"
}

prepare_observability() {
  glitchtip_enabled=false
  [[ ${DEPLOY_BRANCH:-} == master ]] || return 0
  if [[ -f .deploy/monitoring/enabled ]]; then
    for file in pg_monitor_password grafana_password; do
      [[ -s ".deploy/monitoring/$file" ]] || { echo "Missing monitoring file: $file" >&2; return 1; }
    done
    mkdir -p .deploy/monitoring/logs
    touch .deploy/monitoring/logs/metrics.log
    compose_files+=(-f deploy/monitoring/compose.yml)
  fi
  if [[ -f .deploy/glitchtip/enabled ]]; then
    local config=.deploy/glitchtip/runtime.env
    if [[ ! -s $config || -L $config || ! -O $config || $(stat -c %a "$config") != 600 ]]; then
      echo 'Expected private GlitchTip runtime.env owned by deploy user (0600)' >&2
      return 1
    fi
    glitchtip_compose config --quiet
    compose_files+=(-f deploy/glitchtip/api.yml)
    glitchtip_enabled=true
  fi
}

start_glitchtip() {
  [[ $glitchtip_enabled == true ]] || return 0
  glitchtip_compose up -d
}
