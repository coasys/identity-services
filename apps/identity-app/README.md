# Coasys ID (phone)

The phone app is a Capacitor shell around the development build of `apps/identity-site`. The WebView loads the files in the app package. There is no `server.url`.

The Android application id of this build is `org.coasys.id.dev`. The id `org.coasys.id` is reserved for a later release build. The app name is Coasys ID.

The start page is the site's own `index.html`. That page sends an existing identity to `/me`. With no identity it shows the visitor home. This app adds no screen of its own.

## Origin

The Android origin is `https://coasys-id.invalid`. `server.androidScheme` is `https`. `server.hostname` is `coasys-id.invalid`. No resolver answers that name. Capacitor's local server answers it inside the WebView. There is no `server.url`.

`https://localhost` is the origin of every Capacitor app and of any local https server. The store and the vouch routes must not treat it as proof of this app. Do not set `server.hostname` to `dev.coasys.id`. The local file server would then answer the page's own calls to that host. `identityServices` is that same host.

`allowNavigation` is empty. An `https` link the site opens leaves the WebView and opens in the system browser.

Capacitor html5mode serves the root `index.html` for every path that has no file extension. `DirectoryIndexClient` (Android) serves `path/index.html` for those paths and leaves the address as the page wrote it. `/d#…` stays `/d#…`. On iOS, `DirectoryRouter` maps the same paths to bundled files without a redirect.

## What the key storage does

The wrap key of the master secret moves to native storage. `masterVault` keeps its IndexedDB transactions. On the native path the record holds `nativeSlot` (the identity scid) and the sealed bytes. It does not hold a WebCrypto wrap key. The plain secret is in JavaScript memory only for one `withMaster` call. The page still signs in wasm. Native storage protects the key at rest.

`NativeKeyWrap` (`src/nativeKeyWrap.ts`) is the shared API. Android implements it in `NativeKeyWrapPlugin.kt`. iOS implements the same calls in `ios/App/App/NativeKeyWrap.swift`.

| Call | Result |
| --- | --- |
| `available()` | `{kind: 'keystore'}` on Android, `'keychain'` on iOS, `'none'` on the web |
| `seal({slot, plain})` | `{iv, data}`, base64. One AES-256-GCM key per slot, made on the first seal, never exportable |
| `open({slot, iv, data})` | `{plain}` or a rejection. A bad open never returns other bytes |
| `forget({slot})` | Deletes the key and the stash. A missing slot is not an error |
| `stash({slot, iv, data})` | Writes the sealed blob only, under `noBackupFilesDir` |
| `unstash({slot})` | `{iv, data}`, or `{}` when nothing is stashed |

Phase 1 does not ask for a biometric. On Android 15 (API 35) and newer the key is usable only while the phone is unlocked (`setUnlockedDeviceRequired(true)`); on Android 12 to 14 the flag is off, because the Android documentation says those versions delete such keys when the lock screen is removed. That is not a biometric prompt. Phase 2 needs a new key: `setUserAuthenticationRequired(true)` cannot be turned on for a key that already exists. Phase 2 was not run on the emulator. StrongBox is requested when the API allows it. A failure deletes that alias only when this call was creating it, and makes the key again without StrongBox. A key that was already in the slot is left in place. This emulator accepted the StrongBox flag. That is not proof of a hardware StrongBox.

`android:allowBackup` is `false`. `backup_rules.xml` and `data_extraction_rules.xml` exclude the app data. There is no Block Store and no Credential Manager. The 12 words remain the recovery.

### Migration

A start that finds a wrap key only in IndexedDB seals that secret with the native key, opens it, and signs a fresh challenge with the opened key and verifies it against the public key derived from the original secret. The IndexedDB wrap key is deleted only after verification. A throw at any step leaves the IndexedDB copy. The unit tests cover a plugin that throws on seal, on open, and on a mismatched plain.

On this emulator the compare cannot run. See the table below. The wrap key then stays in IndexedDB. The next start tries again.

### A fresh install (iOS, Lal)

The Keychain item is `ThisDeviceOnly` and is not synchronizable. `unstash` on a fresh install is followed by an explicit confirm in the UI. The string is `This phone still holds an identity. Use it?` The page also says `Say yes only if this is your ID.` The buttons are `Use it` and `Not now`. The page does not use the stashed identity before that answer.

### Limits (measured)

These sentences are the threat this storage answers, and the limits it does not remove.

- A WebView-only reset can drop IndexedDB while the Keystore key and the file in `noBackupFilesDir` remain. The stash can restore the sealed blob. The person confirms first.
- `adb shell pm clear org.coasys.id.dev` removes the WebView profile and `noBackupFilesDir`. After that clear the stash is gone, `unstash` returns `{}`, and the page shows the visitor home. It does not crash. `pm clear` removes the sealed file. Treat the Keystore entry as gone with the app data: this test did not find a usable key afterwards.
- Uninstall removes the same data. The 12 words are the way back.
- A person with root, or a script that runs in this page, can use the key while the page has it open. Native storage does not stop that.
- The open secret exists as bytes in JavaScript for the length of `withMaster`. The same is true of the web path today.
- This build must not promise "your master key lives in this app" as survival across a data clear. The native plugin is in the APK. On WebView 124 migration needs Ed25519 support that this version lacks.

When the native key cannot be opened, the page says: `The key on this phone cannot be opened. Restore your ID with your recovery phrase.`

## WebView facts (emulator)

AVD `coasys35`, image `system-images;android-35;google_apis;x86_64`, display 1080×2400. Android System WebView `124.0.6367.219`. User agent contains `Chrome/124.0.6367.219`. Origin `https://coasys-id.invalid`.

AVD `coasys361`, image `system-images;android-36.1;google_apis;x86_64` (revision 4, userdebug, Android 16). Android System WebView `134.0.6998.135` (`com.google.android.webview`). Ed25519 `generateKey` still fails there (`NotSupportedError`). The Chromium snapshot bucket has no `Android_x64` prefix. `Android/1782988` `SystemWebView.apk` is version `162.0.8246.0`, package `com.android.webview`, and its only native library is `armeabi-v7a`, so it was not installed on this x86_64 emulator.

| Check | Result |
| --- | --- |
| Ed25519 `generateKey` | Fails. `NotSupportedError`: `Algorithm: Unrecognized name`. Sign and verify were not reached. Chromium WebView 137 or newer is required. Safari/WKWebView 17 or newer is the iOS floor. |
| AES-GCM-256 | Generate, encrypt, and a non-extractable key succeed. A 32-byte plain gives a 48-byte ciphertext. |
| IndexedDB across process death | A marker in database `coasys-probe` survived force-stop and a new start. |
| Native seal across process death | `available` returned `{kind:'keystore'}`. `seal` then `open` of a probe string (not a master key) matched. After force-stop, `unstash` and `open` of that probe still matched. The sealed file was in `no_backup`. |
| `pm clear org.coasys.id.dev` | The app starts. The visitor home is shown. `no_backup` is empty. `unstash` of the probe slot returns `{}`. On WebView 124, `/create`, `/restore`, `/d`, `/connect` and `/me` show "Update Android System WebView" and load no site script. |
| Move of a real wrap key | Not completed on this WebView. The tested revision failed during Ed25519 import. `adoptNative` then keeps the IndexedDB wrap key. |
| Camera on `/d` | The manifest has `CAMERA`. The system dialog asks to allow pictures and video. "While using the app" grants it. `getUserMedia` returns a live track. The frame was 960×1280 (`readyState` 4). The emulator flag `-camera-back virtualscene` painted its room into the page. The deep-link screen has no `video` element. |
| Clipboard | `navigator.clipboard.writeText` and `readText` throw `NotAllowedError` (permission denied) with no user gesture. This app adds no clipboard plugin. |
| Deep link fragment | A cold `VIEW` of `https://dev.coasys.id/d#coasys:device:1:fake-device-string` keeps the fragment. The approve page reads `window.location.href`, then `replaceState` removes the hash. The page shows "Is the computer in front of you?" with Yes and Stop. No camera is open yet. |

`/create` was opened after the clear. The email step is on screen. The captcha frame `https://dev-check.coasys.id/` failed in the WebView with `net::ERR_BLOCKED_BY_RESPONSE`. No email was sent. No account was created on `dev.coasys.id`. A full create also needs a store and, on this WebView, Ed25519, which this image does not have.

## Hosts the app origin must be allowed on

Do not change a staging or production host for this. The dev hosts need the app origin `https://coasys-id.invalid`. The iOS origin is `capacitor://coasys-id.invalid` (pinned by NativeKeyWrap). Allow this origin too on the three restricted development routes below.

| Host | What it checks | What the dev deploy needs |
| --- | --- | --- |
| `https://store-dev.coasys.app` | `CORS_ORIGINS` is `AllowOrigin::list` on writes and on reads that are not public (`identity-store/src/routes.rs`, `main.rs`). | Add `https://coasys-id.invalid`. |
| `GET /v1/logs/{scid}` and `GET /v1/heads/{scid}` on that store | `AllowOrigin::any()`. | No change. |
| `https://dev.coasys.id/api/vouch/*` | Dev worker `CORS_ORIGINS`. A browser call is cross-origin from this app. | The list carries `https://coasys-id.invalid`. [identity-services#24](https://github.com/coasys/identity-services/pull/24) does that in code. It is not deployed yet. |
| `https://dev-check.coasys.id` | The captcha page checks `event.origin` against `CAPTCHA_SITE_ORIGINS` and sets `frame-ancestors` to that list (`src/captcha/page.ts`). | The list carries `https://coasys-id.invalid`. The same pull request does that in code. The emulator, on the old origin, showed the frame blocked. |

## Deep links

The QR code a desktop shows is `https://<site>/d#coasys:device:1:…`. The code of a new host is `https://<site>/invite#host=…`: the camera on `/d` takes it too and goes to `/invite`, where the person confirms the address. This app claims only these two paths, on `dev.coasys.id`.

The manifest has four intent filters, all `android:autoVerify="true"`, scheme `https`, host `dev.coasys.id`:

- `android:path="/d"`
- `android:pathPrefix="/d/"`
- `android:path="/invite"`
- `android:pathPrefix="/invite/"`

`pathPrefix="/d"` is not used. It would also match `/downloads`. `/o` is not claimed. `/o` replaces the location with `coasys://link`.

`routeDeepLink` (pure, unit-tested) returns `/d` or `/invite` plus the fragment, or nothing. A link comes in one of two ways, or in both: as an event (`appUrlOpen`), or as the launch link (`App.getLaunchUrl`), which the system names again on every page. `openLinks.ts` takes both. An event takes the page in the turn it comes, before any wait. A launch link is followed once per WebView session: `sessionStorage` key `coasys-app-launch` holds a SHA-256 of each followed link, never a link, because an invite's secret is in its fragment. The start page waits for the launch link, looks for the ID, and looks again whether a link came (`whoseStart` in `homeLaunch.ts`), so `/me` never replaces the page of a link.

When the app is not installed, the `https` URL opens in the browser. App Links do that with no extra page.

### Files the site serves

Development build only, from `config/development.json` `identityApp`:

| File | Value |
| --- | --- |
| `/.well-known/assetlinks.json` | One statement. `relation` is `delegate_permission/common.handle_all_urls`. `namespace` is `android_app`. `package_name` is `org.coasys.id.dev`. `sha256_cert_fingerprints` is `4B:A5:1B:36:E1:14:8B:C7:38:95:17:39:98:A3:FA:91:52:A4:B2:3F:55:CB:99:B9:DA:96:57:9E:46:35:EF:6B`. |
| Content-Type | `application/json` |
| Other headers | The locked page rule in `headers.ts`: CSP, `nosniff`, `no-store`, `X-Frame-Options: DENY`, and the rest of that rule. |
| Redirect | None. nginx uses `location = /.well-known/assetlinks.json` and `try_files` of that file. |

The fingerprint is public. It is the debug key below. The Coasys app ids `org.coasys.app.dev` and `org.coasys.app.dev.debug` still have no fingerprint, so the build warns and omits those statements. Staging and production do not serve this file.

The development build serves `/.well-known/apple-app-site-association` for `8R47Z975KF.org.coasys.id.dev` with `/d`, `/d/`, `/invite` and `/invite/`. The Team ID is `identityApp.appleTeamId` in `config/development.json`, read by its owner from the record of an uploaded build. The Coasys app (`nativeApp`) has none yet, so `/email/done` is not in the file. Never invent one. Staging and production serve no such file.

What a human does for Universal Links:

1. In the Apple developer account, turn on Associated Domains for the App ID. The entitlement `applinks:dev.coasys.id` is in the project already.
2. Deploy the site to dev. No other step on the server: the header rules carry the type and there is no redirect. Check it: `curl -i https://dev.coasys.id/.well-known/apple-app-site-association` answers 200 and `application/json`.
3. Install the app again. Apple's servers keep the old answer for up to a day; a development build can skip them with `applinks:dev.coasys.id?mode=developer` and the developer switch of the phone.
4. Tap a link to `https://dev.coasys.id/invite#host=…` in Mail or Notes. A tap in Safari on a page of dev.coasys.id stays in Safari: that way is the scheme below.

### The app's own scheme

A page in the phone's browser opens the app with `org.coasys.id.dev://d?here=1#…` or `org.coasys.id.dev://invite?here=1#…` (`apps/identity-site/README.md`, "The app and the browser on one phone"). `org.coasys.id.dev://` alone brings the app to the front as it was. The scheme is the app id (`appId`), so the release build gets its own. It is in `Info.plist` (`CFBundleURLTypes`), `strings.xml` (`custom_url_scheme`) and the site's `appScheme`; a test holds the four together.

Another app can register the same scheme, and any web page can open this app with it. So `routeDeepLink` takes only the two pages, and each asks the person before it does anything. The secret of an operator's invite never goes this way: the site makes no such link and the app takes none.

## iOS development build

The bundle id is `org.coasys.id.dev`. From the repository root, run:

```sh
pnpm --filter ./apps/identity-app build:web
cd apps/identity-app
pnpm exec cap sync ios
xcodebuild -project ios/App/App.xcodeproj -scheme App -configuration Debug \
  -destination 'generic/platform=iOS Simulator' CODE_SIGNING_ALLOWED=NO build
```

Open `ios/App/App.xcodeproj` in Xcode to run it. The Swift packages use the local pnpm install. Do not copy the WebView build into git.

| iOS check | Result or limit |
| --- | --- |
| Xcode 26.6, iPhone 17 simulator, iOS 26.3 | The unsigned Debug build launched. In a temporary app copy with `server.hostname` set to `coasys-id.invalid`, a test page saw `capacitor://coasys-id.invalid` and `available()` returned `keychain`. This identifies the plugin, not access to the Keychain. |
| Ed25519 | In a secure context, WebCrypto generated a non-extractable private key and signed the UTF-8 bytes of `coasys-id-ios-test`. Node and the store's verification primitive (ed25519-dalek 2.2.0, verify_strict) accepted the signature and rejected an altered message. This did not submit a store request. |
| Empty message | Before the hostname change, WKWebView verified RFC 8032 test 2 (one byte), but returned false twice for test 1 (empty). Node accepted both. Both rejected altered messages. Do not rely on empty-message verification on this simulator. |
| CAPTCHA | A temporary page in the app framed the Worker widget on loopback with a stub provider. With `capacitor://coasys-id.invalid` in the exact origin list and frame-ancestors, init and ready passed both ways with the expected binding. The live dev header allowed only `https://dev.coasys.id` on 2026-12-28. Retest after deployment with the real provider. |
| Update | Test build 105 committed an IndexedDB marker. Build 106 installed over it without uninstalling and read the same marker. Keep the bundle ID and iOS origin stable. This does not test signed Keychain persistence. |
| Unsigned Keychain probe | The initial test-slot delete failed with OSStatus `-34018` (no application identifier or Keychain access group). Seal, open, tamper rejection, stash and deletion still need a signed run. |
| NativeKeyWrap | One AES-256-GCM key per slot in the Keychain. The item uses `WhenUnlockedThisDeviceOnly` and does not sync. It stores the authenticated stash with the key. Forget deletes the item. |
| Key access | The native code can read the key. The WebView cannot export it through the plugin. This is not a Secure Enclave key. Phase 1 has no biometric prompt. Capacitor logging is off because open returns plaintext. |
| Universal Links | The entitlement names only `applinks:dev.coasys.id`. SwiftUI passes browsing activities to Capacitor. Test a real tap on a signed device after the site serves the association file described above. |
| Camera | The app declares why it needs the camera. Test QR capture on a device. |

## Signing

The dev flavor uses a committed debug keystore, `apps/identity-app/android/app/debug.keystore`. The store password is `android`. The key password is `android`. The alias is `androiddebugkey`. This file is not a secret. It is the public Android debug convention, for the dev environment only. `.gitleaks.toml` allowlists that path for that reason.

Anybody can sign an app as `org.coasys.id.dev`, because the keystore is public. Its links are served on `dev.coasys.id` only. Staging and production do not list this fingerprint, and they serve no `assetlinks` entry for an `org.coasys.id` package. If dev IDs start to matter, a human makes a private dev signing key.

The APK that CI publishes is the `dev` build type. `debuggable` is false. It is signed with this same public debug keystore. The fingerprint in `assetlinks.json` stays the fingerprint of that key. A local emulator build stays the `debug` build type, because the frame probe attaches to a debuggable WebView.

A release key is human-only. Do not create one in CI or on a workstation for this app. A later release job needs these GitHub Actions secrets, set by a person:

- `ANDROID_KEYSTORE_BASE64`
- `ANDROID_KEYSTORE_PASSWORD`
- `ANDROID_KEY_ALIAS`
- `ANDROID_KEY_PASSWORD`

Play App Signing holds the app signing key. The release SHA-256 fingerprint of that key is the value production `assetlinks.json` must publish. This repository does not contain that fingerprint.

## CI and the download page

Workflow `.github/workflows/android-debug-apk.yml`. It runs on a push to `dev` and on pull requests. Job `android-debug-apk` has `contents: read`. Job `publish-dev-apk` runs only on a push to `dev` and has `contents: write`. A pull request never gets a write token.

The read-only job runs the app unit tests, the app typecheck, and the site unit tests, then `assembleDev` with JDK 21 and Android SDK platform `android-37.0`. It uploads `app-dev.apk` as the artifact `coasys-id-dev`. The publish job writes `coasys-id-dev.apk.sha256` (`sha256sum` of the APK) and `coasys-id-dev.json` (`commit` and `sha256`). On a push to `dev` it replaces those three assets on the pre-release `identity-app-dev`. The release notes are: Test build. Use a throwaway ID only. Anybody can make an update for this app.

The development site has `/app/` ("Get Coasys ID for Android (dev build)"). The link is `appDownload` in `config/development.json`: `https://github.com/coasys/identity-services/releases/download/identity-app-dev/coasys-id-dev.apk`. The same directory has `coasys-id-dev.apk.sha256` and `coasys-id-dev.json`. The page links to those two files. It does not fetch them. Staging, production, and e2e do not build that page.

## Build

```
pnpm --filter ./apps/identity-app test
pnpm --filter ./apps/identity-app typecheck
pnpm --filter ./apps/identity-app build:android
```

`build:android` builds the identity site with `COASYS_ENV=development`, copies `dist` to `www`, bundles `app-shell.js` into those pages, runs `cap sync android`, and runs `gradlew assembleDebug`.

`node scripts/copy-web.mjs --selftest` also writes `www/native-selftest.html`. That page calls the real `sealMaster`, `withMaster`, `adoptNative`, `forgetSlot` and `unstash` with a random throwaway secret. `build:android` does not pass `--selftest`. The page is not in the app a person installs.

## An old WebView

`keysSupported` in `apps/identity-site/src/browserKey.ts` is the site's check: it tries `generateKey` for Ed25519. Only `/link` uses it, and that page says "This browser is too old". `/create`, `/restore`, `/d`, `/connect` and `/me` do not. They start, and the flow fails when a key is needed. `device.ts` only decides phone or computer. It does not look at WebCrypto.

Inside the app, a phone route's first document is `webview-gate/index.html`. That file loads `app-shell.js` and no site script. A sibling module does not wait for the shell's top-level await, and `trusted-types 'none'` forbids the shell from inserting the site script itself. On that document, when `Capacitor.isNativePlatform()` and Ed25519 is missing, the shell draws one page and does not return. No key is made. Nothing is sent. The title is "Update Android System WebView". The text says this WebView is too old, that Coasys ID needs Android System WebView 137 or newer, and how to update it in Google Play. The last line is the `Chrome/<version>` token from the user agent. "Try again" reloads. When Ed25519 works, the shell opens the same path with `?coasys_app=1`, and the local server then serves the real page. A WebView whose version is known to be below 137 never receives that page. A phone browser does not load `app-shell.js`, so it does not show this page.

The same page is shown when the document is the native app and `window.androidBridge` is missing. The app treats `WEBVIEW_SERVER_URL` as native, because removing the JavaScript interface makes `Capacitor.getPlatform()` report `web`. When the Chrome major is 137 or newer, the page adds: "This phone's WebView cannot keep the key safe. Coasys ID will not run here." No key is made. Nothing is sent.

`MainActivity.onCreate` calls `removeJavascriptInterface("androidBridge")` as soon as `super.onCreate` returns. On the normal path the bridge is a message listener, and that call removes nothing. When Capacitor fell back to the JavaScript interface, the interface is removed and the app shows the page above. `android.useLegacyBridge` is false. `android.minWebViewVersion` is 137. The plugin also rejects every call with "the bridge is not origin-restricted" unless the message-listener feature is present, the legacy bridge is off, and the WebView major is at least 137.

## Frame probe

`scripts/frame-probe.mjs` checks a running debug build. The debug build is debuggable, so the WebView exposes a devtools socket. From `apps/identity-app`, with the app in the foreground:

```sh
node scripts/frame-probe.mjs
```

The script runs `adb forward tcp:9222 localabstract:webview_devtools_remote_<pid>`, injects `<iframe src="https://dev-check.coasys.id/">`, and attaches to that frame. It expects `typeof window.androidBridge === 'undefined'` and `typeof window.Capacitor?.Plugins?.NativeKeyWrap === 'undefined'` in the frame, and a thrown error from `window.top.androidBridge.postMessage`. WebView 124 is enough. The probe does not need Ed25519.

`node scripts/frame-probe.mjs --expect-bridge` is for a throwaway build with `android.useLegacyBridge: true` and without `removeJavascriptInterface`. That frame must see `androidBridge`, and a seal from the main frame must reject with "the bridge is not origin-restricted". Do not commit that throwaway.

## HOW TO TEST ON A PHONE

These steps are for the dev APK. It is a test build. Use a throwaway ID only. Anybody can make an update for this app.

1. Open `https://github.com/coasys/identity-services/releases/download/identity-app-dev/coasys-id-dev.apk` on the phone and download the file. The SHA-256 and the commit are the sibling files `coasys-id-dev.apk.sha256` and `coasys-id-dev.json` on the same release.
2. Android asks before it installs an app that did not come from the Play store. Allow install from this source (the browser, or the Files app). Then install.
3. Open Coasys ID. The first screen shows a line that says `Test build`. That line stays. It cannot be dismissed.
4. To make a throwaway ID, choose the visitor action that starts creation and follow the 12 words. Write the 12 words down. They are the only way back. Do not use an ID you care about.
5. What works in this build: the app opens, the start page shows, and a link to `https://dev.coasys.id/d#…` can open the app when the phone has verified the app link. What does not work until the two human steps below are done: creating an ID against the dev services, and installing from a release asset that CI has not published yet. A WebView older than 137 stops on the update page and makes no key.
6. To remove it: Android Settings, Apps, Coasys ID, Uninstall. That deletes the app and the keystore keys it made.

Before an ID can be made in the app, two things have to happen. Each one needs a human:

- identity-services#24 merged and deployed to the dev Worker. The deploy sets `CORS_ORIGINS` and `CAPTCHA_SITE_ORIGINS` to include `https://coasys-id.invalid`. The person who holds the Cloudflare dev secrets does that. Needs a human.
- identity-services#23 merged to `dev`. CI then publishes the APK on the `identity-app-dev` release. Needs a human.

The store host (`store-dev.coasys.app`) has its own CORS list. That list is not these two settings.
