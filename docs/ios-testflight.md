# Coasys ID: iOS target and TestFlight

Status: documentation only. Checked on 2026-12-28 at origin/dev
`9aa98be36ddc990103e6870d53e36db9d358dc18`.
Marvin's Capacitor shell does not exist yet. These steps do not claim that a
native build, signing setup, link association, or upload has passed.

## 1. Set the target

1. Nico and Josh must approve the product name, Apple team, and bundle ID first.
   `Coasys ID` and the bundle ID are proposals, not assigned values. Do not
   replace the existing Coasys app IDs without a separate decision. The
   Android application ID is `org.coasys.id.dev` for the dev flavor, with
   `org.coasys.id` kept for release (Marvin, `feat/identity-app`). The proposal
   for iOS is the same pair: `org.coasys.id.dev` for the dev build and
   `org.coasys.id` for release.
2. Use one version variable, `CAP_VERSION`, for the exact Capacitor version that
   Marvin pins. Start with a supported release in the Capacitor 7 line if that
   is his choice. Set the same exact version for core, CLI, and iOS. Commit the
   lockfile in the later shell change. Check the matching version's requirements
   before a version change. Capacitor 7 documents iOS 14+ and Xcode 16+ [1].
   These minimums do not satisfy every App Store upload rule: Apple's current
   upload page requires iOS builds made with Xcode 26 or later [7]. Select a
   macOS runner image with that Xcode, and verify `xcodebuild -version`.
3. The shell is the pnpm workspace member `apps/identity-app/` on branch
   `feat/identity-app`. It owns `capacitor.config.ts`, and its `webDir` is the
   `development` build output of `apps/identity-site` (Marvin's layout). The
   file is shared by Android and iOS: do not put any setting for one
   platform only into it. The configuration below shows the iOS view [2]:

   ```ts
   import type { CapacitorConfig } from '@capacitor/cli';
   const config: CapacitorConfig = {
     appId: 'org.coasys.id.dev', // DECISION: the approved bundle ID (release: org.coasys.id)
     appName: 'Coasys ID', // DECISION: confirm the name
     webDir: '../identity-site/dist', // Marvin's shell: the site's development build
   };
   export default config;
   ```

4. Run these commands from the repository root in the later shell change.
   `CAP_VERSION` must contain Marvin's exact pin. `COASYS_STORE_KEY` is a public
   store DID, not a signing key. Select the correct build universe and public
   store DID; do not use the script's local fallback for TestFlight.

   ```sh
   unset NODE_ENV
   pnpm install --frozen-lockfile
   cd apps/identity-site
   pnpm add --save-exact @capacitor/core@"$CAP_VERSION" @capacitor/ios@"$CAP_VERSION"
   pnpm add -D --save-exact @capacitor/cli@"$CAP_VERSION"
   COASYS_ENV=development COASYS_STORE_KEY="$COASYS_STORE_KEY" pnpm build
   npx cap add ios
   npx cap sync ios
   npx cap open ios
   ```

   `npx` must use the installed CLI, not download an unpinned CLI. Run `add`
   once. Run the web build and `sync` after each web change. These commands add
   `apps/identity-app/ios/`, including the Xcode project. The default CocoaPods
   workspace is `ios/App/App.xcworkspace`, with scheme `App` [1]. Confirm that
   path when Marvin supplies the shell; an SPM shell can have a different path.
5. Keep the web assets in the app. Do not use a production `server.url` to turn
   the app into a remote web page. Check absolute paths, API origins, CSP, WASM,
   camera access, and vault storage under Capacitor's local origin. A browser's
   existing master-key storage does not move into the app by itself.
6. Use this product message: “Your master key lives in this app. Use it to sign
   in and sign out other devices.” Keep the existing warnings: removal can take
   minutes, and other copies of a master key are a product decision. Test create,
   restore, link, and remove on a real phone before distribution.

## 2. Associate the identity domains

1. Use the actual routes, not a new `/approve` or `/scan` URL:
   - `src/linkCode.ts` takes the path and fragment from the core's `deviceLink`
     and replaces its origin with the current site origin.
   - `src/approveLink.ts` accepts a device string with the `coasys:device:1:`
     prefix. `src/screens/approve.ts` handles the camera and an opened link.
     The QR address is `/d#coasys:device:1:…`.
   - The computer's `/link` page produces the QR. It is not the phone's approval
     destination. `/d` is the phone's scan and approval page.
   - `src/gate.ts` and the site README describe phone setup QR codes for
     `/create` and `/restore`. Include these routes too.
   - `/email/done` is an existing callback to the Coasys app. `/o` hands offers
     to `coasys://link`. Do not capture either route for Coasys ID by default.
2. In Xcode, open the workspace. Select **App project > App target > Signing &
   Capabilities > + Capability > Associated Domains** [3]. Add
   `applinks:dev.coasys.id`. Add `applinks:staging.coasys.id` and
   `applinks:coasys.id` only if this app must handle those universes.
   Do not include `https://`, a path, or a trailing slash.
3. Confirm that `ios/App/App/App.entitlements` contains the following key.
   Set **Build Settings > Code Signing Entitlements** to `App/App.entitlements`
   for the target's build configurations. The list below assumes one app for
   all three domains; remove domains that Nico does not approve.

   ```xml
   <key>com.apple.developer.associated-domains</key>
   <array>
     <string>applinks:dev.coasys.id</string>
     <string>applinks:staging.coasys.id</string>
     <string>applinks:coasys.id</string>
   </array>
   ```

4. Serve this JSON for the **new identity app entry** on each approved domain.
   Replace `TEAMID.bundleid` with the human-confirmed application identifier,
   for example the approved Team ID followed by `.` and the approved bundle ID.
   The string is a template, not deployable data. Confirm the application
   identifier prefix from the signed app, especially for a transferred app [3].

   ```json
   {
     "applinks": {
       "details": [
         {
           "appIDs": ["TEAMID.bundleid"],
           "components": [
             { "/": "/d" },
             { "/": "/d/" },
             { "/": "/create" },
             { "/": "/create/" },
             { "/": "/restore" },
             { "/": "/restore/" }
           ]
         }
       ]
     }
   }
   ```

   These exact paths match with or without a fragment. Do not filter the secret
   fragment in the association file. Keep the existing Coasys app's separate
   `/email/done` entry in `details`. Use separate entries if the teams differ.
   Do not give the new identity app every existing Coasys app callback.
5. Extend the existing generator in a later code change. This repository
   already has `apps/identity-site/appLinks.ts`, `site-build.ts`, `headers.ts`,
   and `config/{development,staging,production}.json`. `site-build.ts` writes
   `dist/.well-known/apple-app-site-association` and
   `dist/.well-known/assetlinks.json`. There is no `public/` folder to populate.
   The site build writes both association files from its `nativeApp` config.
   The public Team ID goes into `config/development.json` `appleTeamId`; Marvin
   lists the exact values in the shell PR.
   The current generator associates only `/email/done`; `appleTeamId` is null
   and Android certificate lists are empty. Missing values omit the files.
   It cannot yet express distinct app IDs and route sets for both apps.
   Do not put an invented Team ID into that configuration. Extend the model,
   generator, header rules, and tests together after the human decisions.
6. Preserve JSON headers from `headers.ts`. Serve the extensionless Apple file
   at `https://dev.coasys.id/.well-known/apple-app-site-association`, with status
   200, `Content-Type: application/json`, and no redirect, login, or HTML
   fallback [3]. Repeat on staging and production when enabled. The API Worker
   in `wrangler.toml` handles `/api/*`; it is not the static-site file host.
   `.github/workflows/deploy.yml` deploys staging and production site assets to
   Cloudflare Pages. The dev host builds and serves the dev site separately.
   Its operator must serve the generated file with the same headers and no
   redirect. Persistent deployment configuration belongs in `coasys/ops`.
7. Marvin must extend Android App Links to the same approved routes. Retain the
   existing email callback association. The matching file structure is:

   ```json
   [{
     "relation": ["delegate_permission/common.handle_all_urls"],
     "target": {
       "namespace": "android_app",
       "package_name": "APPROVED_ANDROID_APPLICATION_ID",
       "sha256_cert_fingerprints": ["HUMAN_SUPPLIED_RELEASE_CERT_SHA256"]
     }
   }]
   ```

   This is a template. The human supplies the public release-certificate
   fingerprint, never the private key. Serve it at `/.well-known/assetlinks.json`.
   The Android manifest's verified HTTPS intent filters restrict the paths;
   this JSON does not. Do not replace the existing app's entries.
8. Check the live response without following redirects:
   `curl -i https://dev.coasys.id/.well-known/apple-app-site-association`.
   Check the parsed JSON and the installed app's entitlement. Test a QR and
   a tapped link from another app with Coasys ID installed, cold and running.
   Test the browser fallback without the app. Apple caches association files;
   allow for cache delay after a change. Safari same-domain navigation can
   remain in Safari [3]. A Universal Link does not install an absent app;
   testers must install from TestFlight first.
9. Marvin must route the full incoming URL, including its fragment, into the
   packaged app. Handle cold launch and `appUrlOpen` [4]. Allow only approved
   domains and paths. Keep the warning, the in-front-of-you confirmation, and
   the typed match code. Never approve from the URL alone or log the fragment.

## 3. Human account and signing steps

Only Nico and Josh carry out this section. Bots must not log in, create keys,
request credentials, read secret values, or set secrets. Never send these values
through chat, agent-mail, issue bodies, logs, or this repository. A human must
operate any credential-bearing CI run and its temporary signing environment.
This document does not authorize an agent to run that job.

1. **Enroll or select the team.** Open <https://developer.apple.com/programs/enroll/>.
   Nico must name the legal owner and a human Account Holder. For an organization,
   that person needs legal authority, a legal entity, and normally a D-U-N-S
   number [5]. Use an existing paid team if appropriate. In
   <https://developer.apple.com/account/>, open **Membership details** and record
   its Team ID. Give the implementer only the public Team ID and bundle decision.
2. **Register the identifier.** Open
   <https://developer.apple.com/account/resources/identifiers/list>.
   Select **Identifiers > + > App IDs > App > Continue**. Enter the description
   and **Explicit** bundle ID. Select **Associated Domains > Continue > Register**
   [6]. Do not select Push Notifications: the current QR link flow does not need
   APNs. Reassess only if a later product requirement adds push.
3. **Create the app record.** Open <https://appstoreconnect.apple.com/>.
   Select **Apps > + > New App**. Select iOS, the approved name (proposal:
   `Coasys ID`), primary language (proposal: English (U.S.)), the registered
   bundle ID, a unique internal SKU (proposal: `coasys-id-ios`), and user access.
   Select **Create** [8]. The SKU is not a signing key. Confirm the bundle ID
   before the first upload; changing it later requires a different app record.
4. **Create testing groups.** In the same app, select **TestFlight > Internal
   Testing > +**. Name the group (proposal: `Coasys team`) and select **Create**.
   Select the group, then **Invite Testers**. Testers must be eligible App Store
   Connect users with app access. There can be up to 100 internal testers [9].
   After upload and processing, select **Add Builds**, choose the build, enter
   **What to Test**, and start testing. For external testers, first create the
   internal group, then select **External Testing > + > Create > Add Builds**.
   Supply beta description, feedback address, review contact, and review access
   instructions. Submit for Beta App Review before external distribution [10].
   Do not put a real person's master key or recovery words in review notes.
5. **Choose automatic signing (recommended).** At
   <https://appstoreconnect.apple.com/>, the Account Holder selects **Users and
   Access > Integrations > App Store Connect API > Request Access** if needed.
   The Account Holder or Admin selects **Team Keys > Generate API Key** (or **+**),
   gives it a name, selects the required role, and selects **Generate** [11].
   Use a role that permits upload and the required signing resources; verify
   those permissions with the team. Team keys can span all apps; treat them as
   high-impact credentials. Record the Issuer ID and Key ID. Download the `.p8`
   once and store it in the human's secure store. The human enables **Automatically
   manage signing** and selects the team in Xcode's **Signing & Capabilities**.
   Use `xcodebuild -allowProvisioningUpdates` with `-authenticationKeyPath`,
   `-authenticationKeyID`, and `-authenticationKeyIssuerID` in the later CI job.
   The API key authenticates Apple requests; it is not an Apple Distribution
   signing identity. Automatic signing must obtain a usable signing identity
   and profile on that runner. Prove this in a human-operated run. Do not assume
   that an empty keychain plus a `.p8` is sufficient in every team configuration.
6. **Use manual signing if automatic signing cannot supply the identity.** At
   <https://developer.apple.com/account/resources/certificates/list>, select
   **Certificates > + > Apple Distribution**. A human makes the CSR on a human
   Mac and completes Apple's steps. In **Keychain Access > My Certificates**,
   export the certificate with its private key as a password-protected `.p12`.
   At <https://developer.apple.com/account/resources/profiles/list>, select
   **Profiles > + > Distribution > App Store Connect**, then the App ID and
   certificate; generate and download the profile. The profile must contain
   Associated Domains. A human imports the identity into an isolated runner
   keychain, installs the profile, and sets manual signing and the matching
   export profile. Delete the temporary keychain and profile after the run.
   `fastlane match` is another option [12], but needs a separately approved
   encrypted signing store and access/password secrets. It is not covered by
   the minimal secret list below. Do not enable it without that human setup.
7. **Set CI secrets without exposing the values.** This repo uses GitHub Actions,
   not CircleCI (`.github/workflows/ci.yml` and `deploy.yml`). A human opens
   <https://github.com/coasys/identity-services/settings/environments> and creates
   **Settings > Environments > New environment > ios-testflight**, with human
   required reviewers and approved release branches. Under that environment's
   **Environment secrets > Add secret**, set these exact proposed names:

   | Name | Human supplies |
   | --- | --- |
   | `APPLE_TEAM_ID` | Public Apple team identifier |
   | `ASC_KEY_ID` | API Key ID |
   | `ASC_ISSUER_ID` | Team API Issuer ID |
   | `ASC_KEY_P8_BASE64` | Base64 of the downloaded private `.p8` |

   Manual signing additionally needs `IOS_DIST_CERT_P12_BASE64`,
   `IOS_DIST_CERT_PASSWORD`, and `IOS_PROFILE_BASE64`. The human creates an
   ephemeral keychain password inside the job; it need not be a persistent
   secret. Base64 is encoding, not encryption. Do not print it. Keep the API
   credentials for upload even with manual certificate signing. If repository
   secrets are required instead, the path is **Settings > Secrets and variables
   > Actions > New repository secret** at
   <https://github.com/coasys/identity-services/settings/secrets/actions>.
   Prefer the environment gate. Never expose signing to untrusted PR code or
   `pull_request_target`. Restrict workflow edits and log access. Do not ask a
   bot to check that a secret's value is correct.
8. **Decide export compliance.** The app uses cryptography; do not answer that it
   uses none. The web code uses standard cryptography through identity WASM and
   Web Crypto, including signing and sealed storage, not only HTTPS. Standard
   algorithms alone do not prove an exemption [13]. Nico or Josh must inventory
   the shipped WASM/native dependencies, assess authentication/signature and
   storage exemptions, and check country rules, including France where relevant.
   In **Apps > Coasys ID > TestFlight > build > Missing Compliance > Manage**,
   answer the encryption questions for that build. If the human confirms that
   all encryption is exempt, set `ITSAppUsesNonExemptEncryption` to Boolean
   `false` in `ios/App/App/Info.plist` and retain the exemption rationale.
   If non-exempt encryption exists, use `true`, submit the required documentation
   under **App Information > App Encryption Documentation**, and attach the
   approved declaration to the build. Do not commit `false` as an assumed answer.
9. **Supply privacy and camera information.** In
   <https://appstoreconnect.apple.com/>, open **Apps > Coasys ID > App Privacy**.
   Enter the privacy policy URL and accurate data-use answers. A human must
   check email checks, identity records, the store, CAPTCHA, diagnostics, and
   any SDK before making a “Data Not Collected” claim. Supply the TestFlight
   beta information and review contact. In `ios/App/App/Info.plist`, propose:

   ```xml
   <key>NSCameraUsageDescription</key>
   <string>Scan the code on the computer to link it to your Coasys ID.</string>
   ```

   This text follows `src/screens/approve.ts`: “Scan the code” and “Point the
   camera at the code on the computer.” Ask only when the person starts scanning.
   No microphone or photo-library permission is needed for this camera-only
   flow. Check the permission requirements of Marvin's selected scanner [14].
10. **Upload and release to testers.** A human carries out the approved build
    procedure. Wait for Apple's processing email [7], resolve compliance, and
    add the build to the internal group. Test installation, link opening,
    scanning, create/restore, removal, and failure states on an actual iPhone.
    Only then request external review and invite external testers. TestFlight
    builds expire after 90 days [9].

## 4. CI sketch: `ios-testflight` (not a workflow)

1. Add no workflow in this documentation change. After the shell is ready, use
   GitHub Actions with manual dispatch, `environment: ios-testflight`, read-only
   repository permissions, and a pinned macOS image with a supported Xcode.
   A human must approve and operate credential-bearing jobs. No Apple Account
   password or interactive login is part of this design.
2. Checkout an approved commit. Install pinned Node, pnpm, and dependencies.
   Select the public universe and store DID in reviewed configuration, not as
   signing secrets. Build the site, then run `npx cap sync ios` in the shell root.
   Run tests and an unsigned simulator build before the signing stage.
3. The human-controlled signing stage decodes `ASC_KEY_P8_BASE64` into a temporary
   file with mode 600. Disable shell tracing. Do not upload that file, any
   keychain, a provisioning profile, or the archive as a public artifact.
4. Generate `ExportOptions.plist` in the job with `method=app-store-connect`,
   `signingStyle=automatic`, `teamID` from `APPLE_TEAM_ID`, and
   `destination=upload`. Use a unique `CURRENT_PROJECT_VERSION` for each upload.
   From `apps/identity-site`, the proposed commands are:

   ```sh
   xcodebuild -workspace ios/App/App.xcworkspace -scheme App \
     -configuration Release -destination 'generic/platform=iOS' \
     -archivePath "$RUNNER_TEMP/CoasysID.xcarchive" \
     DEVELOPMENT_TEAM="$APPLE_TEAM_ID" CODE_SIGN_STYLE=Automatic \
     CURRENT_PROJECT_VERSION="$GITHUB_RUN_NUMBER" \
     -allowProvisioningUpdates -authenticationKeyPath "$ASC_KEY_PATH" \
     -authenticationKeyID "$ASC_KEY_ID" -authenticationKeyIssuerID "$ASC_ISSUER_ID" \
     archive
   xcodebuild -exportArchive -archivePath "$RUNNER_TEMP/CoasysID.xcarchive" \
     -exportPath "$RUNNER_TEMP/export" -exportOptionsPlist "$RUNNER_TEMP/ExportOptions.plist" \
     -allowProvisioningUpdates -authenticationKeyPath "$ASC_KEY_PATH" \
     -authenticationKeyID "$ASC_KEY_ID" -authenticationKeyIssuerID "$ASC_ISSUER_ID"
   ```

   `ASC_KEY_PATH` is a temporary path, not another secret. `destination=upload`
   requests upload during export; do not also upload the same build with another
   tool. Confirm options with `xcodebuild -help` on the selected Xcode and confirm
   the identity/profile are available. If manual signing is needed, use the
   extra manual secrets from step 3.7, `CODE_SIGN_STYLE=Manual`, and a manual
   export-options profile mapping; do not silently fall back to another team.
5. On success or failure, remove decoded keys, profiles, and temporary keychains.
   Retain only non-secret test results and a build reference. Never emit raw
   credentials, recovery words, link fragments, or master-key material in logs.
   A human confirms the processed build in TestFlight; an upload exit code alone
   does not establish tester availability.

## 5. Decisions for Nico and Josh

1. Which legal team and human Account Holder own the app? What is the public
   Team ID? Who controls CI signing and reviews releases?
2. Is the bundle ID `org.coasys.id` (`org.coasys.id.dev` for dev), matching the
   Android application IDs, or another ID?
   Confirm the App Store name `Coasys ID`, SKU, and primary language.
3. Does one app serve dev, staging, and production, or does each universe have
   its own bundle ID and app record? The web assets currently select endpoints
   at build time. Multiple associated domains do not create an environment
   switch or isolate storage. Define that behavior before enabling all domains.
4. Which domains and paths should open this app? Keep the existing Coasys app's
   `/email/done` ownership unless the humans explicitly change it.
5. Which exact Capacitor release and scanner does Marvin pin? Does automatic
   signing work on the chosen runner, or must the humans supply manual signing?
6. What are the privacy policy, declared data uses, export classification,
   supported countries, review contact, and external testing scope?

## 6. Sources

Official pages fetched on 2026-12-28. Web search returned HTTP 403; direct official
pages were used instead. Apple documentation can require JavaScript; the
associated-domains article also has a public JSON form. UI labels can change;
stop if the selected account or team does not match the approved owner.

1. <https://capacitorjs.com/docs/v7/ios>
2. <https://capacitorjs.com/docs/v7/config>
3. <https://developer.apple.com/documentation/xcode/supporting-associated-domains>
   and <https://developer.apple.com/tutorials/data/documentation/xcode/supporting-associated-domains.json>
4. <https://capacitorjs.com/docs/v7/guides/deep-links>
5. <https://developer.apple.com/programs/enroll/>
6. <https://developer.apple.com/help/account/identifiers/register-an-app-id/>
7. <https://developer.apple.com/help/app-store-connect/manage-builds/upload-builds/>
8. <https://developer.apple.com/help/app-store-connect/create-an-app-record/add-a-new-app/>
9. <https://developer.apple.com/help/app-store-connect/test-a-beta-version/add-internal-testers/>
10. <https://developer.apple.com/help/app-store-connect/test-a-beta-version/invite-external-testers/>
11. <https://developer.apple.com/help/app-store-connect/get-started/app-store-connect-api/>
12. <https://docs.fastlane.tools/actions/match/>
13. <https://developer.apple.com/help/app-store-connect/manage-app-information/overview-of-export-compliance/>
14. <https://developer.apple.com/documentation/bundleresources/information-property-list/nscamerausagedescription>

Repository evidence: `apps/identity-site/{README.md,AGENTS.md,package.json,
vite.config.ts,site-build.ts,appLinks.ts,headers.ts,config/*.json}`;
`apps/identity-site/src/{linkCode.ts,approveLink.ts,gate.ts,screens/approve.ts}`;
root `package.json`, `wrangler.toml`, and `.github/workflows/{ci,deploy}.yml`.
