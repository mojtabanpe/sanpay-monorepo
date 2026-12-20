# Sanpay Android

One Android Browser Helper project builds two independent TWA applications.
The employee variant opens https://sanpai.ir/home and handles the HTTPS
`/upg/` result links. The store variant opens https://store.sanpai.ir/
and handles `/qr`. The server retains payment callbacks under `/api/`.

The web manifests provide 192 and 512 px icons. The legacy Android launcher
uses the shared 192 px artwork and the adaptive launcher uses the 512 px
maskable artwork. Keep the two launcher files in sync with the PWA artwork.

## Release

Use JDK 17, Gradle 9.3.1, SDK 36 and Build Tools 36.0.0. Before a new
market release, increase versionCode and update versionName in mobile/build.gradle.

```sh
cd android
gradle --no-daemon :mobile:assembleRelease :mobile:bundleRelease
bash sign-release.sh
```

Set KEYSTORE_DIR and OUTPUT_DIR outside the checkout. The signing script
uses sanpay-{app,store}-release.jks with aliases sanpay-app and sanpay-store,
and the matching .env files containing SANPAY_PASSWORD for the key and store.
Keep protected backups for app updates. Signatures must match the fingerprints
in the two web projects. Use APK for direct installation and AAB for a store.

The manual Android workflow runs on master. Configure SANPAY_APP_JKS_BASE64,
SANPAY_STORE_JKS_BASE64, SANPAY_APP_PASSWORD and SANPAY_STORE_PASSWORD as
Actions secrets. Only the four signed binaries are uploaded as artifacts.
The workflow does not publish to any market.

## Domain verification

Serve each project's public/.well-known/assetlinks.json directly over HTTPS
as application/json. If a market re-signs an app, add its app-signing
certificate fingerprint to the corresponding file before distribution.
On Android 12 or later verify installed apps with the following commands.

```sh
adb shell pm get-app-links ir.sanpai.app
adb shell pm get-app-links ir.sanpai.store
```

Check fullscreen browser integration, the employee camera permission,
manual code entry and mock payment return on a test environment.
