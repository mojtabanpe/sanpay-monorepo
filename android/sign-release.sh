#!/usr/bin/env bash
# Run after :mobile:assembleRelease :mobile:bundleRelease. No secrets go to Gradle.
set +x
set -euo pipefail
umask 077
cd "$(dirname "$0")"
: "${ANDROID_HOME:?}" "${KEYSTORE_DIR:?}" "${OUTPUT_DIR:?}"
tools="$ANDROID_HOME/build-tools/36.0.0"
mkdir -p "$OUTPUT_DIR"
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
for flavor in employee store; do
  kind=$flavor
  if [[ $flavor == employee ]]; then kind=app; fi
  key="$KEYSTORE_DIR/sanpay-$kind-release"
  export SANPAY_PASSWORD
  SANPAY_PASSWORD=$(sed -n 's/^SANPAY_PASSWORD=//p' "$key.env")
  test -n "$SANPAY_PASSWORD"
  alias="sanpay-$kind"
  prefix="$work/sanpay-$flavor"
  outputs=mobile/build/outputs
  node check-launcher.mjs "$tools/aapt" "$outputs/apk/$flavor/release/mobile-$flavor-release-unsigned.apk"
  "$tools/zipalign" -P 16 -f 4 "$outputs/apk/$flavor/release/mobile-$flavor-release-unsigned.apk" "$work/$flavor.apk"
  "$tools/apksigner" sign --ks "$key.jks" --ks-key-alias "$alias" \
    --ks-pass env:SANPAY_PASSWORD --key-pass env:SANPAY_PASSWORD \
    --out "$prefix.apk" "$work/$flavor.apk"
  jarsigner -keystore "$key.jks" -storepass:env SANPAY_PASSWORD -keypass:env SANPAY_PASSWORD \
    -signedjar "$prefix.aab" "$outputs/bundle/${flavor}Release/mobile-$flavor-release.aab" "$alias"
  unset SANPAY_PASSWORD
  "$tools/zipalign" -c -P 16 4 "$prefix.apk"
  "$tools/apksigner" verify --print-certs "$prefix.apk"
  jarsigner -verify "$prefix.aab"
  node - "$kind" "$prefix" "$tools/aapt" <<'JS'
const {execFileSync: run}=require('node:child_process');
const assert=require('node:assert/strict');
const [kind,prefix,aapt]=process.argv.slice(2);
const target=require('../apps/'+kind+'/public/.well-known/assetlinks.json')[0].target;
const apk=run(aapt,['dump','badging',prefix+'.apk']).toString();
assert.ok(apk.startsWith("package: name='"+target.package_name+"'"));
for(const ext of ['.apk','.aab']){
 const cert=ext==='.apk'
   ?run(process.env.ANDROID_HOME+'/build-tools/36.0.0/apksigner',['verify','--print-certs',prefix+ext]).toString().match(/certificate SHA-256 digest: (\w+)/)[1]
   :run('keytool',['-J-Duser.language=en','-printcert','-jarfile',prefix+ext]).toString().match(/SHA256: ([A-F0-9:]+)/)[1];
 assert.equal(cert.replaceAll(':','').toUpperCase(),target.sha256_cert_fingerprints[0].replaceAll(':',''));
}
JS
done
install -m 644 "$work"/sanpay-*.{apk,aab} "$OUTPUT_DIR/"
