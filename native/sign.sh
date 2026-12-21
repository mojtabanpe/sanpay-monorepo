#!/usr/bin/env bash
# Build and verify both upgrades. No upload, no signing secrets in Gradle.
set +x
set -euo pipefail
umask 077
cd "$(dirname "$0")"
: "${ANDROID_HOME:?}" "${KEYSTORE_DIR:?}" "${OUTPUT_DIR:?}" "${PAYMENT_HOST:?approved HTTPS hostname required}"
[[ "$PAYMENT_HOST" =~ ^[a-z0-9.-]+$ && "$KEYSTORE_DIR" = /* && "$OUTPUT_DIR" = /* ]]
tools="$ANDROID_HOME/build-tools/36.0.0"
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
for flavor in employee store; do
  kind=store
  flags=()
  if [[ -n ${GLITCHTIP_DEFINE_FILE:-} ]]; then
    [[ "$GLITCHTIP_DEFINE_FILE" = /* && -f "$GLITCHTIP_DEFINE_FILE" ]]
    flags+=("--dart-define-from-file=$GLITCHTIP_DEFINE_FILE")
  fi
  if [[ $flavor == employee ]]; then
    kind=app
    flags+=("--dart-define=PAYMENT_HOST=$PAYMENT_HOST")
  fi
  flutter build apk --no-pub --release --flavor "$flavor" "${flags[@]}"
  input="build/app/outputs/apk/$flavor/release/app-$flavor-release-unsigned.apk"
  key="$KEYSTORE_DIR/sanpay-$kind-release"
  signed="$work/sanpay-$flavor.apk"
  "$tools/zipalign" -P 16 -f 4 "$input" "$work/$flavor.apk"
  export SANPAY_PASSWORD
  SANPAY_PASSWORD=$(sed -n 's/^SANPAY_PASSWORD=//p' "$key.env")
  test -n "$SANPAY_PASSWORD"
  "$tools/apksigner" sign --ks "$key.jks" --ks-key-alias "sanpay-$kind" \
    --ks-pass env:SANPAY_PASSWORD --key-pass env:SANPAY_PASSWORD --out "$signed" "$work/$flavor.apk"
  unset SANPAY_PASSWORD
  "$tools/zipalign" -c -P 16 4 "$signed"
  node - "$kind" "$signed" "$tools" <<'JS'
const {execFileSync:run}=require('node:child_process');
const assert=require('node:assert/strict');
const [kind,apk,tools]=process.argv.slice(2);
const target=require('../apps/'+kind+'/public/.well-known/assetlinks.json')[0].target;
const info=run(tools+'/aapt',['dump','badging',apk]).toString();
assert.ok(info.startsWith("package: name='"+target.package_name+"' versionCode='4' versionName='1.0.40'"));
assert.match(info,/launchable-activity: name='ir.sanpai.sanpay_mobile.MainActivity'/);
assert.match(info,/android.permission.CAMERA/);
const cert=run(tools+'/apksigner',['verify','--print-certs',apk]).toString().match(/certificate SHA-256 digest: (\w+)/)[1];
assert.equal(cert.toUpperCase(),target.sha256_cert_fingerprints[0].replaceAll(':',''));
console.log(target.package_name,'verified');
JS
done
mkdir -p "$OUTPUT_DIR"
install -m 600 "$work"/sanpay-*.apk "$OUTPUT_DIR/"
