#!/usr/bin/env bash
set -euo pipefail
umask 077
fail() { echo "$*" >&2; exit 1; }
(( EUID != 0 )) || fail "با کاربر استقرار اجرا کنید، نه root یا sudo."
cd "$(dirname "${BASH_SOURCE[0]}")/.."
systemctl show sanpay-deploy -p User -p EnvironmentFiles -p WorkingDirectory || true
owner=$(systemctl show sanpay-deploy -p User --value)
workdir=$(systemctl show sanpay-deploy -p WorkingDirectory --value)
[[ "$owner" == "$(id -un)" && "$workdir" -ef . ]] || fail "کاربر یا مسیر با سرویس استقرار مطابقت ندارد."
systemctl show sanpay-deploy -p Environment --value | grep -Eq '(^| )DEPLOY_BRANCH=master( |$)' || fail "فقط برای سرویس master مجاز است."
[[ -f .env.production && ! -L .deploy ]] || fail "مسیر یا فایل محیط تولید آماده نیست."
mkdir -p .deploy
exec 9>.deploy/deploy.lock
flock -n 9 || fail "استقرار در حال اجرا است. بعداً دوباره تلاش کنید."

gt=.deploy/glitchtip
mon=.deploy/monitoring
[[ ! -L $gt && ! -L $mon ]] || fail "پوشهٔ سرویس نباید پیوند باشد."
mkdir -p "$gt"
[[ -O $gt ]] || fail "مالک پوشه GlitchTip را بررسی کنید."
chmod 700 "$gt"
config=$gt/runtime.env
[[ ! -L $config && ! -L $gt/enabled ]] || fail "پیوند نمادین مجاز نیست."
if [[ ! -e $config ]]; then
  [[ ! -e $gt/enabled ]] || fail "فایل قبلی runtime.env را از پشتیبان بازیابی کنید."
  tmp=$(mktemp "$gt/new.XXXXXXXX")
  trap 'unlink "$tmp"' EXIT
  openssl rand -hex 32 | sed 's/^/GT_DB_PASSWORD=/' > "$tmp"
  openssl rand -hex 48 | sed 's/^/GT_SECRET_KEY=/' >> "$tmp"
  ln "$tmp" "$config"
fi
[[ -f $config && -O $config && $(stat -c %a "$config") == 600 ]] || fail "runtime.env باید متعلق به کاربر استقرار و با مجوز ۶۰۰ باشد."
for key in GT_DB_PASSWORD GT_SECRET_KEY; do
  grep -Eq "^${key}=[0-9A-Fa-f]{32,}$" "$config" || fail "مقدار معتبر $key در runtime.env لازم است."
done
docker compose --env-file "$config" -p sanpay-glitchtip -f deploy/glitchtip/compose.yml config --quiet
touch "$gt/enabled"
echo "GlitchTip برای استقرار بعدی آماده است."

pending=0
missing() { echo "$*" >&2; pending=1; }
[[ -d $mon && -O $mon && $(stat -c %a "$mon") == 700 ]] || missing "پوشه $mon با مجوز ۷۰۰ و مالکیت کاربر استقرار لازم است."
for name in pg_monitor_password grafana_password; do
  file=$mon/$name
  if [[ ! -f $file || -L $file || ! -O $file || ! -s $file || ! -r $file ]]; then
    missing "فایل خصوصی $file آماده نیست."
    continue
  fi
  uid=472
  [[ $name == pg_monitor_password ]] && uid=65534
  if ! getfacl -cn "$file" | awk -F: -v uid="$uid" '
    $1=="user" && $2==uid && $3=="r--" {found=1; next}
    $1=="user" && $2!="" {bad=1}
    $1=="mask" && $3=="r--" {mask=1}
    ($1=="group" || $1=="other") && $3!="---" {bad=1}
    END {exit !(found && mask && !bad)}'; then
    missing "مجوز ACL فقط خواندن برای UID $uid در $file و نصب getfacl را بررسی کنید."
  fi
done
if (( pending == 0 )); then
  # Read the password on stdin, never in the command line.
  if ! docker compose --env-file .env.production -f compose.production.yml exec -T postgres sh -ec '
    PGPASSWORD=$(cat); export PGPASSWORD
    psql -X -w -h 127.0.0.1 -U sanpay_monitor -d "$POSTGRES_DB" -Atc "$1"
  ' sh "SELECT pg_has_role(current_user,'pg_monitor','member') AND NOT rolsuper AND NOT rolcreatedb AND NOT rolcreaterole AND NOT rolreplication AND NOT rolbypassrls AND current_setting('default_transaction_read_only')='on' FROM pg_roles WHERE rolname=current_user" < "$mon/pg_monitor_password" | grep -qx t; then
    missing "نقش محدود sanpay_monitor، رمز و دسترسی PostgreSQL را بررسی کنید."
  fi
fi
if (( pending )); then
  echo "پایش آماده نیست. deploy/monitoring/README.md را بررسی کنید." >&2
  [[ ! -e $mon/enabled ]] || fail "نشانگر قبلی فعال است. پیش از استقرار تنظیمات قبلی را اصلاح کنید."
  exit 0
fi
[[ ! -L $mon/enabled ]] || fail "نشانگر نباید پیوند باشد."
touch "$mon/enabled"
echo "پایش برای استقرار بعدی آماده است."
