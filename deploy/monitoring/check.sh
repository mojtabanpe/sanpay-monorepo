#!/usr/bin/env bash
# Run from repository root with Compose v2, promtool, nginxlog exporter and Python 3.
set -euo pipefail
dir=deploy/monitoring
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
POSTGRES_PASSWORD=fixture SANPAY_ENV_FILE=/dev/null docker compose -f compose.production.yml -f "$dir/compose.yml" config --format json > "$work/render.json"
python3 - "$work/render.json" "$dir" <<'PY' > "$work/rules.yml"
import json, pathlib, sys
services=json.load(open(sys.argv[1]))['services']
for name in ['prometheus','grafana','api','postgres-exporter','nginxlog-exporter']:
    ports=services[name]['ports']
    assert ports and all(p['host_ip']=='127.0.0.1' for p in ports),name
assert '--no-collector.wal' in services['postgres-exporter']['command']
assert 'DATA_SOURCE_PASS_FILE' in services['postgres-exporter']['environment']
assert all(v['read_only'] for v in services['nginxlog-exporter']['volumes'])
print('groups:\n- name: dashboards\n  rules:')
for name in ['api','nginx','postgres']:
    doc=json.load(open(pathlib.Path(sys.argv[2])/'grafana'/'dashboards'/(name+'.json')))
    for i,panel in enumerate(doc['panels']):
        assert panel['datasource']['uid']=='sanpay-prometheus'
        print(f'  - record: sanity_{name}_{i}\n    expr: '+panel['targets'][0]['expr'])
PY
promtool check config "$dir/prometheus.yml"
promtool check rules "$work/rules.yml"
prometheus-nginxlog-exporter -config-file "$dir/nginxlog.hcl" -verify-config
