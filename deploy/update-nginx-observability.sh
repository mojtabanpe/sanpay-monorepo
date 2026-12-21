#!/usr/bin/env bash
set -euo pipefail

python3 -I - "$@" <<'PY'
import re
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

TARGETS = {
    "monitoring.sanpai.ir": """    location / {
        proxy_pass http://127.0.0.1:3000;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection "upgrade";
    }""",
    "glitch.sanpai.ir": """    location / {
        access_log off;
        client_max_body_size 2m;
        proxy_pass http://127.0.0.1:8098;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
    }""",
}


# Parse only direct directives. Ignore commented/quoted braces and nested locations.
tokens = re.compile(r"""#[^\n]*|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|[{};]|(?:\\.|[^\s{};#'"\\])+""")

def directives(text):
    stack, words, result = [], [], []
    for token in tokens.finditer(text):
        value = token.group()
        if value.startswith("#"):
            continue
        if value == "{":
            if not words:
                raise ValueError("Unsupported nginx block")
            children = []
            stack.append((words, children, result))
            result, words = children, []
        elif value == "}":
            if words or not stack:
                raise ValueError("Unbalanced nginx block")
            head, children, result = stack.pop()
            result.append((head, children, token.end()))
        elif value == ";":
            if words:
                result.append((words, None, token.end()))
            words = []
        else:
            words.append(token)
    if stack or words:
        raise ValueError("Incomplete nginx directive")
    return result

def values(head):
    return [t.group().strip("\"'") for t in head]

dry = sys.argv[1:2] == ["--dry-run"]
if sys.argv[1:] and not (dry and len(sys.argv) in (2, 3)):
    sys.exit("Usage: update-nginx-observability.sh [--dry-run [nginx-directory]]")
root = Path(sys.argv[2] if len(sys.argv) == 3 else "/etc/nginx")
candidates = sorted({path.resolve() for pattern in ("sites-enabled/*", "conf.d/*.conf")
                     for path in root.glob(pattern) if path.is_file()})
seen, updates = set(), {}
for path in candidates:
    text = path.read_text(encoding="utf-8")
    if not any(domain in text for domain in TARGETS):
        continue
    edits = []
    for head, body, end in directives(text):
        if values(head) != ["server"] or body is None:
            continue
        lines = [values(h) for h, sub, _ in body if sub is None]
        names = {name for line in lines if line[0] == "server_name" for name in line[1:]}
        if not names.intersection(TARGETS):
            continue
        listens = [line for line in lines if line[0] == "listen"]
        https = [line for line in listens if len(line)>1 and line[1].split(":")[-1]=="443" and "ssl" in line]
        if not https:
            continue
        if len(names) != 1 or names & seen or len(https) != len(listens):
            sys.exit(f"Ambiguous or shared HTTPS server in {path}; no changes.")
        domain = next(iter(names))
        seen.add(domain)
        locations = [(h, stop) for h, sub, stop in body if sub is not None
                     and values(h)[0] == "location" and values(h)[-1] == "/"]
        if len(locations)>1 or (locations and values(locations[0][0]) != ["location", "/"]):
            sys.exit(f"Ambiguous location for {domain}; no changes.")
        if locations:
            h, stop = locations[0]
            edits.append((h[0].start(), stop, TARGETS[domain].lstrip()))
        else:
            edits.append((end-1, end-1, "\n"+TARGETS[domain]+"\n"))
        print(f"TARGET {domain} in {path}")
    new = text
    for start, stop, replacement in reversed(edits):
        new = new[:start] + replacement + new[stop:]
    if new != text:
        updates[path] = new

if seen != set(TARGETS):
    sys.exit("Missing dedicated HTTPS block: "+", ".join(sorted(set(TARGETS)-seen))+"; no changes.")
if dry or not updates:
    print(f"{'DRY RUN' if dry else 'OK'}: {len(updates)} file(s) would change; nothing written.")
    sys.exit(0)

# Keep all backups outside the nginx include globs.
backup_dir = Path(tempfile.mkdtemp(prefix="sanpay-nginx-", dir="/var/backups"))
backups = {}
for i, path in enumerate(updates):
    backups[path] = backup_dir / (str(i)+"-"+path.name)
    shutil.copy2(path, backups[path])
    print(f"Backup: {path} -> {backups[path]}", flush=True)

try:
    for path, new in updates.items():
        path.write_text(new, encoding="utf-8")
    subprocess.run(["nginx", "-t"], check=True)
    subprocess.run(["systemctl", "reload", "nginx"], check=True)
except BaseException:
    for path, backup in backups.items():
        shutil.copy2(backup, path)
    sys.exit("Update failed. Original files restored; check nginx status.")
print("OK: nginx reloaded successfully.")
PY
